import {
  editorViewAt, expectNotification, fileNodes, findProjectTreeItem, invokeCalls, nextFrames, openTreeFile, projectSnapshot, refreshableProject, setAutoBuildMode, type Commands,
} from "./app-test-utils";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { InvokeArgs } from "@tauri-apps/api/core";
import { appHarness } from "./app-test-mount";
import { documentCanvas } from "./app-test-canvas";
import { FORMAT_ON_SAVE_KEY } from "../settings/use-format-on-save";
import { FORMAT_INDENT_WIDTH_KEY, FORMAT_LINE_WIDTH_KEY } from "../settings/use-format-options";

const { renderApp } = appHarness({ documentCanvas });

const pathOf = (args: InvokeArgs | undefined) => (args as { path?: string } | undefined)?.path;
const MAIN = "\\begin{document}\n\\section{Long}\nUnformatted\n\\end{document}\n";
const FORMATTED = "\\begin{document}\n  \\section{Long}\n  Formatted by latexindent\n\\end{document}\n";
const INDENTED = "\\begin{document}\n  \\section{Long}\n  Unformatted\n\\end{document}\n";
const OTHER = "\\section{Other}\nA different file\n";
const editorText = () => document.querySelector(".source-editor .cm-content")?.textContent ?? "";

/** A project whose latexindent answers only when the test says so. */
function slowFormatter() {
  let finish: (formatted: string) => void = () => {};
  const commands = {
    ...refreshableProject(projectSnapshot({ trusted: true, files: fileNodes("main.tex", "other.tex") })),
    read_project_file: (args) => (pathOf(args) === "other.tex" ? OTHER : MAIN),
    write_project_file: (args) => ({ content: (args as { content: string }).content, hadConflicts: false }),
    format_latex: () => new Promise<string>((resolve) => { finish = resolve; }),
  } satisfies Commands;
  return { commands, finish: (formatted: string) => finish(formatted) };
}

async function formatFromPalette() {
  fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true });
  const palette = await screen.findByRole("searchbox", { name: "Command palette" });
  fireEvent.change(palette, { target: { value: "Format document" } });
  fireEvent.keyDown(palette, { key: "Enter" });
  await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1));
}

// latexindent takes seconds on a long file. Its result went to whichever
// file was open when it came back, so formatting main.tex and switching to
// other.tex meanwhile turned other.tex into main.tex, and autosave wrote that
// to disk (implicit-state audit S4).
describe("Format document", () => {
  it("formats the file it was run on", async () => {
    const formatter = slowFormatter();
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));

    await formatFromPalette();
    formatter.finish(FORMATTED);
    await waitFor(() => expect(editorText()).toContain("Formatted by latexindent"));
  });

  it("formats at the configured line width and indent", async () => {
    localStorage.setItem(FORMAT_LINE_WIDTH_KEY, "100");
    localStorage.setItem(FORMAT_INDENT_WIDTH_KEY, "4");
    const formatter = slowFormatter();
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));

    await formatFromPalette();
    const [[, args]] = invokeCalls("format_latex");
    expect(args).toMatchObject({ path: "main.tex", lineWidth: 100, indentWidth: 4 });
  });

  it("keeps the caret and selection with their text when formatting", async () => {
    const formatter = slowFormatter();
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));
    const view = editorViewAt(".source-editor .cm-editor");
    view.dispatch({ selection: { anchor: MAIN.indexOf("Long") + 2, head: MAIN.indexOf("Unformatted") + 4 } });

    await formatFromPalette();
    formatter.finish(INDENTED);

    await waitFor(() => expect(view.state.doc.toString()).toBe(INDENTED));
    expect(view.state.selection.main.anchor).toBe(INDENTED.indexOf("Long") + 2);
    expect(view.state.selection.main.head).toBe(INDENTED.indexOf("Unformatted") + 4);
  });

  it("drops a result that comes back after the writer switched files, and says so", async () => {
    const formatter = slowFormatter();
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));

    await formatFromPalette();
    await openTreeFile("other.tex");
    await waitFor(() => expect(editorText()).toContain("A different file"));
    formatter.finish(FORMATTED);

    await expectNotification(/main\.tex changed while it was being formatted, so the result was not applied/);
    expect(editorText()).toContain("A different file");
    expect(editorText()).not.toContain("Formatted by latexindent");
    expect(invokeCalls("write_project_file", (args) => (args as { content?: string }).content === FORMATTED)).toEqual([]);

    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));
  });

  it("keeps what the writer typed into the file while it was being formatted", async () => {
    const formatter = slowFormatter();
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));

    await formatFromPalette();
    const view = editorViewAt(".source-editor .cm-editor");
    view.dispatch({ changes: { from: view.state.doc.length, insert: "Typed meanwhile\n" }, userEvent: "input.type" });
    formatter.finish(FORMATTED);

    await expectNotification(/main\.tex changed while it was being formatted/);
    expect(editorText()).toContain("Typed meanwhile");
    expect(editorText()).not.toContain("Formatted by latexindent");
  });
});

