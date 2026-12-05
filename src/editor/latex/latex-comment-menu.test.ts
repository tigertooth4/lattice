import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { latexCommentMenu } from "./latex-comment-menu";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(async () => undefined),
  readText: vi.fn(async () => ""),
}));

const views: EditorView[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  document.querySelectorAll(".latex-comment-menu").forEach((node) => node.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(doc: string): EditorView {
  const state = EditorState.create({ doc, extensions: [latexCommentMenu()] });
  const view = new EditorView({ parent: document.body, state });
  views.push(view);
  return view;
}

const text = (view: EditorView) => view.state.doc.toString();
const blink = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-comment-blink")].map((node) => node.textContent);
const menu = () => document.querySelector(".latex-comment-menu");
const items = () =>
  [...document.querySelectorAll('.latex-comment-menu [role="menuitem"]')].map((node) => node.textContent);
const clickItem = (label: string) => {
  const node = [...document.querySelectorAll('.latex-comment-menu [role="menuitem"]')]
    .find((entry) => entry.textContent === label);
  (node as HTMLElement).click();
};

function rightClick(view: EditorView, from: number, to: number): boolean {
  view.dispatch({ selection: { anchor: from, head: to } });
  return view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: 120, clientY: 120,
  }));
}

describe("latexCommentMenu", () => {
  it("offers comment out, blinks three times over 0.9 s, then comments", () => {
    const view = mount("alpha\nbeta\n");
    rightClick(view, 0, 10);
    expect(items()).toContain("Comment out");
    expect(items()).toEqual(expect.arrayContaining(["Cut", "Copy", "Paste"]));

    clickItem("Comment out");
    expect(menu()).toBeNull();
    expect(blink(view)).toEqual(["alpha", "beta"]);
    expect(text(view)).toBe("alpha\nbeta\n");

    vi.advanceTimersByTime(899);
    expect(text(view)).toBe("alpha\nbeta\n");
    expect(blink(view)).toEqual(["alpha", "beta"]);

    vi.advanceTimersByTime(1);
    expect(text(view)).toBe("% alpha\n% beta\n");
    expect(blink(view)).toEqual([]);
  });

  it("offers uncomment when every touched line is already commented", () => {
    const view = mount("% alpha\n% beta\n");
    rightClick(view, 0, 13);
    expect(items()).toContain("Uncomment");
    expect(items()).not.toContain("Comment out");

    clickItem("Uncomment");
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("alpha\nbeta\n");
  });

  it("keeps the system menu for an empty selection", () => {
    const view = mount("alpha\n");
    const notPrevented = rightClick(view, 2, 2);
    expect(notPrevented).toBe(true);
    expect(menu()).toBeNull();
  });

  it("comments a partial line, moving the trailing remainder to the next line", () => {
    const view = mount("hello world\n");
    rightClick(view, 0, 5);
    clickItem("Comment out");
    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("% hello\n world\n");
  });

  it("applies at once when the writer asked for reduced motion", () => {
    const original = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ ...original(query), matches: true }));
    const view = mount("alpha\n");
    rightClick(view, 0, 5);
    clickItem("Comment out");
    expect(text(view)).toBe("% alpha\n");
    expect(blink(view)).toEqual([]);
  });

  it("calls the comment off when the writer edits during the blink", () => {
    const view = mount("alpha\nbeta\n");
    rightClick(view, 0, 10);
    clickItem("Comment out");
    expect(blink(view)).toEqual(["alpha", "beta"]);

    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
    expect(blink(view)).toEqual([]);

    vi.advanceTimersByTime(900);
    expect(text(view)).toBe("xalpha\nbeta\n");
  });

  it("cuts the selection through the menu", () => {
    const view = mount("alpha\nbeta\n");
    rightClick(view, 0, 6);
    clickItem("Cut");
    expect(text(view)).toBe("beta\n");
    expect(menu()).toBeNull();
  });

  it("closes the menu on an outside pointer down", () => {
    const view = mount("alpha\n");
    rightClick(view, 0, 5);
    expect(menu()).not.toBeNull();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu()).toBeNull();
  });

  it("closes the menu on Escape", () => {
    const view = mount("alpha\n");
    rightClick(view, 0, 5);
    expect(menu()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu()).toBeNull();
  });
});