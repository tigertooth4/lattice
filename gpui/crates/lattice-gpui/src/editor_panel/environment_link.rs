//! Linked renaming of an environment's two names (`latex-environment-link.ts`
//! in the Tauri app): while the caret sits between the braces of `\begin{…}`
//! or `\end{…}`, typing there mirrors the name into its partner, and the
//! partner name is tinted. Moving the caret out, or breaking either
//! delimiter, ends the link.

use std::ops::Range;

use editor::{Anchor, MultiBufferOffset, MultiBufferSnapshot, ToOffset as _};
use gpui::Context;
use language::BufferEditSource;
use lattice_editor::decorations::{Mark, MarkStyle};
use lattice_editor::latex::environments::{
    Delimiter, EnvironmentEvent, environment_at, matching_environment_target,
};
use lattice_ui::ActiveLattice as _;

use super::EditorPanel;

const LAYER: &str = "environment-name-peer";

pub(super) struct EnvironmentNameLink {
    window: gpui::AnyWindowHandle,
    link: Option<Link>,
    painted: Option<Range<usize>>,
}

impl EnvironmentNameLink {
    pub(super) fn new(window: gpui::AnyWindowHandle) -> Self {
        Self {
            window,
            link: None,
            painted: None,
        }
    }
}

struct Link {
    side: Delimiter,
    name: Range<Anchor>,
    peer: Range<Anchor>,
}

fn other(side: Delimiter) -> Delimiter {
    match side {
        Delimiter::Begin => Delimiter::End,
        Delimiter::End => Delimiter::Begin,
    }
}

fn open_token(side: Delimiter) -> &'static str {
    match side {
        Delimiter::Begin => "\\begin{",
        Delimiter::End => "\\end{",
    }
}

fn name_span(kind: Delimiter, range: Range<usize>) -> Range<usize> {
    (range.start + open_token(kind).len())..(range.end.saturating_sub(1))
}

fn event_name_span(event: &EnvironmentEvent) -> Range<usize> {
    name_span(event.kind, event.range.clone())
}

fn delimiter_holds(text: &str, side: Delimiter, name: &Range<usize>) -> bool {
    let open = open_token(side);
    text.get(name.start.saturating_sub(open.len())..name.start) == Some(open)
        && text.get(name.end..name.end + 1) == Some("}")
}

fn selection_inside(
    snapshot: &MultiBufferSnapshot,
    editor: &editor::Editor,
    name: &Range<usize>,
) -> bool {
    if editor.selections.count() > 1 {
        return false;
    }
    let selection = editor.selections.newest_anchor();
    let start = selection.start.to_offset(snapshot).0;
    let end = selection.end.to_offset(snapshot).0;
    start >= name.start && end <= name.end
}

fn line_has_delimiter(text: &str, offset: usize) -> bool {
    let start = text[..offset].rfind('\n').map_or(0, |at| at + 1);
    let end = text[offset..]
        .find('\n')
        .map_or(text.len(), |at| offset + at);
    text[start..end].contains("\\begin{") || text[start..end].contains("\\end{")
}

impl EditorPanel {
    pub(super) fn environment_selection_changed(&mut self, cx: &mut Context<Self>) {
        if !lattice_editor::latex::is_tex_source(std::path::Path::new(&self.relative)) {
            return;
        }
        if !self.environment_link_holds(cx) {
            self.environment.link = self.activate_environment_link(cx);
        }
        self.paint_environment_peer(cx);
    }

    pub(super) fn environment_edited(&mut self, source: BufferEditSource, cx: &mut Context<Self>) {
        if !lattice_editor::latex::is_tex_source(std::path::Path::new(&self.relative))
            || self.environment.link.is_none()
        {
            return;
        }
        if !self.environment_link_holds(cx) {
            self.environment.link = None;
            self.paint_environment_peer(cx);
            return;
        }
        let Some((name, peer)) = self.environment_names(cx) else {
            return;
        };
        let snapshot = self.editor.read(cx).buffer().read(cx).snapshot(cx);
        let text = snapshot.text();
        if text.get(name.clone()) != text.get(peer) {
            if source == BufferEditSource::User {
                let panel = cx.entity();
                let window = self.environment.window;
                cx.defer(move |cx| {
                    window
                        .update(cx, |_, _, cx| {
                            panel.update(cx, |this, cx| this.mirror_environment_name(cx))
                        })
                        .ok();
                });
            } else {
                self.environment.link = None;
            }
        }
        self.paint_environment_peer(cx);
    }

