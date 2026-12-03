/**
 * Linked renaming of an environment's two names: with the caret between the
 * braces of `\begin{…}` or `\end{…}`, the pair's other name is tinted (a mark,
 * not a second selection), and edits to this name are repeated there. The
 * tint and the link end when the caret leaves the braces; the caret itself
 * stays where the writer put it, mapped through the mirrored change.
 *
 * Both name ranges are tracked by mapping them through each transaction
 * rather than re-parsing, so half-typed names (`\begin{b`, `\end{}`) keep
 * their partner. A change outside the active name that breaks a delimiter,
 * replaces the partner name, or (with no typing to explain it) leaves the two
 * names different ends the link instead of being overwritten by the next
 * keystroke.
 *
 * The mirror is dispatched from a microtask: a view plugin's update runs
 * while its transaction is still being applied, where dispatching is not
 * allowed. The mirror carries `mirroredEdit`, which the editor's history
 * (codemirror-host) uses to join it to the keystroke, so one undo takes both
 * names back.
 */
import { Transaction, type EditorSelection, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { mirroredEdit } from "../mirrored-edit";
import { environmentNameAt, environmentPartnerName } from "./latex-environments";

const PEER_NAME = Decoration.mark({ class: "cm-env-name-peer" });

type Side = "begin" | "end";
type LinkedName = { side: Side; from: number; to: number; peerFrom: number; peerTo: number };

const other = (side: Side): Side => (side === "begin" ? "end" : "begin");

/** The name range still sits between its own `\begin{`/`\end{` and `}`. */
function delimiterHolds(doc: Text, side: Side, from: number, to: number): boolean {
  const open = side === "begin" ? "\\begin{" : "\\end{";
  return from >= open.length
    && doc.sliceString(from - open.length, from) === open
    && doc.sliceString(to, to + 1) === "}";
}

function insideName(selection: EditorSelection, from: number, to: number): boolean {
  if (selection.ranges.length !== 1) return false;
  const { anchor, head } = selection.main;
  return anchor >= from && anchor <= to && head >= from && head <= to;
}

/** The pair whose name the (single) selection sits in, if both names are inside their braces. */
function activateAt(state: EditorState): LinkedName | null {
  if (state.selection.ranges.length !== 1) return null;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  // The delimiter and its name share a line (the pattern has no newlines);
  // checking the line first keeps caret movement outside names off the
  // whole-document pairing scan.
  if (!line.text.includes("\\begin{") && !line.text.includes("\\end{")) return null;
  const local = environmentNameAt(line.text, head - line.from);
  if (!local) return null;
  const from = line.from + local.from;
  const to = line.from + local.to;
  if (!insideName(state.selection, from, to)) return null;
  const peer = environmentPartnerName(state.doc.toString(), head);
  return peer && { side: local.kind, from, to, peerFrom: peer.from, peerTo: peer.to };
}

function follow(link: LinkedName, update: ViewUpdate, typed: boolean): LinkedName | null {
  const { changes, state } = update;
  const current: LinkedName = {
    side: link.side,
    from: changes.mapPos(link.from, -1),
    to: changes.mapPos(link.to, 1),
    peerFrom: changes.mapPos(link.peerFrom, -1),
    peerTo: changes.mapPos(link.peerTo, 1),
  };
  if (!insideName(state.selection, current.from, current.to)) return null;
  if (!delimiterHolds(state.doc, current.side, current.from, current.to)) return null;
  if (!delimiterHolds(state.doc, other(current.side), current.peerFrom, current.peerTo)) return null;
  // Typing explains names that differ until the mirror lands; anything else
  // (an outside edit, an undo) that leaves them apart is not this link's to
  // overwrite.
  if (update.docChanged && !typed) {
    const name = state.doc.sliceString(current.from, current.to);
    if (name !== state.doc.sliceString(current.peerFrom, current.peerTo)) return null;
  }
  return current;
}

function peerName(link: LinkedName | null): DecorationSet {
  return link && link.peerFrom < link.peerTo
    ? Decoration.set([PEER_NAME.range(link.peerFrom, link.peerTo)])
    : Decoration.none;
}

class EnvironmentNameLink {
  decorations: DecorationSet = Decoration.none;
  private link: LinkedName | null;
  private queued = false;
  private destroyed = false;

  constructor(private readonly view: EditorView) {
    this.link = activateAt(view.state);
    this.decorations = peerName(this.link);
  }

  update(update: ViewUpdate) {
    const typed = update.transactions.some((transaction) => (
      transaction.annotation(mirroredEdit) !== true
      && (transaction.isUserEvent("input") || transaction.isUserEvent("delete"))
    ));
    if (this.link) this.link = follow(this.link, update, typed);
    // A caret that lands in another name links that pair instead; one that
    // stops outside every name leaves no link at all.
    if (!this.link && update.selectionSet && !typed) this.link = activateAt(update.state);
    if (this.link && update.docChanged && typed) this.queueMirror();
    this.decorations = peerName(this.link);
  }

  destroy() {
    this.destroyed = true;
  }

  private queueMirror() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (!this.destroyed) this.mirror();
    });
  }

  private mirror() {
    const link = this.link;
    if (!link) return;
    const { state } = this.view;
    if (!delimiterHolds(state.doc, link.side, link.from, link.to)
      || !delimiterHolds(state.doc, other(link.side), link.peerFrom, link.peerTo)) return;
    const name = state.doc.sliceString(link.from, link.to);
    if (name === state.doc.sliceString(link.peerFrom, link.peerTo)) return;
    this.view.dispatch({
      changes: { from: link.peerFrom, to: link.peerTo, insert: name },
      annotations: [mirroredEdit.of(true), Transaction.userEvent.of("input.type.linked")],
    });
  }
}

/** Keep an edited environment name and its partner name in step (see the top of this file). */
export function environmentNameLink(): Extension {
  return ViewPlugin.fromClass(EnvironmentNameLink, { decorations: (plugin) => plugin.decorations });
}
