import { editorViewAt, openTreeFile, projectSnapshot, refreshableProject, setAutoBuildMode, type Commands } from "./app-test-utils";
import { waitFor } from "@testing-library/react";
import { undo } from "@codemirror/commands";
import { describe, expect, it } from "vitest";
import { appHarness } from "./app-test-mount";
import { documentCanvas } from "./app-test-canvas";

const { renderApp } = appHarness({ documentCanvas });

// "\begin{document}\nHello\n\end{document}\n": the begin token is [0, 16), the end [23, 37).
const DOC = "\\begin{document}\nHello\n\\end{document}\n";
const HALF = "\nHello\n\\end{document}\n";
const BOTH = "\nHello\n\n";

function commands(): Commands {
  return {
    ...refreshableProject(projectSnapshot({ trusted: true }), DOC),
    write_project_file: (args) => ({ content: (args as { content: string }).content, hadConflicts: false }),
  };
}

const doomed = () =>
  [...document.querySelectorAll(".source-editor .cm-env-name-doomed")].map((node) => node.textContent);

async function openAndDelete() {
  setAutoBuildMode("manual");
  renderApp(commands());
  await openTreeFile("main.tex");
  const view = editorViewAt(".source-editor .cm-editor");
  await waitFor(() => expect(view.state.doc.toString()).toBe(DOC));

  view.dispatch({ changes: { from: 0, to: 16, insert: "" }, selection: { anchor: 0 }, userEvent: "delete.cut" });
  expect(view.state.doc.toString()).toBe(HALF);
  await waitFor(() => expect(doomed()).toEqual(["\\end{document}"]));
  // Four 0.3 s blinks, then the other half goes too.
  await waitFor(() => expect(view.state.doc.toString()).toBe(BOTH), { timeout: 3000 });
  expect(doomed()).toEqual([]);
  return view;
}

describe("Linked environment pair deletion", () => {
  it("blinks the other half of a deleted delimiter, then deletes it", async () => {
    await openAndDelete();
  });

  it("takes both delimiters back with one undo", async () => {
    const view = await openAndDelete();
    undo(view);
    await waitFor(() => expect(view.state.doc.toString()).toBe(DOC));
  });
});
