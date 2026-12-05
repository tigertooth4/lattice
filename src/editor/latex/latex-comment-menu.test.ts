import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokes, listeners } = vi.hoisted(() => ({
  invokes: [] as { command: string; args: Record<string, unknown> }[],
  listeners: [] as ((event: { payload: string }) => void)[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    invokes.push({ command, args });
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, handler: (event: { payload: string }) => void) => {
    listeners.push(handler);
    return () => undefined;
  }),
}));

import { applyNativeCommentAction, latexCommentMenu } from "./latex-comment-menu";

const views: EditorView[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  vi.useRealTimers();
  vi.restoreAllMocks();
  invokes.length = 0;
});

function mount(doc: string): EditorView {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions: [latexCommentMenu()] }),
  });
  views.push(view);
  return view;
}

function focus(view: EditorView): void {
  view.focus();
  if (!view.hasFocus) throw new Error("the editor did not take focus");
}

function select(view: EditorView, from: number, to: number): void {
  view.dispatch({ selection: { anchor: from, head: to } });
}

const lastReport = () => invokes.filter((entry) => entry.command === "set_latex_comment_menu").at(-1)?.args;
const text = (view: EditorView) => view.state.doc.toString();
const blink = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-comment-blink")].map((node) => node.textContent);

describe("the native comment menu", () => {
  it("tells the shell which selection a native menu would act on", () => {
    const view = mount("alpha\nbeta\n");
    focus(view);
    select(view, 0, 10);
    expect(lastReport()).toEqual({
      active: true,
      uncomment: false,
      commentLabel: "Comment out",
      uncommentLabel: "Uncomment",
    });

    select(view, 3, 3);
    expect(lastReport()).toMatchObject({ active: false });
  });

  it("reports uncomment when every touched line is already commented", () => {
    const view = mount("% alpha\n% beta\n");
    focus(view);
    select(view, 0, 13);
    expect(lastReport()).toMatchObject({ active: true, uncomment: true });
  });

  it("hides the menu items when the editor loses focus", () => {
    const view = mount("alpha\n");
    focus(view);
    select(view, 0, 5);
    expect(lastReport()).toMatchObject({ active: true });

    view.contentDOM.blur();
    vi.advanceTimersByTime(10);
    expect(lastReport()).toMatchObject({ active: false });
  });

  it("comments after the selection blinks three times", () => {
    const view = mount("alpha\nbeta\n");
    focus(view);
    select(view, 0, 10);
    expect(applyNativeCommentAction("comment")).toBe(true);
    // The selection collapses so the mark alternates highlighted and plain;
    // the recorded range still lands the comment.
    expect(view.state.selection.main.empty).toBe(true);
    expect(blink(view)).toEqual(["alpha", "beta"]);
    expect(text(view)).toBe("alpha\nbeta\n");

    vi.advanceTimersByTime(899);
    expect(text(view)).toBe("alpha\nbeta\n");
    expect(blink(view)).toEqual(["alpha", "beta"]);

    vi.advanceTimersByTime(1);
    expect(text(view)).toBe("% alpha\n% beta\n");
    expect(blink(view)).toEqual([]);
  });

  it("lands the choice that came back from the native menu", () => {
    const view = mount("% alpha\n");
    focus(view);
    select(view, 0, 7);
    listeners[0]({ payload: "uncomment" });
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("alpha\n");
  });

  it("applies at once when the writer asked for reduced motion", () => {
    const original = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ ...original(query), matches: true }));
    const view = mount("alpha\n");
    focus(view);
    select(view, 0, 5);
    expect(applyNativeCommentAction("comment")).toBe(true);
    expect(text(view)).toBe("% alpha\n");
    expect(blink(view)).toEqual([]);
  });

  it("calls the comment off when the writer edits during the blink", () => {
    const view = mount("alpha\nbeta\n");
    focus(view);
    select(view, 0, 10);
    applyNativeCommentAction("comment");
    expect(blink(view)).toEqual(["alpha", "beta"]);

    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
    expect(blink(view)).toEqual([]);

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("xalpha\nbeta\n");
  });

  it("comments a partial line, moving the trailing remainder to the next line", () => {
    const view = mount("hello world\n");
    focus(view);
    select(view, 0, 5);
    applyNativeCommentAction("comment");
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("% hello\n world\n");
  });

  it("does nothing without a selection", () => {
    const view = mount("alpha\n");
    focus(view);
    select(view, 2, 2);
    expect(applyNativeCommentAction("comment")).toBe(false);
    expect(blink(view)).toEqual([]);
  });

  it("clears the window's menu when its editor goes away", () => {
    const view = mount("alpha\n");
    focus(view);
    select(view, 0, 5);
    view.destroy();
    views.splice(views.indexOf(view), 1);
    expect(lastReport()).toMatchObject({ active: false });
  });
});
