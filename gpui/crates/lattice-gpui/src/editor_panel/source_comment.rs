//! Comment out / uncomment a LaTeX selection from the source's right-click
//! menu, as the Tauri app's native menu extension does
//! (`src/editor/latex/latex-comment-menu.ts`): both items appear while the
//! selection can take one, the one already in effect is disabled, and a
//! choice lands after the selection blinks three times, selected and
//! unselected alternating every 150 ms, or at once under reduced motion. The
//! edit is `lattice_editor::latex::region_edits`' `comment_selection` /
//! `uncomment_selection` on the range recorded when the menu closed, and the
//! result stays selected.

use std::{ops::Range, path::Path, time::Duration};

use editor::{MultiBufferOffset, SelectionEffects, ToOffset as _, scroll::Autoscroll};
use gpui::{App, Context, Entity, Focusable as _, Task, Window};
use lattice_editor::latex::{self, region_edits};

use super::EditorPanel;

/// Half a selected/unselected cycle of the countdown.
const BLINK_PHASE: Duration = Duration::from_millis(150);
/// Three cycles: the selection is shown at 0, 300 and 600 ms and hidden
/// between, and the edit lands at 900 ms.
const BLINK_PHASE_COUNT: u32 = 6;

/// Which item the right-click menu's comment group chose.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CommentChoice {
    Comment,
    Uncomment,
}

struct PendingComment {
    from: usize,
    to: usize,
    uncomment: bool,
    /// The selection the blink itself last set, so only an outside change
    /// cancels it.
    expected: Range<usize>,
    generation: u64,
}

/// The comment countdown in flight, if any.
#[derive(Default)]
pub(super) struct CommentState {
    pending: Option<PendingComment>,
    task: Option<Task<()>>,
    generation: u64,
}

impl CommentState {
    pub(super) fn pending(&self) -> bool {
        self.pending.is_some()
    }

    fn clear(&mut self) {
        self.pending = None;
        self.task = None;
        self.generation = self.generation.wrapping_add(1);
    }

    fn cancel_pending(&mut self) {
        if self.pending.is_some() {
            self.clear();
        }
    }
}

impl EditorPanel {
    pub(super) fn comment_pending(&self) -> bool {
        self.comment.pending()
    }

    /// Drop a countdown still running (an edit came in from elsewhere).
    pub(super) fn cancel_comment_blink(&mut self) {
        self.comment.cancel_pending();
    }

    /// Whether a selection change was the blink's own; an outside one calls
    /// the countdown off.
    pub(super) fn comment_selection_changed(&mut self, editor: &Entity<editor::Editor>, cx: &App) {
        let Some(pending) = self.comment.pending.as_ref() else {
            return;
        };
        let editor = editor.read(cx);
        let snapshot = editor.buffer().read(cx).snapshot(cx);
        let selection = editor.selections.newest_anchor();
        let from = selection.start.to_offset(&snapshot).0;
        let to = selection.end.to_offset(&snapshot).0;
        if from == pending.expected.start && to == pending.expected.end {
            return;
        }
        self.comment.cancel_pending();
    }

    /// Pick Comment out or Uncomment from the source's context menu.
    pub(super) fn apply_comment_choice(
        &mut self,
        choice: CommentChoice,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !latex::is_tex_source(Path::new(self.relative())) {
            return;
        }
        let Some(range) = self.toolbar_selection(cx) else {
            return;
        };
        let uncomment = matches!(choice, CommentChoice::Uncomment);
        let focus = self.editor().focus_handle(cx);
        window.focus(&focus, cx);
        if cx.reduce_motion() {
            self.comment.cancel_pending();
            self.land_comment(range.start, range.end, uncomment, window, cx);
            return;
        }
        self.start_comment_blink(range.start, range.end, uncomment, window, cx);
    }

    fn start_comment_blink(
        &mut self,
        from: usize,
        to: usize,
        uncomment: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.comment.clear();
        let generation = self.comment.generation;
        self.comment.pending = Some(PendingComment {
            from,
            to,
            uncomment,
            expected: from..to,
            generation,
        });
        cx.notify();
        self.comment.task = Some(cx.spawn_in(window, async move |this, cx| {
            for phase in 1..=BLINK_PHASE_COUNT {
                cx.background_executor().timer(BLINK_PHASE).await;
                let keep_going = this.update_in(cx, |this, window, cx| {
                    let Some(pending) = this.comment.pending.as_ref() else {
                        return false;
                    };
                    if pending.generation != generation {
                        return false;
                    }
                    let (from, to, uncomment) = (pending.from, pending.to, pending.uncomment);
                    if phase == BLINK_PHASE_COUNT {
                        this.comment.pending = None;
                        this.land_comment(from, to, uncomment, window, cx);
                        return false;
                    }
                    // The selection is shown when the countdown begins, so
                    // odd phases hide it and even phases bring it back.
                    let range = if phase % 2 == 1 { from..from } else { from..to };
                    if let Some(pending) = this.comment.pending.as_mut() {
                        pending.expected = range.clone();
                    }
                    let editor = this.editor().clone();
                    editor.update(cx, |editor, cx| {
                        editor.change_selections(
                            SelectionEffects::no_scroll(),
                            window,
                            cx,
                            |selections| {
                                selections
                                    .select_ranges([MultiBufferOffset(range.start)
                                        ..MultiBufferOffset(range.end)])
                            },
                        );
                    });
                    true
                });
                if !keep_going.unwrap_or(false) {
                    break;
                }
            }
        }));
    }

    fn land_comment(
        &mut self,
        from: usize,
        to: usize,
        uncomment: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let text = self.buffer.read(cx).text();
        let edit = if uncomment {
            region_edits::uncomment_selection(&text, from, to)
        } else {
            region_edits::comment_selection(&text, from, to)
        };
        if let Some(edit) = edit {
            let editor = self.editor().clone();
            editor.update(cx, |editor, cx| {
                editor.transact(window, cx, |editor, window, cx| {
                    editor.buffer().update(cx, |buffer, cx| {
                        buffer.edit(
                            [(
                                MultiBufferOffset(edit.edit.range.start)
                                    ..MultiBufferOffset(edit.edit.range.end),
                                edit.edit.insert.as_str(),
                            )],
                            None,
                            cx,
                        );
                    });
                    editor.change_selections(
                        SelectionEffects::scroll(Autoscroll::fit()),
                        window,
                        cx,
                        |selections| {
                            selections.select_ranges([MultiBufferOffset(edit.selection.start)
                                ..MultiBufferOffset(edit.selection.end)])
                        },
                    );
                });
            });
        }
        let focus = self.editor().focus_handle(cx);
        window.focus(&focus, cx);
        cx.notify();
    }
}
