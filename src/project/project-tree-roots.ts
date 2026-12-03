/**
 * The Project pane's root rows: the project itself, labeled with its name,
 * and every linked folder shown beside it (the manifest's `linkedRoots`).
 * Display paths in the tree are `<root label>/<path>`; document paths stay
 * project-relative, or `../<label>/<path>` for a linked folder's file (see
 * `project/paths.rs`). The two forms are converted only at the tree's edges.
 */
import type { FileNode } from "../app-types";
import { absoluteProjectPath } from "../app-utils";
import { baseName } from "../lib/base-name";

/** One linked folder's scanned tree, as `list_linked_project_files` returns it. */
export type LinkedRootTree = {
  path: string;
  name: string;
  /** The folder is gone since it was linked; the row only offers letting it go. */
  missing: boolean;
  files: FileNode[];
};

export type TreeRoot = {
  /** The row label: the project's name, or a linked folder's name. */
  label: string;
  /** Display prefix without a trailing slash; the root row is `<prefix>/`. */
  prefix: string;
  linked: boolean;
  /** The folder's absolute path: the project root or the linked folder. */
  folder: string;
  /** The linked folder is gone since it was attached; the row only offers letting it go. */
  missing?: boolean;
};

/** Whether a document path names a linked folder's file (`../<label>/…`). */
export function climbsOutside(path: string): boolean {
  return path === ".." || path.startsWith("../");
}

/**
 * The pane's roots in display order. A linked folder's name is fixed — its
 * files are addressed by it — so when the project's name collides with one,
 * the project row takes a numeric suffix (display only).
 */
export function treeRoots(
  projectKey: string, projectName: string, linkedRoots: readonly string[],
): TreeRoot[] {
  const linkedLabels = linkedRoots.map((folder) => baseName(folder));
  const taken = (label: string) => linkedLabels.some(
    (existing) => existing.toLocaleLowerCase() === label.toLocaleLowerCase(),
  );
  let label = projectName.trim() || baseName(projectKey);
  for (let suffix = 2; taken(label); suffix += 1) label = `${projectName.trim() || baseName(projectKey)} (${suffix})`;
  return [
    { label, prefix: label, linked: false, folder: projectKey },
    ...linkedRoots.map((folder, index) => (
      { label: linkedLabels[index], prefix: linkedLabels[index], linked: true, folder }
    )),
  ];
}

/** The absolute path a document path names; linked files resolve through their folder. */
export function docAbsolutePath(
  projectKey: string, linkedRoots: readonly string[], docPath: string,
): string {
  if (!climbsOutside(docPath)) return absoluteProjectPath(projectKey, docPath);
  const [label, ...rest] = docPath.split("/").slice(1);
  const folder = linkedRoots.find((root) => baseName(root) === label);
  return folder && rest.length ? absoluteProjectPath(folder, rest.join("/")) : docPath;
}

/** A tree display path as its document path, through the tree's node table. */
export function displayDocPath(
  displayPath: string, nodes: ReadonlyMap<string, FileNode>,
): string | null {
  const node = nodes.get(displayPath) ?? nodes.get(`${displayPath}/`);
  return node ? node.path : null;
}

/**
 * The document path of a directory display path: "" is the project root
 * itself, a linked folder comes back climbing outside. `null` when the tree
 * has no such directory.
 */
export function directoryDocPath(
  displayDirectory: string, nodes: ReadonlyMap<string, FileNode>,
): string | null {
  if (!displayDirectory) return "";
  const node = nodes.get(`${displayDirectory}/`);
  const directory = node && (node.kind === "directory" || node.kind === "folder");
  return directory ? node.path : null;
}

/**
 * A display directory path as the project-relative directory an import can
 * land in: "" is the project root, a project folder is that folder, and a
 * linked folder comes back `null` — imports write inside the project only.
 */
export function displayDirectoryDocPath(
  displayDirectory: string, roots: readonly TreeRoot[],
): string | null {
  if (!displayDirectory) return "";
  const root = roots.find((candidate) => (
    displayDirectory === candidate.prefix || displayDirectory.startsWith(`${candidate.prefix}/`)
  ));
  if (!root || root.linked) return null;
  return displayDirectory === root.prefix ? "" : displayDirectory.slice(root.prefix.length + 1);
}

/** The display path a document path shows at, when the tree lists it; `null` otherwise. */
export function displayPathForDocPath(
  docPath: string, roots: readonly TreeRoot[], nodes: ReadonlyMap<string, FileNode>,
): string | null {
  if (!docPath) return null;
  let display: string;
  if (climbsOutside(docPath)) {
    const [label, ...rest] = docPath.split("/").slice(1);
    const root = roots.find((candidate) => candidate.linked && candidate.label === label);
    if (!root || !rest.length) return null;
    display = `${root.prefix}/${rest.join("/")}`;
  } else {
    const main = roots.find((candidate) => !candidate.linked);
    if (!main) return null;
    display = `${main.prefix}/${docPath}`;
  }
  return nodes.has(display) || nodes.has(`${display}/`) ? display : null;
}
