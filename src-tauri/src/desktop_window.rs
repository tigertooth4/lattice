//! The desktop window that shows Lattice's own page.

#[cfg(windows)]
use crate::window_placement;
use crate::{latex_comment_menu, open_slide_presenter, saved_downloads, title_bar};
use tauri::{AppHandle, WebviewWindow, WebviewWindowBuilder};

/// A desktop workspace window: the launch window (`center`) or a project
/// window, which the window-state plugin places. The main window in
/// tauri.conf.json has `create: false` so it gets this same constrained popup
/// policy.
pub(crate) fn workspace_window(
    app: &AppHandle, label: &str, center: bool,
) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::default())
        .title(app.package_info().name.as_str())
        .inner_size(1440.0, 900.0)
        .min_inner_size(640.0, 680.0)
        .background_color(tauri::window::Color(0xF7, 0xF7, 0xF6, 0xFF))
        .on_new_window(|url, _| {
            if open_slide_presenter::is_presenter_url(&url) {
                tauri::webview::NewWindowResponse::Allow
            } else {
                tauri::webview::NewWindowResponse::Deny
            }
        });
    let builder = saved_downloads::report_saved(if center { builder.center() } else { builder });
    let window = title_bar::overlay(builder).build()?;
    latex_comment_menu::install(&window);
    #[cfg(windows)]
    window_placement::keep_reachable(&window);
    Ok(window)
}
