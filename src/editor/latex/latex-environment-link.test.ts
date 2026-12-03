import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { historyWithMirroredEdits } from "../mirrored-edit";
import { environmentNameLink } from "./latex-environment-link";

const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((view) => view.destroy()));

function mount(doc: string, selection: number | { anchor: number; head: number }): EditorView {
  const state = EditorState.create({
    doc,
    selection: typeof selection === "number" ? { anchor: selection } : selection,
    extensions: [historyWithMirroredEdits(), environmentNameLink()],
  });
  const view = new EditorView({ parent: document.body, state });
  views.push(view);
  return view;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const peerNames = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-env-name-peer")].map((node) => node.textContent);
const text = (view: EditorView) => view.state.doc.toString();

// "\begin{aa}\n\end{aa}\n": the begin name is [7, 9], the end name [16, 18].
const DOC = "\\begin{aa}\n\\end{aa}\n";
const MIRRORED = "\\begin{aab}\n\\end{aab}\n";

describe("environmentNameLink", () => {
  it("tints the partner name while the caret is between the braces", () => {
    const view = mount(DOC, 0);
    expect(peerNames(view)).toEqual([]);

    view.dispatch({ selection: { anchor: 8 } });
    expect(peerNames(view)).toEqual(["aa"]);
    // A mark, not a second selection: the caret stays on the name being edited.
    expect(view.state.selection.ranges).toHaveLength(1);
    expect(view.state.selection.main.head).toBe(8);

    view.dispatch({ selection: { anchor: 9 } });
    expect(peerNames(view)).toEqual(["aa"]);
    // Just past the closing brace is outside.
    view.dispatch({ selection: { anchor: 10 } });
    expect(peerNames(view)).toEqual([]);
  });

  it("mirrors typing in the \\begin name to the \\end name", async () => {
    const view = mount(DOC, 9);
    view.dispatch({ changes: { from: 9, insert: "b" }, selection: { anchor: 10 }, userEvent: "input.type" });
    await settle();

    expect(text(view)).toBe(MIRRORED);
    expect(view.state.selection.main.head).toBe(10);
    expect(peerNames(view)).toEqual(["aab"]);
  });

  it("mirrors typing in the \\end name back to the \\begin name and keeps the caret", async () => {
    const view = mount(DOC, 18);
    view.dispatch({ changes: { from: 18, insert: "b" }, selection: { anchor: 19 }, userEvent: "input.type" });
    await settle();

    expect(text(view)).toBe(MIRRORED);
    // The mirror landed before the caret (the begin name), so the caret moved
    // with its text: still between the typed "b" and the closing brace.
    expect(view.state.selection.main.head).toBe(20);
  });

  it("replaces both names when the whole name is selected and retyped", async () => {
    const view = mount(DOC, { anchor: 7, head: 9 });
    view.dispatch({ changes: { from: 7, to: 9, insert: "xx" }, selection: { anchor: 9 }, userEvent: "input.type" });
    await settle();

    expect(text(view)).toBe("\\begin{xx}\n\\end{xx}\n");
    expect(view.state.selection.main.head).toBe(9);
  });

  it("keeps following when the name is emptied and typed again", async () => {
    const view = mount(DOC, { anchor: 7, head: 9 });
    view.dispatch({ changes: { from: 7, to: 9, insert: "" }, selection: { anchor: 7 }, userEvent: "delete.cut" });
    await settle();
    expect(text(view)).toBe("\\begin{}\n\\end{}\n");
    expect(peerNames(view)).toEqual([]);

    view.dispatch({ changes: { from: 7, insert: "c" }, selection: { anchor: 8 }, userEvent: "input.type" });
    await settle();
    expect(text(view)).toBe("\\begin{c}\n\\end{c}\n");
  });

  it("ends the link when the caret leaves the braces", async () => {
    const view = mount(DOC, 8);
    expect(peerNames(view)).toEqual(["aa"]);

    view.dispatch({ selection: { anchor: 0 } });
    expect(peerNames(view)).toEqual([]);

    // An edit to one name no longer reaches the other.
    view.dispatch({ changes: { from: 18, insert: "z" }, userEvent: "input.type" });
    await settle();
    expect(text(view)).toBe("\\begin{aa}\n\\end{aaz}\n");
  });

  it("pairs nested environments of the same name from the outside in", async () => {
    const doc = "\\begin{a}\n\\begin{a}\n\\end{a}\n\\end{a}\n";
    const outer = mount(doc, 8);
    outer.dispatch({ changes: { from: 8, insert: "b" }, selection: { anchor: 9 }, userEvent: "input.type" });
    await settle();
    expect(text(outer)).toBe("\\begin{ab}\n\\begin{a}\n\\end{a}\n\\end{ab}\n");

    const inner = mount(doc, 26);
    inner.dispatch({ changes: { from: 26, insert: "b" }, selection: { anchor: 27 }, userEvent: "input.type" });
    await settle();
    expect(text(inner)).toBe("\\begin{a}\n\\begin{ab}\n\\end{ab}\n\\end{a}\n");
  });

  it("leaves a begin without its end alone", async () => {
    const view = mount("\\begin{aa}\n", 8);
    expect(peerNames(view)).toEqual([]);
    view.dispatch({ changes: { from: 9, insert: "b" }, selection: { anchor: 10 }, userEvent: "input.type" });
    await settle();
    expect(text(view)).toBe("\\begin{aab}\n");
  });

  it("takes both names back with one undo", async () => {
    const view = mount(DOC, 9);
    view.dispatch({ changes: { from: 9, insert: "b" }, selection: { anchor: 10 }, userEvent: "input.type" });
    await settle();
    expect(text(view)).toBe(MIRRORED);

    undo(view);
    expect(text(view)).toBe(DOC);
  });

  it("ends the link when an outside edit leaves the names different", async () => {
    const view = mount(DOC, 8);
    view.dispatch({ changes: { from: 16, to: 18, insert: "zz" } });
    expect(peerNames(view)).toEqual([]);

    view.dispatch({ changes: { from: 9, insert: "b" }, selection: { anchor: 10 }, userEvent: "input.type" });
    await settle();
    expect(text(view)).toBe("\\begin{aab}\n\\end{zz}\n");
  });
});