const EDITED = `${MAIN}% edited\n`;
const writes = () => invokeCalls("write_project_file").map(([, args]) => (args as { content: string }).content);

async function openEdited(commands: Commands) {
  localStorage.setItem(FORMAT_ON_SAVE_KEY, "true");
  setAutoBuildMode("manual");
  renderApp(commands);
  await openTreeFile("main.tex");
  const view = editorViewAt(".source-editor .cm-editor");
  view.dispatch({ changes: { from: view.state.doc.length, insert: "% edited\n" }, userEvent: "input.type" });
  return view;
}

describe("Format LaTeX on save", () => {
  it("reformats the file on an explicit save even without edits", async () => {
    const formatter = slowFormatter();
    localStorage.setItem(FORMAT_ON_SAVE_KEY, "true");
    setAutoBuildMode("manual");
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    await waitFor(() => expect(editorText()).toContain("Unformatted"));

    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1));
    formatter.finish(INDENTED);
    await waitFor(() => expect(writes()).toEqual([INDENTED]));
    expect(editorViewAt(".source-editor .cm-editor").state.doc.toString()).toBe(INDENTED);
  });

  it("formats before writing and keeps the formatted buffer clean", async () => {
    const formatter = slowFormatter();
    const view = await openEdited(formatter.commands);
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1));
    formatter.finish(FORMATTED);
    await waitFor(() => expect(writes()).toEqual([FORMATTED]));
    await waitFor(() => expect(view.state.doc.toString()).toBe(FORMATTED));
  });

  it("keeps the caret and selection with their text when formatting on save", async () => {
    const formatter = slowFormatter();
    const view = await openEdited(formatter.commands);
    view.dispatch({ selection: { anchor: MAIN.indexOf("Long") + 2, head: MAIN.indexOf("Unformatted") + 4 } });
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1));
    formatter.finish(INDENTED);
    await waitFor(() => expect(view.state.doc.toString()).toBe(INDENTED));
    expect(view.state.selection.main.anchor).toBe(INDENTED.indexOf("Long") + 2);
    expect(view.state.selection.main.head).toBe(INDENTED.indexOf("Unformatted") + 4);
  });

  it("formats after an automatic save", async () => {
    const formatter = slowFormatter();
    await openEdited(formatter.commands);
    await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1), { timeout: 3_000 });
    formatter.finish(FORMATTED);
    await waitFor(() => expect(writes()).toEqual([FORMATTED]));
  });

  it("saves its snapshot without replacing typing made while formatting", async () => {
    const formatter = slowFormatter();
    const view = await openEdited(formatter.commands);
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1));
    view.dispatch({ changes: { from: view.state.doc.length, insert: "Typed meanwhile\n" }, userEvent: "input.type" });
    formatter.finish(FORMATTED);
    await waitFor(() => expect(writes()).toEqual([EDITED]));
    expect(view.state.doc.toString()).toBe(`${EDITED}Typed meanwhile\n`);
  });

  it("does not apply the result to a file switched to while formatting", async () => {
    const formatter = slowFormatter();
    await openEdited(formatter.commands);
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(invokeCalls("format_latex")).toHaveLength(1));
    fireEvent.click(await findProjectTreeItem("other.tex"));
    await nextFrames(3);
    formatter.finish(FORMATTED);
    await waitFor(() => expect(editorText()).toContain("A different file"));
    expect(writes()).toEqual([EDITED]);
    expect(editorText()).not.toContain("Formatted by latexindent");
  });

  it("saves the original text and explains a formatter failure", async () => {
    const formatter = slowFormatter();
    const view = await openEdited({
      ...formatter.commands,
      format_latex: () => Promise.reject(new Error("latexindent is not installed")),
    });
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(writes()).toEqual([EDITED]));
    expect(view.state.doc.toString()).toBe(EDITED);
    await expectNotification(/saving without formatting/);
  });

  it("does not invoke the formatter when the setting is off", async () => {
    const formatter = slowFormatter();
    setAutoBuildMode("manual");
    renderApp(formatter.commands);
    await openTreeFile("main.tex");
    const view = editorViewAt(".source-editor .cm-editor");
    view.dispatch({ changes: { from: view.state.doc.length, insert: "% edited\n" }, userEvent: "input.type" });
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(writes()).toEqual([EDITED]));
    expect(invokeCalls("format_latex")).toEqual([]);
  });
});
