#![cfg(target_os = "macos")]
//! The e2e checks of go to definition and the right-click menu in a LaTeX
//! source (`editor_panel/definition.rs`, `editor_panel/source_pointer.rs`,
//! `editor_panel/source_comment.rs`), on `main.tex`: F12 on `\ref{sec:method}`
//! lands on its `\label`'s line, a native ⌘-click on `\cite{knuth1984}` opens
//! the bibliography at its entry, F12 on `\input{chapters/intro}` opens the
//! chapter, a native right-click on a word puts the caret there and opens the
//! editing menu, which takes the keyboard until Escape gives it back to the
//! text, and a right-click inside a selection offers Comment out and
//! Uncomment after Paste, which comment the line after its blink and put it
//! back, the result selected both times.

use std::{path::Path, time::Duration};

use anyhow::{Context as _, Result};
use gpui::{AsyncApp, Entity, Focusable as _, Keystroke, point, px};
use lattice_i18n::{t, tc};
use lattice_ui::components::{menu_snapshot, record_menus};
use serde_json::json;

use super::super::Steps;
use crate::{editor_panel::EditorPanel, native, scenario::Run};

impl Run {
    pub(super) async fn latex_definition(
        &self,
        cx: &mut AsyncApp,
        steps: &mut Steps,
        root: &Path,
    ) -> Result<()> {
        let main = root.join("main.tex");
        let panel = self.open(cx, &main, Some(1))?;
        self.flushed(cx).await;
        let native = self.native(cx)?;
        let active = |cx: &mut AsyncApp, run: &Run| {
            cx.update(|cx| {
                run.shell.read(cx).active_editor().map(|editor| {
                    (
                        editor.read(cx).relative().to_string(),
                        editor.read(cx).cursor().0,
                    )
                })
            })
        };

        // F12 on the \ref's label: the \label's line in the same file.
        let text = cx.update(|cx| panel.read(cx).text_and_caret(cx).0);
        let at = text.find("\\ref{sec:method}").context("the \\ref")? + "\\ref{sec".len();
        self.select(cx, &panel, at, at)?;
        self.f12(cx).await?;
        let label_line = text[..text.find("\\label{sec:method}").context("the \\label")?]
            .matches('\n')
            .count() as u32
            + 1;
        let landed = self
            .wait_for(cx, Duration::from_secs(5), |_, cx| {
                panel.read(cx).cursor().0 == label_line
            })
            .await;
        steps.check(
            "F12 on a \\ref's label in a LaTeX file goes to the line of its \\label",
            landed,
            json!({ "wanted": label_line, "at": active(cx, self) }),
        );

        // A native ⌘-click on the citation key: its bibliography entry.
        let lattice = cx.update(|cx| panel.read(cx).lattice_editor().clone());
        let (_, rect) = self
            .text_point(cx, &panel, &lattice, "knuth1984}", 2)
            .await?;
        native::send_command_click(native, point(rect.left() + px(3.), rect.center().y))?;
        let entry = self
            .wait_for(cx, Duration::from_secs(5), |shell, cx| {
                shell
                    .read(cx)
                    .active_editor()
                    .is_some_and(|editor| editor.read(cx).relative() == "references.bib")
            })
            .await;
        let opened = active(cx, self);
        steps.check(
            "a ⌘-click on a citation key in a LaTeX file opens the bibliography at its entry",
            entry && opened.as_ref().is_some_and(|(_, line)| *line == 1),
            json!({ "opened": opened }),
        );

        // F12 on the \input's path: the chapter it reads.
        let panel = self.open(cx, &main, Some(6))?;
        self.flushed(cx).await;
        let text = cx.update(|cx| panel.read(cx).text_and_caret(cx).0);
        let at = text.find("chapters/intro").context("the \\input")? + 3;
        self.select(cx, &panel, at, at)?;
        self.f12(cx).await?;
        let chapter = self
            .wait_for(cx, Duration::from_secs(5), |shell, cx| {
                shell
                    .read(cx)
                    .active_editor()
                    .is_some_and(|editor| editor.read(cx).relative() == "chapters/intro.tex")
            })
            .await;
        steps.check(
            "F12 on an \\input's path in a LaTeX file opens the file it reads",
            chapter,
            json!({ "opened": active(cx, self) }),
        );

        self.source_menu(cx, steps, &main).await?;
        self.source_comment_menu(cx, steps, &main).await
    }

