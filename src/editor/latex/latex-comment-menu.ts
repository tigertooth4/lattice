/**
 * The right-click menu on a non-empty selection in the LaTeX source: cut,
 * copy and paste (intercepting the context menu replaces the system WebView
 * menu, so the clipboard actions come along), then comment out or uncomment.
 * The comment edit lands only after the selection blinks three times, one
 * blink every 0.3 s — the same countdown the environment plugins keep.
 */
import { Annotation, StateEffect, Transaction, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { msg } from "@lingui/core/macro";
import { i18n } from "../../i18n";
import { floatingSurfaceClassName, menuContentClassName, menuItemClassName, menuViewportClassName } from "../../components/ui/menu-surface";
import { popupMotionClassName } from "../../components/ui/popup-motion";
import { prefersReducedMotion } from "../../lib/reduced-motion";
import { element } from "../dom-utils";
import { commentSelection, selectionIsCommented, uncommentSelection } from "./latex-edits";

const BLINK_MS = 300;
const BLINKS = 3;

const BLINK = Decoration.mark({ class: "cm-comment-blink" });

/** The transaction that lands a comment edit after its blink countdown. */
const commentLands = Annotation.define<boolean>();
const showMenu = StateEffect.define<{ x: number; y: number }>();
const startBlink = StateEffect.define<{ from: number; to: number; uncomment: boolean }>();

type Pending = { from: number; to: number; uncomment: boolean; timer: number };

class CommentMenu {
  decorations: DecorationSet = Decoration.none;
  private pending: Pending | null = null;
  private menu: HTMLElement | null = null;

  constructor(private readonly view: EditorView) {}

  update(update: ViewUpdate) {
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) {
        if (effect.is(showMenu)) this.openMenu(effect.value.x, effect.value.y);
        if (effect.is(startBlink)) this.arm(effect.value);
      }
    }
    if (update.docChanged) {
      if (!update.transactions.some((transaction) => transaction.annotation(commentLands) === true)) this.cancel();
      this.closeMenu();
    } else if (update.selectionSet) {
      this.cancel();
      this.closeMenu();
    }
    this.decorations = this.pending
      ? Decoration.set([BLINK.range(this.pending.from, this.pending.to)])
      : Decoration.none;
  }

  destroy() {
    this.cancel();
    this.closeMenu();
  }

  private openMenu(x: number, y: number) {
    this.closeMenu();
    const { from, to } = this.view.state.selection.main;
    if (from === to) return;
    const uncomment = selectionIsCommented(this.view.state.doc.toString(), from, to);
    const menu = element("div", `latex-comment-menu ${floatingSurfaceClassName} ${menuContentClassName} ${popupMotionClassName}`);
    menu.setAttribute("role", "menu");
    menu.style.position = "fixed";
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    // The pointer resting on a row must not take the editor's focus or selection.
    menu.addEventListener("pointerdown", (event) => event.preventDefault());
    const list = element("div", menuViewportClassName);
    const item = (label: string, run: () => void) => {
      const button = element("button", menuItemClassName, label);
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.addEventListener("click", () => {
        this.closeMenu();
        run();
      });
      list.append(button);
    };
    item(i18n._(msg({ context: "macOS menu bar", message: "Cut" })), () => this.cut(from, to));
    item(i18n._(msg({ context: "macOS menu bar", message: "Copy" })), () => this.copy(from, to));
    item(i18n._(msg({ context: "macOS menu bar", message: "Paste" })), () => this.paste());
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Tailwind utilities, the dropdown separator's own
    const separator = element("div", "-mx-1 my-1 h-px bg-border");
    separator.setAttribute("role", "separator");
    list.append(separator);
    item(uncomment ? i18n._(msg`Uncomment`) : i18n._(msg`Comment out`), () => this.beginComment(from, to, uncomment));
    menu.append(list);
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    this.menu = menu;
    document.addEventListener("pointerdown", this.onOutsidePointerDown, true);
    document.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("scroll", this.onAway, true);
    window.addEventListener("resize", this.onAway);
  }

  private closeMenu() {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    document.removeEventListener("pointerdown", this.onOutsidePointerDown, true);
    document.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("scroll", this.onAway, true);
    window.removeEventListener("resize", this.onAway);
  }

  private readonly onOutsidePointerDown = (event: PointerEvent) => {
    if (event.target instanceof Node && this.menu?.contains(event.target)) return;
    this.closeMenu();
  };

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.closeMenu();
  };

  private readonly onAway = () => this.closeMenu();

  private copy(from: number, to: number) {
    void writeClipboard(this.view.state.doc.sliceString(from, to));
  }

  private cut(from: number, to: number) {
    void writeClipboard(this.view.state.doc.sliceString(from, to));
    this.view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete.cut" });
    this.view.focus();
  }

  private paste() {
    void readClipboard().then((text) => {
      if (!text) return;
      const { from, to } = this.view.state.selection.main;
      this.view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: "input.paste",
      });
      this.view.focus();
    });
  }

  private beginComment(from: number, to: number, uncomment: boolean) {
    if (prefersReducedMotion()) {
      this.land({ from, to, uncomment });
      return;
    }
    this.view.dispatch({ effects: startBlink.of({ from, to, uncomment }) });
  }

  private arm(value: { from: number; to: number; uncomment: boolean }) {
    this.cancel();
    const entry: Pending = { ...value, timer: 0 };
    entry.timer = window.setTimeout(() => this.land(entry), BLINK_MS * BLINKS);
    this.pending = entry;
  }

  private cancel() {
    if (this.pending) window.clearTimeout(this.pending.timer);
    this.pending = null;
  }

  private land(entry: { from: number; to: number; uncomment: boolean }) {
    this.cancel();
    const text = this.view.state.doc.toString();
    const edit = entry.uncomment
      ? uncommentSelection(text, entry.from, entry.to)
      : commentSelection(text, entry.from, entry.to);
    if (!edit) return;
    this.view.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: { anchor: edit.cursorFrom, head: edit.cursorTo },
      annotations: [commentLands.of(true), Transaction.userEvent.of("input.comment")],
      scrollIntoView: true,
    });
    this.view.focus();
  }
}

async function writeClipboard(text: string): Promise<void> {
  try {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  } catch {
    await navigator.clipboard?.writeText(text);
  }
}

async function readClipboard(): Promise<string> {
  try {
    const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
    return await readText();
  } catch {
    return (await navigator.clipboard?.readText()) ?? "";
  }
}

export function latexCommentMenu(): Extension {
  return [
    ViewPlugin.fromClass(CommentMenu, { decorations: (plugin) => plugin.decorations }),
    // Registered after the citation reason editor's own contextmenu handler:
    // a right-click on a citation key files its reason and never reaches this.
    EditorView.domEventHandlers({
      contextmenu(event, view) {
        const { from, to } = view.state.selection.main;
        if (from === to) return false;
        event.preventDefault();
        view.dispatch({ effects: showMenu.of({ x: event.clientX, y: event.clientY }) });
        return true;
      },
    }),
  ];
}