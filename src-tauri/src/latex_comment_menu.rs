//! Comment out / uncomment in WebKit's own context menu.
//!
//! macOS has no public way to extend a WKWebView's context menu, and wry has
//! no hook for it, but WebKit's private `WKUIDelegate` method
//! `_webView:getContextMenuFromProposedMenu:forElement:userInfo:completionHandler:`
//! hands the delegate the finished menu — Look Up, Translate, Cut, Copy,
//! Paste, Spelling and the rest — for one last edit. Wry owns the window's
//! delegate, so [`install`] gives that delegate's class the method (moving
//! each window's delegate instance onto a subclass that adds no ivars and
//! changes nothing else), and the page drives the rest: the LaTeX editor
//! reports whether its focused selection can take a comment
//! (`set_latex_comment_menu`), the hook adds the two items after
//! Cut/Copy/Paste when it can, and a choice comes back to the page as the
//! `latex-comment-action` event, which lands the edit after the selection
//! blinks (src/editor/latex/latex-comment-menu.ts).
//!
//! The hook only reads the proposed menu and inserts items of its own; every
//! native item keeps WebKit's action and place.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

/// One window's answer to "can the focused selection take a comment".
#[derive(Clone)]
struct MenuState {
    active: bool,
    uncomment: bool,
    comment_label: String,
    uncomment_label: String,
}

/// What each window's page last reported, by window label. The native menu is
/// built from this the moment it opens, so the report cannot be part of the
/// click itself: the page sends it whenever the answer can change.
static STATES: LazyLock<Mutex<HashMap<String, MenuState>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Tell the shell which selection a native menu would act on; `active` is
/// false when no commentable selection is focused, and `uncomment` says the
/// selection is already fully commented (src/editor/latex/latex-comment-menu.ts).
#[tauri::command]
pub fn set_latex_comment_menu(
    window: tauri::WebviewWindow, active: bool, uncomment: bool, comment_label: String,
    uncomment_label: String,
) {
    let state = MenuState { active, uncomment, comment_label, uncomment_label };
    lock(&STATES).insert(window.label().to_string(), state);
}

/// Forget a window's menu state when its page goes away or reloads; until the
/// new page reports, its menu stays as WebKit built it.
pub fn forget(label: &str) {
    lock(&STATES).remove(label);
}

#[cfg(target_os = "macos")]
pub use macos::install;

/// The comment items are a macOS menu feature; elsewhere there is no native
/// context menu to extend.
#[cfg(not(target_os = "macos"))]
pub fn install(_window: &tauri::WebviewWindow) {}

#[cfg(target_os = "macos")]
mod macos {
    use std::collections::HashMap;
    use std::ffi::{c_void, CString};
    use std::sync::{LazyLock, Mutex, OnceLock};