    /// A native right-click inside a selection: Comment out and Uncomment
    /// after Paste; Comment out lands after its blink with its result
    /// selected, and Uncomment puts the original line back.
    async fn source_comment_menu(
        &self,
        cx: &mut AsyncApp,
        steps: &mut Steps,
        main: &Path,
    ) -> Result<()> {
        cx.update(record_menus);
        let panel = self.open(cx, main, Some(1))?;
        self.flushed(cx).await;
        let lattice = cx.update(|cx| panel.read(cx).lattice_editor().clone());
        let original = cx.update(|cx| panel.read(cx).text_and_caret(cx).0);
        let line = original
            .lines()
            .find(|line| line.starts_with("Some text"))
            .context("main.tex's paragraph line")?
            .to_string();
        let from = original
            .find(&line)
            .context("the paragraph line's offset")?;
        self.select(cx, &panel, from, from + line.len())?;
        self.flushed(cx).await;

        let comment = t!("Comment out").to_string();
        let uncomment = t!("Uncomment").to_string();
        let cut = tc!("macOS menu bar", "Cut").to_string();
        let paste = tc!("macOS menu bar", "Paste").to_string();
        let select_all = tc!("macOS menu bar", "Select All").to_string();
        let native = self.native(cx)?;
        let open_menu = async |run: &Run,
                               cx: &mut AsyncApp|
               -> Result<Vec<(String, gpui::Point<gpui::Pixels>)>> {
            let (_, rect) = run.text_point(cx, &panel, &lattice, "Some text", 1).await?;
            let at = point(rect.left() + px(2.), rect.center().y);
            native::send_mouse(native, native::Mouse::Moved, at)?;
            native::send_right_click(native, at)?;
            run.flushed(cx).await;
            Ok(cx.update(|cx| {
                menu_snapshot(&comment, cx)
                    .map(|menu| {
                        menu.rows
                            .into_iter()
                            .map(|(_, label, bounds)| (label.to_string(), bounds.center()))
                            .collect()
                    })
                    .unwrap_or_default()
            }))
        };
        let click = |label: &str, rows: &[(String, gpui::Point<gpui::Pixels>)]| -> Result<bool> {
            let Some((_, at)) = rows.iter().find(|(row, _)| row == label) else {
                native::send_key(native, '\u{1b}', false)?;
                return Ok(false);
            };
            native::send_mouse(native, native::Mouse::Moved, *at)?;
            native::send_click(native, *at)?;
            Ok(true)
        };

        let rows = open_menu(self, cx).await?;
        let labels: Vec<String> = rows.iter().map(|(label, _)| label.clone()).collect();
        let position = |label: &str| labels.iter().position(|row| row == label);
        let positions: Vec<Option<usize>> = [&cut, &paste, &comment, &uncomment, &select_all]
            .iter()
            .map(|label| position(label))
            .collect();
        let ordered = positions.iter().all(Option::is_some)
            && positions.windows(2).all(|pair| match (pair[0], pair[1]) {
                (Some(a), Some(b)) => a < b,
                _ => false,
            });
        let clicked_comment = click(&comment, &rows)?;

        let commented_line = format!("% {line}");
        let landed = self
            .wait_for(cx, Duration::from_secs(5), {
                let panel = panel.clone();
                let wanted = commented_line.clone();
                move |_, cx| {
                    panel
                        .read(cx)
                        .lattice_editor()
                        .read(cx)
                        .buffer()
                        .read(cx)
                        .text()
                        .contains(&wanted)
                }
            })
            .await;
        self.flushed(cx).await;
        let (after_comment, selected_after_comment) = self.text_and_selection(cx, &panel);
        steps.check(
            "a right-click inside a LaTeX selection offers Comment out and Uncomment after Paste, and Comment out comments the line after its blink and leaves it selected",
            ordered
                && clicked_comment
                && landed
                && after_comment.contains(&format!("\n{commented_line}\n"))
                && selected_after_comment == commented_line,
            json!({ "rows": labels, "clicked": clicked_comment, "landed": landed, "selected": selected_after_comment }),
        );

        let rows = open_menu(self, cx).await?;
        let clicked_uncomment = click(&uncomment, &rows)?;
        let restored = self
            .wait_for(cx, Duration::from_secs(5), {
                let panel = panel.clone();
                let original = original.clone();
                move |_, cx| {
                    panel
                        .read(cx)
                        .lattice_editor()
                        .read(cx)
                        .buffer()
                        .read(cx)
                        .text()
                        == original
                }
            })
            .await;
        let (after_uncomment, selected_after_uncomment) = self.text_and_selection(cx, &panel);
        steps.check(
            "Uncomment on the commented selection puts the line back and leaves it selected",
            clicked_uncomment
                && restored
                && after_uncomment == original
                && selected_after_uncomment == line,
            json!({ "clicked": clicked_uncomment, "restored": restored, "selected": selected_after_uncomment }),
        );
        Ok(())
    }

