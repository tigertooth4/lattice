/**
 * Staged closing of a just-finished `\begin{…}`: Enter (or the typed `}` that
 * ends it) adds only the `\end{…}` line first, tinted through three blinks of
 * 0.3 s; when the last blink ends the indented body line opens and the caret
 * moves there. Until then the caret stays on the `\begin` line. Any other edit
 * or caret move in between calls the opening off and leaves the `\end{…}`
 * where it is: the writer has taken over, and a body line arriving on top of
 * their work would move the caret out from under them.
 *
 * The body line's transaction carries `input.type.compose`, which the editor's
 * history joins to the edit that started the close, so one undo takes the
 * whole block back — the countdown's cancel rules guarantee that edit is still
 * the last one.
 */
import { StateEffect, Transaction, type Extension } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { EnvironmentClose } from "./latex-environments";

const ADDED = Decoration.mark({ class: "cm-env-end-added" });
/** One blink's on and off, and how many blinks the added `\end{…}` gets. */
const BLINK_MS = 300;
const BLINKS = 3;

/** Announces a staged close; the plugin below opens the body line when the blinks end. */
const startEnvironmentClose = StateEffect.define<Pending>();

type Pending = {
  /** Where the body line goes: right after the `\begin{…}`. */
  at: number;
  bodyLine: string;
  /** Where the caret lands once the body line is in, counted from `at`. */
  cursorOffset: number;
  /** The added `\end{…}` token, tinted while the body line is pending. */
  blinkFrom: number;
  blinkTo: number;
  timer: number;
};

/**
 * Adds the `\end{…}` line of `close` at `at` (replacing up to `to`), tints it,
 * and opens the body line once the blinks end. `userEvent` groups this edit
 * with the keystroke it completes.
 */
export function addEnvironmentEnd(
  view: EditorView,
  change: { at: number; to: number },
  close: EnvironmentClose,
  userEvent: string,
): void {
  const endToken = close.endLine.slice(close.endLine.lastIndexOf("\n") + 1);
  const end = change.at + close.endLine.length;
  view.dispatch({
    changes: { from: change.at, to: change.to, insert: close.endLine },
    selection: { anchor: change.at },
    scrollIntoView: true,
    effects: startEnvironmentClose.of({
      at: change.at,
      bodyLine: close.bodyLine,
      cursorOffset: close.cursorOffset,
      blinkFrom: end - endToken.length,
      blinkTo: end,
      timer: 0,
    }),
    userEvent,
  });
}

class EnvironmentAutoClose {
  decorations: DecorationSet = Decoration.none;
  private pending: Pending | null = null;
  private destroyed = false;
  constructor(private readonly view: EditorView) {}
  update(update: ViewUpdate) {
    let started: Pending | null = null;
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) if (effect.is(startEnvironmentClose)) started = effect.value;
    }
    // The transaction that starts a close is this plugin's own; anything else
    // moving the text or the caret ends the countdown.
    if (started) this.begin(started);
    else if (update.docChanged || update.selectionSet) this.cancel();
    this.decorations = this.pending
      ? Decoration.set([ADDED.range(this.pending.blinkFrom, this.pending.blinkTo)], true)
      : Decoration.none;
  }
  destroy() {
    this.destroyed = true;
    this.cancel();
  }
  private begin(pending: Pending) {
    this.cancel();
    pending.timer = window.setTimeout(() => this.open(pending), BLINK_MS * BLINKS);
    this.pending = pending;
  }
  private cancel() {
    if (!this.pending) return;
    window.clearTimeout(this.pending.timer);
    this.pending = null;
  }
  private open(pending: Pending) {
    if (this.destroyed || this.pending !== pending) return;
    this.pending = null;
    this.view.dispatch({
      changes: { from: pending.at, insert: pending.bodyLine },
      selection: { anchor: pending.at + pending.cursorOffset },
      scrollIntoView: true,
      annotations: Transaction.userEvent.of("input.type.compose"),
    });
  }
}

export function environmentAutoClose(): Extension {
  return ViewPlugin.fromClass(EnvironmentAutoClose, { decorations: (plugin) => plugin.decorations });
}
