/**
 * Comment out / uncomment from WebKit's own context menu: the system menu
 * keeps its Cut/Copy/Paste and look-up items, and gains the two comment items
 * natively while the focused selection can take them
 * (src-tauri/src/latex_comment_menu.rs). This extension reports the
 * selection's state and labels to the shell, and lands the chosen edit after
 * the selection blinks three times, one blink every 0.3 s — the same
 * countdown the environment plugins keep.
 */
import { Annotation, StateEffect, Transaction, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { msg } from "@lingui/core/macro";
import { subscribeTauriEvent } from "../../app/effect-helpers";
import { i18n } from "../../i18n";
import { prefersReducedMotion } from "../../lib/reduced-motion";
import { commentSelection, selectionIsCommented, uncommentSelection } from "./latex-edits";

const BLINK_MS = 300;
const BLINKS = 3;

const BLINK = Decoration.mark({ class: "cm-comment-blink" });

/** The transaction that lands a comment edit after its blink countdown. */
const commentLands = Annotation.define<boolean>();
const startBlink = StateEffect.define<{ from: number; to: number; uncomment: boolean }>();

type Pending = { from: number; to: number; uncomment: boolean; timer: number };
type Choice = "comment" | "uncomment";

/** The editor a native menu choice applies to; the menu only shows for the
 * focused selection this names. */
let target: EditorView | null = null;
const pushed = new WeakMap<EditorView, string>();

function menuLabels(): { commentLabel: string; uncommentLabel: string } {
  return { commentLabel: i18n._(msg`Comment out`), uncommentLabel: i18n._(msg`Uncomment`) };
}

function selectionState(view: EditorView): { active: boolean; uncomment: boolean } {
  const { from, to } = view.state.selection.main;
  if (!view.hasFocus || from === to) return { active: false, uncomment: false };
  const lineStart = view.state.doc.lineAt(from).from;
  const lineEnd = view.state.doc.lineAt(to - 1).to;
  const uncomment = selectionIsCommented(
    view.state.doc.sliceString(lineStart, lineEnd),
    from - lineStart,
    to - lineStart,
  );
  return { active: true, uncomment };
}

/** Tell the shell what a native menu opened now would offer; repeated states are not resent. */
function pushMenuState(view: EditorView): void {
  const state = selectionState(view);
  if (state.active) target = view;
  else if (target === view) target = null;
  const next = { ...state, ...menuLabels() };
  const key = JSON.stringify(next);
  if (pushed.get(view) === key) return;
  pushed.set(view, key);
  void invoke("set_latex_comment_menu", next).catch(() => undefined);
}

function landEdit(view: EditorView, entry: { from: number; to: number; uncomment: boolean }): void {
  const text = view.state.doc.toString();
  const edit = entry.uncomment
    ? uncommentSelection(text, entry.from, entry.to)
    : commentSelection(text, entry.from, entry.to);
  if (!edit) return;
  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.cursorFrom, head: edit.cursorTo },
    annotations: [commentLands.of(true), Transaction.userEvent.of("input.comment")],
    scrollIntoView: true,
  });
  view.focus();
}

/** Land the chosen change on the selection the menu was opened for. */
export function applyNativeCommentAction(choice: Choice): boolean {
  const view = target;
  if (!view || !view.dom.isConnected) return false;
  const { from, to } = view.state.selection.main;
  if (from === to) return false;
  const entry = { from, to, uncomment: choice === "uncomment" };
  if (prefersReducedMotion()) {
    landEdit(view, entry);
  } else {
    // The countdown alternates selected and unselected; the selection itself
    // goes, and the blinking mark stands in for it, so the off phase shows
    // plain text instead of the selection layer (which the menu click leaves
    // painted). The edit uses the range recorded above either way.
    view.dispatch({ selection: { anchor: from }, effects: startBlink.of(entry) });
  }
  return true;
}

let listening = false;
function listenForChoices(): void {
  if (listening) return;
  listening = true;
  // One subscription per window process; the shell emits to this window only.
  subscribeTauriEvent<string>("latex-comment-action", (choice) => {
    if (choice === "comment" || choice === "uncomment") applyNativeCommentAction(choice);
  });
}

let relabelling = false;
function relabelOnLocaleChange(): void {
  if (relabelling) return;
  relabelling = true;
  i18n.on("change", () => {
    if (target) pushMenuState(target);
  });
}

class CommentBlinks {
  decorations: DecorationSet = Decoration.none;
  private pending: Pending | null = null;

  constructor(private readonly view: EditorView) {
    listenForChoices();
    relabelOnLocaleChange();
    pushMenuState(view);
  }

  update(update: ViewUpdate) {
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) {
        if (effect.is(startBlink)) this.arm(effect.value);
      }
    }
    if (update.docChanged) {
      if (!update.transactions.some((transaction) => transaction.annotation(commentLands) === true)) this.cancel();
    }
    if (update.docChanged || update.selectionSet || update.focusChanged) pushMenuState(this.view);
    this.decorations = this.pending
      ? Decoration.set([BLINK.range(this.pending.from, this.pending.to)])
      : Decoration.none;
  }

  destroy() {
    this.cancel();
    if (target !== this.view) return;
    target = null;
    // The window must forget this editor even as the next tab mounts.
    pushed.delete(this.view);
    const next = { active: false, uncomment: false, ...menuLabels() };
    void invoke("set_latex_comment_menu", next).catch(() => undefined);
  }

  private arm(entry: { from: number; to: number; uncomment: boolean }) {
    this.cancel();
    const pending: Pending = { ...entry, timer: 0 };
    pending.timer = window.setTimeout(() => this.land(pending), BLINK_MS * BLINKS);
    this.pending = pending;
  }

  private cancel() {
    if (this.pending) window.clearTimeout(this.pending.timer);
    this.pending = null;
  }

  private land(entry: Pending) {
    this.cancel();
    landEdit(this.view, entry);
  }
}

export function latexCommentMenu(): Extension {
  return ViewPlugin.fromClass(CommentBlinks, { decorations: (plugin) => plugin.decorations });
}