    /// A native right-click on a word: the caret there, the menu open with
    /// the keyboard, and Escape back to the text.
    async fn source_menu(&self, cx: &mut AsyncApp, steps: &mut Steps, main: &Path) -> Result<()> {
        let panel = self.open(cx, main, Some(1))?;
        self.flushed(cx).await;
        let lattice = cx.update(|cx| panel.read(cx).lattice_editor().clone());
        let (offset, rect) = self
            .text_point(cx, &panel, &lattice, "Some text", 1)
            .await?;
        let native = self.native(cx)?;
        let at = point(rect.left() + px(3.), rect.center().y);
        native::send_mouse(native, native::Mouse::Moved, at)?;
        native::send_right_click(native, at)?;
        self.flushed(cx).await;
        let (caret, in_text, focused) = self.text_focus(cx, &panel)?;
        let menu_has_keys = !in_text && focused;
        native::send_key(native, '\u{1b}', false)?;
        self.flushed(cx).await;
        let (_, back, _) = self.text_focus(cx, &panel)?;
        steps.check(
            "a right-click on a word in the source puts the caret there and opens the editing menu with the keyboard, and Escape gives the keyboard back to the text",
            caret == offset && menu_has_keys && back,
            json!({ "caret": caret, "pointer_offset": offset, "menu_has_keys": menu_has_keys, "text_focused_after_escape": back }),
        );
        Ok(())
    }

    /// The caret, whether the keyboard is in the text, and whether the
    /// window's keyboard is anywhere (a menu holding it reads as the text
    /// not focused while the window has a focus).
    fn text_focus(
        &self,
        cx: &mut AsyncApp,
        panel: &Entity<EditorPanel>,
    ) -> Result<(usize, bool, bool)> {
        self.with_window(cx, |_, window, cx| {
            let panel = panel.read(cx);
            let caret = panel.text_and_caret(cx).1;
            let text = panel.editor().focus_handle(cx).is_focused(window);
            (caret, text, window.focused(cx).is_some())
        })
    }

    async fn f12(&self, cx: &mut AsyncApp) -> Result<()> {
        let f12 = Keystroke::parse("f12").map_err(|error| anyhow::anyhow!("{error}"))?;
        self.with_window(cx, move |_, window, cx| window.dispatch_keystroke(f12, cx))?;
        self.flushed(cx).await;
        Ok(())
    }
}
