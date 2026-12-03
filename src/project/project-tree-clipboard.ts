import { useRef } from "react";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { msg } from "@lingui/core/macro";
import { i18n } from "../i18n";
import { notifyCopied } from "../telemetry/app-notify";
import type { FileNode } from "../app-types";
import { normalizePointerDraggedPaths } from "./navigator-drag";
import { selectionDirectory } from "./project-tree-files";
import type { ProjectTreeModel } from "./project-tree-pointer-drag";
import { climbsOutside, directoryDocPath, displayDocPath, docAbsolutePath } from "./project-tree-roots";

type ClipboardContext = {
  projectKey: string;
  nodes: ReadonlyMap<string, FileNode>;
  /** Absolute paths of the linked folders, for the paths that climb outside. */
  linkedRoots: readonly string[];
  onCopyEntries: (paths: string[], targetDirectory: string) => Promise<string[]>;
  onPasteImage: (targetDirectory: string) => void;
  onError: (message: string) => void;
};

/**
 * Command-C puts the selected files' absolute paths on the clipboard. Command-V
 * copies those files into the selected directory while the clipboard still
 * holds exactly that text, and otherwise pastes a clipboard image as a figure.
 * Only project files are copied into the project from the clipboard: a linked
 * folder's file stays where it is.
 */
export function useProjectTreeClipboard(model: ProjectTreeModel, current: () => ClipboardContext) {
  const copiedEntriesRef = useRef<Promise<{ projectKey: string; paths: string[]; text: string }> | null>(null);
  const copy = () => {
    const context = current();
    const docPaths = normalizePointerDraggedPaths(model.getSelectedPaths())
      .map((path) => displayDocPath(path, context.nodes))
      .filter((path): path is string => path !== null);
    if (!docPaths.length) return;
    const { projectKey, linkedRoots } = context;
    const text = docPaths.map((path) => docAbsolutePath(projectKey, linkedRoots, path)).join("\n");
    const copied = writeText(text).then(() => ({ projectKey, paths: docPaths, text }));
    copiedEntriesRef.current = copied;
    const count = docPaths.length;
    void copied.then(
      () => notifyCopied(count === 1 ? i18n._(msg`Path copied`) : i18n._(msg`${count} paths copied`)),
      (reason) => {
        if (copiedEntriesRef.current === copied) copiedEntriesRef.current = null;
        current().onError(String(reason));
      },
    );
  };
  const paste = async () => {
    const context = current();
    const displayTarget = selectionDirectory(model.getSelectedPaths().at(-1) ?? "", context.nodes);
    const targetDirectory = directoryDocPath(displayTarget, context.nodes);
    const { projectKey } = context;
    const copied = await copiedEntriesRef.current?.catch(() => null);
    if (copied?.projectKey === projectKey) {
      // A later copy in an editor or another app must supersede our file selection.
      const text = await readText().catch(() => null);
      if (current().projectKey !== projectKey) return;
      if (text === copied.text) {
        // Files of a linked folder stay where they are: paste is text only.
        if (targetDirectory !== null && !climbsOutside(targetDirectory)
          && copied.paths.every((path) => !climbsOutside(path))) {
          await current().onCopyEntries(copied.paths, targetDirectory);
        }
        return;
      }
    }
    if (current().projectKey === projectKey && targetDirectory !== null && !climbsOutside(targetDirectory)) {
      current().onPasteImage(targetDirectory);
    }
  };
  return { copy, paste };
}
