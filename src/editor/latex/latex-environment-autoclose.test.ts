import { undo } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { historyWithMirroredEdits } from "../mirrored-edit";
import { insertLatexNewline, latexEditorExtensions, type LatexEditorLiveData } from "./latex-editor";
import { environmentAutoClose } from "./latex-environment-autoclose";

const views: EditorView[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  vi.useRealTimers();
});

function mount(doc: string, caret: number, extensions: Extension[] = [environmentAutoClose()]): EditorView {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor: caret },
      extensions: [historyWithMirroredEdits(), ...extensions],
    }),
  });
  views.push(view);
  return view;
}

const text = (view: EditorView) => view.state.doc.toString();
const head = (view: EditorView) => view.state.selection.main.head;
const flash = (view: EditorView) => [...view.dom.querySelectorAll(".cm-env-end-added")].map((node) => node.textContent);

/** `\begin{aaa}` and the newline after it, with the environment still open. */
const OPEN = "\\begin{aaa}\n";
const CLOSED = "\\begin{aaa}\n\\end{aaa}\n";
const BODY = "\\begin{aaa}\n  \n\\end{aaa}\n";

const EMPTY_LIVE: LatexEditorLiveData = {
  citationKeys: [], citations: [], references: [], unusedLabels: [], unusedCitations: [], localMacros: [],
  graphicsRoots: [], projectPaths: [], spellingWords: [],
};

describe("environmentAutoClose", () => {
  it("adds just the \\end first, flashes it, and opens the body line when the blinks end", () => {
    const view = mount(OPEN, 11);
    expect(insertLatexNewline(view)).toBe(true);

    expect(text(view)).toBe(CLOSED);
    // The caret stays on the \begin line; the tint marks only the added token.
    expect(head(view)).toBe(11);
    expect(flash(view)).toEqual(["\\end{aaa}"]);

    vi.advanceTimersByTime(899);
    expect(text(view)).toBe(CLOSED);
    vi.advanceTimersByTime(1);
    expect(text(view)).toBe(BODY);
    expect(head(view)).toBe(14);
    expect(flash(view)).toEqual([]);
  });

  it("keeps the \\begin line's indent for both added lines and starts a list's first item", () => {
    const view = mount("  \\begin{itemize}\n", 17);
    insertLatexNewline(view);
    expect(text(view)).toBe("  \\begin{itemize}\n  \\end{itemize}\n");

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("  \\begin{itemize}\n    \\item \n  \\end{itemize}\n");
    expect(head(view)).toBe(28);
  });

  it("replaces blanks after the \\begin before adding the \\end", () => {
    const view = mount("\\begin{aaa}  \n", 13);
    insertLatexNewline(view);
    expect(text(view)).toBe(CLOSED);

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe(BODY);
    expect(head(view)).toBe(14);
  });

  it("closes a nested environment of the same name inside a closed one", () => {
    const source = "\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n\\end{itemize}";
    const view = mount(source, 43);
    insertLatexNewline(view);
    expect(text(view)).toBe("\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n  \\end{itemize}\n\\end{itemize}");

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item \n  \\end{itemize}\n\\end{itemize}");
    expect(head(view)).toBe(54);
  });

  it("leaves the \\end where it is when the writer edits before the blinks end", () => {
    const view = mount(OPEN, 11);
    insertLatexNewline(view);
    view.dispatch({ changes: { from: 11, insert: "x" }, selection: { anchor: 12 }, userEvent: "input.type" });

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("\\begin{aaa}x\n\\end{aaa}\n");
    expect(flash(view)).toEqual([]);
  });

  it("ends the countdown when the caret moves away", () => {
    const view = mount(OPEN, 11);
    insertLatexNewline(view);
    view.dispatch({ selection: { anchor: 0 } });

    expect(flash(view)).toEqual([]);
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe(CLOSED);
    expect(head(view)).toBe(0);
  });

  it("takes the whole block back with one undo", () => {
    const view = mount(OPEN, 11);
    insertLatexNewline(view);
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe(BODY);

    undo(view);
    expect(text(view)).toBe(OPEN);
  });

  it("takes just the inserted \\end back when undone during the blinks", () => {
    const view = mount(OPEN, 11);
    insertLatexNewline(view);
    undo(view);

    expect(text(view)).toBe(OPEN);
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe(OPEN);
    expect(flash(view)).toEqual([]);
  });

  it("adds only the indented line when the setting is off", () => {
    const view = mount(OPEN, 11);
    expect(insertLatexNewline(view, { autoCloseEnvironments: false })).toBe(true);

    expect(text(view)).toBe("\\begin{aaa}\n  \n");
    expect(head(view)).toBe(14);
    expect(flash(view)).toEqual([]);
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("\\begin{aaa}\n  \n");
  });

  it("stages the close when the closing brace is typed instead of stepped over", () => {
    const view = mount("\\begin{aaa", 10, [latexEditorExtensions({ live: { current: EMPTY_LIVE } })]);
    view.dispatch({ changes: { from: 10, insert: "}" }, selection: { anchor: 11 }, userEvent: "input.type" });

    expect(text(view)).toBe("\\begin{aaa}\n\\end{aaa}");
    expect(head(view)).toBe(11);
    expect(flash(view)).toEqual(["\\end{aaa}"]);

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("\\begin{aaa}\n  \n\\end{aaa}");
    expect(head(view)).toBe(14);
  });

  it("adds nothing when the closing brace is typed with the setting off", () => {
    const view = mount("\\begin{aaa", 10, [latexEditorExtensions({ live: { current: EMPTY_LIVE }, autoCloseEnvironments: false })]);
    view.dispatch({ changes: { from: 10, insert: "}" }, selection: { anchor: 11 }, userEvent: "input.type" });

    expect(text(view)).toBe("\\begin{aaa}");
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("\\begin{aaa}");
  });
});
