import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { environmentPairDelete } from "./latex-environment-pair-delete";

const views: EditorView[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  vi.useRealTimers();
});

function mount(doc: string): EditorView {
  const state = EditorState.create({ doc, extensions: [history(), environmentPairDelete()] });
  const view = new EditorView({ parent: document.body, state });
  views.push(view);
  return view;
}

const del = (view: EditorView, from: number, to: number) =>
  view.dispatch({ changes: { from, to, insert: "" }, selection: { anchor: from }, userEvent: "delete.cut" });
const doomed = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-env-name-doomed")].map((node) => node.textContent);
const text = (view: EditorView) => view.state.doc.toString();

// "\begin{aaa}\nBody\n\end{aaa}\n": the begin token is [0, 11), the end [17, 26).
const DOC = "\\begin{aaa}\nBody\n\\end{aaa}\n";

describe("environmentPairDelete", () => {
  it("blinks the other half after a \\begin is deleted, then deletes it", () => {
    const view = mount(DOC);
    del(view, 0, 11);
    expect(text(view)).toBe("\nBody\n\\end{aaa}\n");
    expect(doomed(view)).toEqual(["\\end{aaa}"]);

    // Four blinks of 0.3 s: nothing goes until they have played.
    vi.advanceTimersByTime(1199);
    expect(text(view)).toBe("\nBody\n\\end{aaa}\n");
    expect(doomed(view)).toEqual(["\\end{aaa}"]);

    vi.advanceTimersByTime(1);
    expect(text(view)).toBe("\nBody\n\n");
    expect(doomed(view)).toEqual([]);
  });

  it("blinks the other half after an \\end is deleted, then deletes it", () => {
    const view = mount(DOC);
    del(view, 17, 26);
    expect(doomed(view)).toEqual(["\\begin{aaa}"]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n\n");
  });

  it("keeps the countdown while the writer only moves the caret", () => {
    const view = mount(DOC);
    del(view, 0, 11);
    view.dispatch({ selection: { anchor: 3 } });
    expect(doomed(view)).toEqual(["\\end{aaa}"]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n\n");
  });

  it("calls the deletion off when the writer edits again", () => {
    const view = mount(DOC);
    del(view, 0, 11);
    view.dispatch({ changes: { from: 15, insert: "x" }, userEvent: "input.type" });
    expect(doomed(view)).toEqual([]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n\\end{aaa}x\n");
  });

  it("calls the deletion off when the deletion is undone", () => {
    const view = mount(DOC);
    del(view, 0, 11);
    undo(view);
    expect(text(view)).toBe(DOC);
    expect(doomed(view)).toEqual([]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe(DOC);
  });

  it("calls an earlier countdown off when another edit lands", () => {
    const view = mount("\\begin{aaa}\n\\end{aaa}\n\\begin{aaa}\n\\end{aaa}\n");
    del(view, 0, 11);
    expect(doomed(view)).toEqual(["\\end{aaa}"]);

    del(view, 11, 22);
    expect(doomed(view)).toEqual(["\\end{aaa}"]);
    vi.advanceTimersByTime(1200);
    // Only the second pair's other half went; the first stays.
    expect(text(view)).toBe("\n\\end{aaa}\n\n\n");
  });

  it("does not doom the partner when the edit only breaks the token", () => {
    const view = mount(DOC);
    del(view, 0, 6);
    expect(doomed(view)).toEqual([]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("{aaa}\nBody\n\\end{aaa}\n");
  });

  it("leaves the partner alone when the deletion carries more than the delimiter", () => {
    const view = mount(DOC);
    del(view, 0, 16);
    expect(doomed(view)).toEqual([]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\n\\end{aaa}\n");
  });

  it("does nothing when one edit takes both delimiters", () => {
    const view = mount(DOC);
    del(view, 0, 27);
    expect(doomed(view)).toEqual([]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("");
  });

  it("leaves a delimiter without its pair alone", () => {
    const view = mount("\\begin{aaa}\nBody\n");
    del(view, 0, 11);
    expect(doomed(view)).toEqual([]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n");
  });

  it("pairs nested environments of the same name from the inside out", () => {
    const doc = "\\begin{a}\n\\begin{a}\n\\end{a}\n\\end{a}\n";
    const outer = mount(doc);
    del(outer, 0, 9);
    expect(doomed(outer)).toEqual(["\\end{a}"]);
    vi.advanceTimersByTime(1200);
    expect(text(outer)).toBe("\n\\begin{a}\n\\end{a}\n\n");

    const inner = mount(doc);
    del(inner, 20, 27);
    expect(doomed(inner)).toEqual(["\\begin{a}"]);
    vi.advanceTimersByTime(1200);
    expect(text(inner)).toBe("\\begin{a}\n\n\n\\end{a}\n");
  });

  it("carries the line's whitespace along with the deleted token", () => {
    const view = mount("  \\begin{aaa}\nBody\n  \\end{aaa}\n");
    del(view, 0, 13);
    expect(doomed(view)).toEqual(["\\end{aaa}"]);

    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n  \n");
  });

  it("takes both delimiters back with one undo", () => {
    const view = mount(DOC);
    del(view, 0, 11);
    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n\n");

    undo(view);
    expect(text(view)).toBe(DOC);
  });

  it("lets the countdown go when the editor closes", () => {
    const view = mount(DOC);
    del(view, 0, 11);
    view.destroy();
    vi.advanceTimersByTime(1200);
    expect(text(view)).toBe("\nBody\n\\end{aaa}\n");
  });
});
