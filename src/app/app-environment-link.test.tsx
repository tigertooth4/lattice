import { editorViewAt, openTreeFile, projectSnapshot, refreshableProject, setAutoBuildMode, type Commands } from "./app-test-utils";
import { waitFor } from "@testing-library/react";
import { undo } from "@codemirror/commands";
import { describe, expect, it } from "vitest";
import { appHarness } from "./app-test-mount";
import { documentCanvas } from "./app-test-canvas";

const { renderApp } = appHarness({ documentCanvas });

// "\begin{document}\nHello\n\end{document}\n": the begin name is [7, 15], the end name [28, 36].
const DOC = "\\begin{document}\nHello\n\\end{document}\n";
const RENAMED = "\\begin{documentx}\nHello\n\\end{documentx}\n";

function commands(): Commands {
  return {
    ...refreshableProject(projectSnapshot({ trusted: true }), DOC),
    write_project_file: (args) => ({ content: (args as { content: string }).content, hadConflicts: false }),
  };
}

const peerNames = () =>
  [...document.querySelectorAll(".source-editor .cm-env-name-peer")].map((node) => node.textContent);

async function openAndRename() {
  setAutoBuildMode("manual");
  renderApp(commands());
  await openTreeFile("main.tex");
  const view = editorViewAt(".source-editor .cm-editor");
  await waitFor(() => expect(view.state.doc.toString()).toBe(DOC));

  view.dispatch({ selection: { anchor: 12 } });
  await waitFor(() => expect(peerNames()).toEqual(["document"]));
  view.dispatch({ changes: { from: 15, insert: "x" }, selection: { anchor: 16 }, userEvent: "input.type" });
  await waitFor(() => expect(view.state.doc.toString()).toBe(RENAMED));
  return view;
}

describe("Linked environment names", () => {
  it("tints the other name and renames both from one edit", async () => {
    const view = await openAndRename();
    expect(view.state.selection.main.head).toBe(16);
    expect(peerNames()).toEqual(["documentx"]);
  });

  it("takes both names back with one undo", async () => {
    const view = await openAndRename();
    undo(view);
    await waitFor(() => expect(view.state.doc.toString()).toBe(DOC));
  });
});
