/**
 * What the project tree shows: the app's `FileNode` snapshot translated into
 * Pierre's path list, under one root row per project and linked folder; the
 * opt-in hidden-files view; and the Git decorations.
 */
import { useEffect, useMemo, useState } from "react";
import { useLatestRef } from "../hooks/use-latest-ref";
import { invoke } from "@tauri-apps/api/core";
import type { GitStatusEntry } from "@pierre/trees";
import type { FileNode, GitFileStatus } from "../app-types";
import { fromPierrePath, toPierreDirectoryPath } from "./navigator-drag";
import { onlyGitStateChanged, onProjectTreeStale } from "./project-files-changed";
import { jsonEqual } from "../lib/equality";
import { visibleInterval } from "../app/effect-helpers";
import { treeRoots, type LinkedRootTree, type TreeRoot } from "./project-tree-roots";

/**
 * The Rust scanner only emits "directory"; "folder" survives because the App
 * test fixtures (outside this directory) still build trees with it.
 */
export const isDirectoryNode = (node: FileNode) => node.kind === "directory" || node.kind === "folder";

/** Pierre addresses a directory with a trailing slash and a file without. */
export function treePath(path: string, directory: boolean): string {
  return directory ? toPierreDirectoryPath(path) : path;
}

export function parentDirectory(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/**
 * The directory a paste or a new entry lands in, as a display path: the
 * selected folder, or the selected file's folder; the row above the roots
 * ("") when nothing is selected.
 */
export function selectionDirectory(selectedPierrePath: string, nodes: ReadonlyMap<string, FileNode>): string {
  const node = nodes.get(selectedPierrePath);
  const path = fromPierrePath(selectedPierrePath);
  return node && isDirectoryNode(node) ? path : parentDirectory(path);
}

type ProjectTreeEntries = {
  directoryPaths: string[];
  /** Keyed by Pierre path; `path` is the document path (project-relative, or `../<label>/…`). */
  nodes: Map<string, FileNode>;
  paths: string[];
  roots: TreeRoot[];
};

/** A removed file hides itself and, when a folder, everything below it. */
function removedFrom(removedFiles: readonly string[]) {
  return (docPath: string) => removedFiles.some(
    (removed) => docPath === removed || docPath.startsWith(`${removed}/`),
  );
}

function projectTreeEntries(
  projectFiles: readonly FileNode[],
  roots: readonly TreeRoot[],
  linkedTrees: readonly LinkedRootTree[],
  removedFiles: readonly string[],
): ProjectTreeEntries {
  const directories = new Set<string>();
  const nodes = new Map<string, FileNode>();
  const paths: string[] = [];
  const isRemoved = removedFrom(removedFiles);
  const registerDirectories = (display: string, directory: boolean) => {
    const segments = fromPierrePath(display).split("/");
    const directorySegmentCount = directory ? segments.length : segments.length - 1;
    for (let index = 1; index <= directorySegmentCount; index += 1) {
      directories.add(`${segments.slice(0, index).join("/")}/`);
    }
  };
  const visit = (root: TreeRoot, node: FileNode): FileNode | null => {
    const display = `${root.prefix}/${node.path}`;
    const docPath = root.linked ? `../${root.label}/${node.path}` : node.path;
    if (isRemoved(docPath)) return null;
    const directory = isDirectoryNode(node);
    registerDirectories(display, directory);
    const mapped: FileNode = { ...node, path: docPath, children: [] };
    nodes.set(treePath(display, directory), mapped);
    paths.push(treePath(display, directory));
    mapped.children = node.children.flatMap((child) => visit(root, child) ?? []);
    return mapped;
  };
  for (const root of roots) {
    const rootPath = treePath(root.prefix, true);
    directories.add(rootPath);
    nodes.set(rootPath, {
      name: root.label, path: root.linked ? `../${root.label}` : "", kind: "directory",
      contentKind: "directory", size: 0, children: [],
    });
    paths.push(rootPath);
    const files = root.linked
      ? linkedTrees.find((tree) => tree.path === root.folder)?.files ?? []
      : projectFiles;
    for (const file of files) visit(root, file);
  }
  return {
    directoryPaths: [...directories],
    nodes,
    paths,
    // A linked folder the scan could not reach keeps its row, marked missing.
    roots: roots.map((root) => (
      root.linked && linkedTrees.find((scanned) => scanned.path === root.folder)?.missing
        ? { ...root, missing: true }
        : root
    )),
  };
}

function hideTemplateFiles(files: FileNode[]): FileNode[] {
  return files.filter((file) => isDirectoryNode(file) || !/\.(sty|bst)$/i.test(file.name))
    .map((file) => isDirectoryNode(file) ? { ...file, children: hideTemplateFiles(file.children) } : file);
}

/** Stored without Pierre's trailing slash; returned in the form the tree wants back. */
export function readExpandedDirectories(key: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(stored)
      ? [...new Set(stored.filter((path): path is string => typeof path === "string"))].map(toPierreDirectoryPath)
      : [];
  } catch {
    return [];
  }
}

/**
 * The expansion a tree opens with: the remembered directories, and every root
 * row when nothing valid was remembered (a first visit, or unreadable
 * storage), so the project's files show without a click. A collapsed-
 * everything tree stores "[]" and stays shut.
 */