    fn environment_link_holds(&self, cx: &Context<Self>) -> bool {
        let Some(link) = &self.environment.link else {
            return false;
        };
        let editor = self.editor.read(cx);
        let snapshot = editor.buffer().read(cx).snapshot(cx);
        let name = link.name.start.to_offset(&snapshot).0..link.name.end.to_offset(&snapshot).0;
        let peer = link.peer.start.to_offset(&snapshot).0..link.peer.end.to_offset(&snapshot).0;
        let text = snapshot.text();
        selection_inside(&snapshot, &editor, &name)
            && delimiter_holds(&text, link.side, &name)
            && delimiter_holds(&text, other(link.side), &peer)
    }

    fn environment_names(&self, cx: &Context<Self>) -> Option<(Range<usize>, Range<usize>)> {
        let link = self.environment.link.as_ref()?;
        let snapshot = self.editor.read(cx).buffer().read(cx).snapshot(cx);
        Some((
            link.name.start.to_offset(&snapshot).0..link.name.end.to_offset(&snapshot).0,
            link.peer.start.to_offset(&snapshot).0..link.peer.end.to_offset(&snapshot).0,
        ))
    }

    fn activate_environment_link(&self, cx: &Context<Self>) -> Option<Link> {
        let editor = self.editor.read(cx);
        if editor.selections.count() > 1 {
            return None;
        }
        let snapshot = editor.buffer().read(cx).snapshot(cx);
        let selection = editor.selections.newest_anchor();
        let start = selection.start.to_offset(&snapshot).0;
        let end = selection.end.to_offset(&snapshot).0;
        let head = selection.head().to_offset(&snapshot).0;
        let text = snapshot.text();
        if !line_has_delimiter(&text, head) {
            return None;
        }
        let current = environment_at(&text, head)?;
        let name = event_name_span(&current);
        if start < name.start || end > name.end {
            return None;
        }
        let peer_range = matching_environment_target(&text, head)?;
        let peer = name_span(other(current.kind), peer_range);
        Some(Link {
            side: current.kind,
            name: snapshot.anchor_before(MultiBufferOffset(name.start))
                ..snapshot.anchor_after(MultiBufferOffset(name.end)),
            peer: snapshot.anchor_before(MultiBufferOffset(peer.start))
                ..snapshot.anchor_after(MultiBufferOffset(peer.end)),
        })
    }

    fn mirror_environment_name(&mut self, cx: &mut Context<Self>) {
        if !self.environment_link_holds(cx) {
            self.environment.link = None;
            self.paint_environment_peer(cx);
            return;
        }
        let Some((name, peer)) = self.environment_names(cx) else {
            return;
        };
        let snapshot = self.editor.read(cx).buffer().read(cx).snapshot(cx);
        let text = snapshot.text();
        let Some(name) = text.get(name) else {
            return;
        };
        if text.get(peer.clone()) == Some(name) {
            return;
        }
        let insert = name.to_string();
        self.editor.update(cx, |editor, cx| {
            editor.buffer().update(cx, |buffer, cx| {
                buffer.edit(
                    [(
                        MultiBufferOffset(peer.start)..MultiBufferOffset(peer.end),
                        insert.as_str(),
                    )],
                    None,
                    cx,
                );
            });
        });
        self.paint_environment_peer(cx);
    }

    fn paint_environment_peer(&mut self, cx: &mut Context<Self>) {
        let range = self.environment.link.as_ref().and_then(|link| {
            let snapshot = self.editor.read(cx).buffer().read(cx).snapshot(cx);
            let peer = link.peer.start.to_offset(&snapshot).0..link.peer.end.to_offset(&snapshot).0;
            (peer.start < peer.end).then_some(peer)
        });
        if range == self.environment.painted {
            return;
        }
        self.environment.painted = range.clone();
        let marks = range
            .map(|range| {
                vec![Mark {
                    range,
                    style: MarkStyle {
                        background: Some(cx.palette().selection),
                        ..MarkStyle::default()
                    },
                }]
            })
            .unwrap_or_default();
        self.lattice
            .update(cx, |lattice, cx| lattice.set_marks(LAYER, marks, cx));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_sits_between_its_braces() {
        let event = environment_at("\\begin{figure}x\\end{figure}", 0).unwrap();
        assert_eq!(event_name_span(&event), 7..13);
        assert!(delimiter_holds(
            "\\begin{figure}x\\end{figure}",
            Delimiter::Begin,
            &(7..13)
        ));
    }
}