    use block2::Block;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, NSObject, Sel};
    use objc2::{msg_send, sel, ClassType, MainThreadMarker};
    use objc2_app_kit::{NSMenu, NSMenuItem};
    use objc2_foundation::NSString;
    use objc2_web_kit::WKWebView;
    use tauri::{Emitter, Manager};

    use super::{lock, STATES};

    /// The event a chosen item sends to the window's page.
    const ACTION_EVENT: &str = "latex-comment-action";

    /// WebKit's menu item tags for Cut, Copy and Paste (`WKMenuItemTag`),
    /// which mark the clipboard group the comment items follow.
    const CUT: isize = 13;
    const COPY: isize = 8;
    const PASTE: isize = 14;

    /// The tags of the items this module adds; the action reads them back.
    const COMMENT_ITEM: isize = 1;
    const UNCOMMENT_ITEM: isize = 2;

    /// The chosen item arrives through AppKit on the main thread; the page it
    /// belongs to hears about it through Tauri's events.
    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

    /// Each installed web view's address, mapped to its window label.
    static WEBVIEWS: LazyLock<Mutex<HashMap<usize, String>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));

    /// The action target object of each window, by its own address and by the
    /// window label.
    static TARGETS: LazyLock<Mutex<HashMap<usize, String>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    static WINDOW_TARGETS: LazyLock<Mutex<HashMap<String, usize>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));

    /// The subclass each delegate class is extended with, once per class.
    static DELEGATE_SUBCLASSES: LazyLock<Mutex<HashMap<usize, &'static AnyClass>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));

    /// Give the window's WebKit context menu the two comment items.
    pub fn install(window: &tauri::WebviewWindow) {
        let _ = APP.set(window.app_handle().clone());
        let label = window.label().to_string();
        let _ = window.with_webview(move |webview| {
            // SAFETY: `with_webview` runs this on the main thread, and
            // `inner()` is this window's live WKWebView.
            unsafe { hook(&label, webview.inner()) };
        });
    }

    /// SAFETY: call on the main thread with the window's WKWebView.
    unsafe fn hook(label: &str, webview: *mut c_void) {
        // SAFETY: the caller guarantees a live WKWebView.
        let view = unsafe { &*webview.cast::<WKWebView>() };
        // SAFETY: a reply from a live view on the main thread.
        let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![view, UIDelegate] };
        let Some(delegate) = delegate else {
            log::warn!(
                target: "lattice::window",
                "{label}: the web view has no UI delegate to extend"
            );
            return;
        };
        // SAFETY: the delegate's class is only ever given one more method and
        // no ivars; WebKit keeps no other promise about the delegate type.
        let Some(subclass) = (unsafe { delegate_subclass(&delegate) }) else {
            log::warn!(
                target: "lattice::window",
                "{label}: could not extend the web view's UI delegate"
            );
            return;
        };
        // SAFETY: the new class is a subclass of the delegate's own with an
        // unchanged instance layout, and the delegate is handed straight back.
        unsafe {
            AnyObject::set_class(&delegate, subclass);
            // WebKit reads respondsToSelector: when a delegate is set, so set
            // the same object again for it to see the new method.
            let _: () = msg_send![view, setUIDelegate: &*delegate];
        }
        lock(&WEBVIEWS).insert(webview as usize, label.to_owned());
        log::info!(
            target: "lattice::window",
            "{label}: the WebKit context menu carries Lattice's comment items"
        );
    }

    /// The subclass of the delegate's class that answers WebKit's
    /// proposed-menu request, created once per class.
    ///
    /// SAFETY: call on the main thread.
    unsafe fn delegate_subclass(delegate: &AnyObject) -> Option<&'static AnyClass> {
        let superclass = delegate.class();
        let key = superclass as *const AnyClass as usize;
        if let Some(existing) = lock(&DELEGATE_SUBCLASSES).get(&key) {
            return Some(*existing);
        }
        let name = CString::new(format!("LatticeCommentMenuDelegate{key:x}")).ok()?;
        let mut builder = ClassBuilder::new(&name, superclass)?;
        // SAFETY: the argument types are the selectors' own — the web view,
        // the proposed menu, the context menu element and its user info, and
        // the completion block WebKit waits on. The `_`s keep the lifetimes
        // early-bound; `add_method` has no impl for higher-ranked pointers.
        unsafe {
            builder.add_method(
                sel!(_webView:getContextMenuFromProposedMenu:forElement:userInfo:completionHandler:),
                proposed_menu as unsafe extern "C-unwind" fn(_, _, _, _, _, _, _),
            );
        }
        let subclass = builder.register();
        lock(&DELEGATE_SUBCLASSES).insert(key, subclass);
        Some(subclass)
    }

    /// WebKit is about to show this menu over the page: add the two comment
    /// items when the page's focused selection can take them, and hand the
    /// menu back either way.
    unsafe extern "C-unwind" fn proposed_menu(
        _this: &mut AnyObject, _cmd: Sel, view: &WKWebView, menu: &NSMenu,
        _element: Option<&AnyObject>, _user_info: Option<&AnyObject>,
        completion: &Block<dyn Fn(*mut NSMenu)>,
    ) {
        // SAFETY: delegate methods run on the main thread.
        unsafe { add_comment_items(view, menu) };
        completion.call((menu as *const NSMenu as *mut NSMenu,));
    }

    /// SAFETY: call on the main thread while WebKit builds its menu.
    unsafe fn add_comment_items(view: &WKWebView, menu: &NSMenu) {
        let Some(label) = lock(&WEBVIEWS).get(&(view as *const WKWebView as usize)).cloned() else {
            return;
        };
        let Some(state) = lock(&STATES).get(&label).cloned() else { return };
        if !state.active {
            return;
        }
        // Copy or Cut mark a menu built over selected text; without either,
        // this click (the preview pane, a canvas) is not about the editor's
        // selection, whatever the page last reported.
        let Some(index) = clipboard_group_end(
            (0..menu.numberOfItems())
                .filter_map(|index| menu.itemAtIndex(index))
                .map(|item| item.tag()),
        ) else {
            return;
        };
        let Some(target) = (unsafe { menu_target(&label) }) else { return };
        let Some(mtm) = MainThreadMarker::new() else { return };

        menu.insertItem_atIndex(&NSMenuItem::separatorItem(mtm), index);
        let empty = NSString::from_str("");
        for (offset, (tag, title, enabled)) in [
            (COMMENT_ITEM, state.comment_label.as_str(), !state.uncomment),
            (UNCOMMENT_ITEM, state.uncomment_label.as_str(), state.uncomment),
        ]
        .into_iter()
        .enumerate()
        {
            let title = NSString::from_str(title);
            // SAFETY: the action is the target class's own; the item setter
            // is AppKit API used as its headers describe, on the main thread.
            let item = unsafe {
                NSMenuItem::initWithTitle_action_keyEquivalent(
                    mtm.alloc(),
                    &title,
                    Some(sel!(latticeLatexComment:)),
                    &empty,
                )
            };
            item.setTag(tag);
            item.setEnabled(enabled);
            // SAFETY: target objects are leaked below, so the menu item's
            // weak reference outlives any menu.
            unsafe { item.setTarget(Some(target)) };
            menu.insertItem_atIndex(&item, index + 1 + offset as isize);
        }
    }

    /// Where the comment items go: right after the clipboard group (Cut,
    /// Copy, Paste), or `None` when Copy and Cut are both absent — WebKit
    /// offers those only over selected text.
    fn clipboard_group_end(tags: impl Iterator<Item = isize>) -> Option<isize> {
        let mut selected = false;
        let mut end = None;
        for (index, tag) in tags.enumerate() {
            match tag {
                CUT | COPY => selected = true,
                PASTE => {}
                _ => continue,
            }
            end = Some(index as isize + 1);
        }
        end.filter(|_| selected)
    }

    /// The window's action target object, created on first use and kept for
    /// the process: menu items hold their target weakly.
    ///
    /// SAFETY: call on the main thread.
    unsafe fn menu_target(label: &str) -> Option<&'static AnyObject> {
        if let Some(pointer) = lock(&WINDOW_TARGETS).get(label) {
            // SAFETY: target objects are never deallocated.
            return Some(unsafe { &*(*pointer as *const AnyObject) });
        }
        let class = target_class()?;
        // SAFETY: a plain NSObject allocation, leaked just below.
        let target: Retained<AnyObject> = unsafe { msg_send![class, new] };
        let pointer = Retained::as_ptr(&target) as usize;
        lock(&TARGETS).insert(pointer, label.to_owned());
        lock(&WINDOW_TARGETS).insert(label.to_owned(), pointer);
        std::mem::forget(target);
        // SAFETY: the object is leaked, so this reference lives forever.
        Some(unsafe { &*(pointer as *const AnyObject) })
    }

    /// The class of the action target: an NSObject that answers the items.
    fn target_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<&'static AnyClass> = OnceLock::new();
        if let Some(class) = CLASS.get() {
            return Some(*class);
        }
        let mut builder = ClassBuilder::new(c"LatticeCommentMenuTarget", NSObject::class())?;
        // SAFETY: the signatures are NSMenuItemValidation's and the action's;
        // the `_`s keep their lifetimes early-bound for `add_method`.
        unsafe {
            builder.add_method(
                sel!(latticeLatexComment:),
                comment_action as unsafe extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(validateMenuItem:),
                validate_comment_item as unsafe extern "C-unwind" fn(_, _, _) -> _,
            );
        }
        let class = builder.register();
        let _ = CLASS.set(class);
        Some(class)
    }

    /// The item the writer chose: hand it to the page of the window whose
    /// menu it came from.
    unsafe extern "C-unwind" fn comment_action(this: &mut AnyObject, _cmd: Sel, item: &NSMenuItem) {
        let Some(label) = lock(&TARGETS).get(&(this as *mut AnyObject as usize)).cloned() else {
            return;
        };
        let action = match item.tag() {
            COMMENT_ITEM => "comment",
            UNCOMMENT_ITEM => "uncomment",
            _ => return,
        };
        if let Some(app) = APP.get() {
            let _ = app.emit_to(tauri::EventTarget::webview_window(&label), ACTION_EVENT, action);
        }
    }

    /// AppKit asks before the menu shows: the item that would redo what the
    /// selection already is stays dimmed.
    unsafe extern "C-unwind" fn validate_comment_item(
        this: &mut AnyObject, _cmd: Sel, item: &NSMenuItem,
    ) -> Bool {
        let label = lock(&TARGETS).get(&(this as *mut AnyObject as usize)).cloned();
        let state = label.and_then(|label| lock(&STATES).get(&label).cloned());
        let Some(state) = state else { return Bool::new(true) };
        Bool::new(match item.tag() {
            COMMENT_ITEM => state.active && !state.uncomment,
            UNCOMMENT_ITEM => state.active && state.uncomment,
            _ => true,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn comment_items_follow_the_clipboard_group() {
            // Look Up, Translate, Search, then Cut/Copy/Paste and a separator.
            assert_eq!(
                clipboard_group_end([22, 95, 0, 21, 0, CUT, COPY, PASTE, 0].into_iter()),
                Some(8)
            );
            assert_eq!(clipboard_group_end([0, CUT].into_iter()), Some(2));
            // No Copy or Cut: the click is not over selected text.
            assert_eq!(clipboard_group_end([0, PASTE].into_iter()), None);
            assert_eq!(clipboard_group_end(std::iter::empty()), None);
        }
    }
}