export function initialExpandedTrees(key: string, roots: readonly TreeRoot[]): string[] {
  const stored = readExpandedDirectories(key);
  let remembered = false;
  try {
    remembered = Array.isArray(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    // Unreadable storage seeds the roots; persistence just stays off.
  }
  if (remembered) return stored;
  return [...new Set([...stored, ...roots.map((root) => toPierreDirectoryPath(root.prefix))])];
}

const PIERRE_GIT_STATUSES = new Set(["added", "deleted", "ignored", "modified", "renamed", "untracked"]);

/** Backend-only states map conservatively onto Pierre's decorations. */
export function toPierreGitStatus(files: readonly GitFileStatus[], mainPrefix = ""): GitStatusEntry[] {
  return files.map(({ path, status }) => ({
    path: mainPrefix ? `${mainPrefix}/${path}` : path,
    status: (PIERRE_GIT_STATUSES.has(status) ? status : status === "copied" ? "added" : "modified") as GitStatusEntry["status"],
  }));
}

const SHOW_HIDDEN_FILES_KEY = "lattice:show-hidden-files";
/** Stable when nothing is linked, so the entries memo keeps its identity. */
const NO_LINKED_TREES: LinkedRootTree[] = [];

export type ProjectTreeFilesOptions = {
  projectKey: string;
  projectName: string;
  files: FileNode[];
  /** Absolute paths of the folders shown beside the project. */
  linkedRoots: readonly string[];
  removedFiles: readonly string[];
  onError: (message: string) => void;
};

/**
 * The default tree hides template support files. The remembered "show hidden
 * files" view asks the backend for its expanded listing instead, refreshed by
 * the file watcher and a slow poll for watcher-less hosts. The linked folders
 * are not watched, so their trees refresh with the same prompts.
 */
export function useProjectTreeFiles({
  projectKey, projectName, files, linkedRoots, removedFiles, onError,
}: ProjectTreeFilesOptions) {
  const [showHidden, setShowHidden] = useState(() => {
    try { return localStorage.getItem(SHOW_HIDDEN_FILES_KEY) === "true"; }
    catch { return false; }
  });
  const [expandedTree, setExpandedTree] = useState<{ root: string; files: FileNode[] } | null>(null);
  const [linkedTrees, setLinkedTrees] = useState<{ root: string; trees: LinkedRootTree[] } | null>(null);
  const toggleHidden = () => {
    const next = !showHidden;
    setShowHidden(next);
    try { localStorage.setItem(SHOW_HIDDEN_FILES_KEY, String(next)); }
    catch { /* The toggle still works when storage is unavailable. */ }
  };
  const onErrorRef = useLatestRef(onError);
  const linkedSignature = linkedRoots.join("\u0000");
  const watchingLinked = linkedSignature.length > 0;
  useEffect(() => {
    if (!showHidden && !watchingLinked) return;
    let disposed = false;
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        const hidden = await (showHidden
          ? invoke<FileNode[]>("list_project_tree_with_hidden", { projectRoot: projectKey })
          : Promise.resolve(null));
        // Most rescans (each window focus) find nothing new: keep the tree as it is.
        if (!disposed && request === generation && hidden) setExpandedTree((current) => (
          current?.root === projectKey && jsonEqual(current.files, hidden)
            ? current
            : { root: projectKey, files: hidden }
        ));
        if (watchingLinked) {
          const trees = await invoke<LinkedRootTree[]>("list_linked_project_files", {
            projectRoot: projectKey, hidden: showHidden,
          });
          if (!disposed && request === generation) setLinkedTrees((current) => (
            current?.root === projectKey && jsonEqual(current.trees, trees)
              ? current
              : { root: projectKey, trees }
          ));
        }
      } catch (error) {
        if (!disposed && request === generation) onErrorRef.current(String(error));
      }
    };
    void refresh();
    // Git's own writes never change this tree (it leaves `.git` out).
    const stopListening = onProjectTreeStale(projectKey, (paths) => {
      if (!onlyGitStateChanged(paths)) void refresh();
    });
    // The fallback poll also supports watcher-less hosts and the linked
    // folders, which have no watcher; it rests while the window is off
    // screen, and focus (onProjectTreeStale) checks on return.
    const stopPolling = visibleInterval(() => void refresh(), 30_000, { catchUp: false });
    return () => { disposed = true; stopListening(); stopPolling(); };
  }, [showHidden, projectKey, watchingLinked, linkedSignature, files, onErrorRef]);
  const roots = useMemo(
    () => treeRoots(projectKey, projectName, linkedRoots),
    [projectKey, projectName, linkedRoots],
  );
  const linkedForRoot = linkedTrees?.root === projectKey ? linkedTrees.trees : NO_LINKED_TREES;
  const tree = useMemo(() => projectTreeEntries(
    showHidden ? (expandedTree?.root === projectKey ? expandedTree.files : files) : hideTemplateFiles(files),
    roots,
    linkedForRoot,
    removedFiles,
  ), [showHidden, expandedTree, projectKey, files, roots, linkedForRoot, removedFiles]);
  return { showHidden, toggleHidden, tree };
}
