import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLatestRef } from "../hooks/use-latest-ref";
import { useLingui } from "@lingui/react/macro";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ContextMenuItem as PierreContextMenuItem, ContextMenuOpenContext, FileTreeDropTarget } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import {
  Check, ClipboardPaste, Columns2, Copy, Eye, FileMinus, FilePlay, FilePlus, FolderInput, FolderOpen, FolderPlus, FolderSymlink, ImagePlus, Pencil, RotateCw, PenTool, Undo2 } from "lucide-react";
import { ContextMenu, ContextMenuTrigger } from "../components/ui/context-menu";
import { ExternalScrollbar } from "../components/ui/external-scrollbar";
import type { FileNode, GitFileStatus } from "../app-types";
import { dropTargetDirectory, fromPierrePath, toPierreDirectoryPath } from "./navigator-drag";
import { PROJECT_FILE_TREE_ICONS } from "./project-file-icons";
import { useProjectTreeClipboard } from "./project-tree-clipboard";
import { isConvertibleDrawing, makeEditableFigure } from "./figure-converters";
import { useFigureSourceRefresh } from "./figure-source-refresh";
import { figureEntryBeside, isDrawingFile, openDrawingOf, openFigureSource } from "./figure-source-open";
import { ProjectTreeBackgroundMenu, ProjectTreeItemMenu, type MenuAction } from "./project-tree-context-menu";
import { openToTheSide } from "../trellis/open-beside";
import { PIERRE_TREE_CSS } from "./project-tree-css";
import {
  initialExpandedTrees,
  isDirectoryNode,
  parentDirectory,
  selectionDirectory,
  toPierreGitStatus,
  treePath,
  useProjectTreeFiles,
} from "./project-tree-files";
import {
  climbsOutside, directoryDocPath, displayDirectoryDocPath, displayDocPath, displayPathForDocPath, docAbsolutePath,
} from "./project-tree-roots";
import { ProjectTreeHover } from "./project-tree-hover";
import { settleTreePath, useInlineCreation, useNewEntryRequest, type EntryKind } from "./project-tree-inline-create";
import { REFRESH_FILE_TREE, type NewEntryRequest } from "./project-new-entries";
import { requestProjectTreeRefresh } from "./project-files-changed";
import { useProjectTreeMotion } from "./project-tree-motion";
import {
  afterNextPaint, clearDropTarget, followTreeMotion, paintDropTarget, selectionIncluding, useProjectTreePointerDrag,
} from "./project-tree-pointer-drag";
import { notifyCopied } from "../telemetry/app-notify";
import { useTrellisController } from "../trellis/trellis-controller";
import { baseName } from "../lib/base-name";
import { deletesProtectedPath } from "./deletion-protection";
import { showInFileManager } from "../platform/file-manager-label";

// @pierre/trees virtualizes by a numeric item height, so this mirrors the
// design-system `--row-height-tree` (28px, the compact control height).
const PROJECT_TREE_ITEM_HEIGHT = 28;

export type ProjectFileTreeProps = {
  projectKey: string;
  /** The project's name, the main root row's label. */
  projectName: string;
  /** Absolute paths of the folders shown beside the project. */
  linkedRoots: readonly string[];
  /** Document paths the writer removed from the pane; the files stay on disk. */
  removedFiles: readonly string[];
  searchOpen: boolean;
  /** The latest creation (or import) the panel's + or ⋯ menu asked for. */
  newEntryRequest: NewEntryRequest | null;
  /** Project paths an import just added: the tree reveals and selects them. */
  revealRequest: { paths: string[]; serial: number } | null;
  onSearchOpenChange: (open: boolean) => void;
  files: FileNode[];
  /** The project's root documents, which a changed figure's needs go into. */
  rootDocuments?: readonly string[];
  gitStatus: GitFileStatus[];
  activeFile: string;
  activeAssetPath: string;
  protectedPaths: string[];
  /**
   * The .tex file the writer chose as the main document, which a .tex file's
   * menu can change; `null` while builds follow the open file instead.
   */
  mainDocument: string | null;
  onSetMainDocument: (path: string) => void;
  onFile: (path: string) => void;
  onLikelyFile?: (path: string) => void;
  onAsset: (path: string) => void;
  onBeginFigureDrag: (path: string, label: string, event: React.PointerEvent) => void;
  onBeginFileDrag: (path: string, label: string, event: React.PointerEvent) => void;
  onCreateEntry: (path: string, kind: EntryKind) => Promise<string>;
  onDeleteEntries: (paths: string[]) => void;
  /** Hide these document paths from the pane (the files stay on disk). */
  onRemoveEntries: (paths: string[]) => void;
  /** Bring every removed file back into the pane. */
  onRestoreRemoved: () => void;
  /** Stop showing a linked folder beside the project. */
  onDetachRoot: (folder: string) => void;
  /** Pick a folder outside the project and show it beside it. */
  onAttachFolder: () => void;
  onRenameEntry: (path: string, name: string) => Promise<string>;
  onMoveEntries: (paths: string[], targetDirectory: string) => Promise<string[]>;
  onCopyEntries: (paths: string[], targetDirectory: string) => Promise<string[]>;
  onReveal: (path: string) => void;
  onImportAssets: (targetDirectory?: string) => void;
  /** Import files and folders from the Mac; "" is the project root. */
  onImportFiles: (targetDirectory: string) => void;
  onPasteImage: (targetDirectory: string) => void;
  onError: (message: string) => void;
  /** "" targets the project root; only null means "no asset drag". */
  assetDropTarget: string | null;
  assetImporting: boolean;
};

/** The patched Pierre draws the pinned folders over the scroller from its parent. */
const treeScrollFrame = (viewport: HTMLElement) => viewport.parentElement;

function findPierreItemPath(event: { nativeEvent: Event }): string | null {
  for (const target of event.nativeEvent.composedPath()) {
    if (target instanceof HTMLElement && target.dataset.itemPath) return target.dataset.itemPath;
  }
  return null;
}

const composedPathHas = (event: { nativeEvent: Event }, match: (target: EventTarget) => boolean) => (
  event.nativeEvent.composedPath().some(match)
);

/** The row under a press, unless the press is on an input or a row's options button. */
function rowPathFromPointer(event: { nativeEvent: Event }): string | null {
  const interactiveControl = composedPathHas(event, (target) => target instanceof HTMLInputElement
    || (target instanceof HTMLElement && target.dataset.type === "context-menu-trigger"));
  return interactiveControl ? null : findPierreItemPath(event);
}

export function ProjectFileTree(props: ProjectFileTreeProps) {
  const { t, i18n } = useLingui();
  const { showHidden, toggleHidden, tree } = useProjectTreeFiles({
    projectKey: props.projectKey,
    projectName: props.projectName,
    files: props.files,
    linkedRoots: props.linkedRoots,
    removedFiles: props.removedFiles,
    onError: props.onError,
  });
  // Row <label>/, files <label>/<path>: the project's row, then each linked folder's.
  const mainRoot = tree.roots[0];
  const mainPrefix = mainRoot?.prefix ?? "";
  const gitStatus = useMemo(() => toPierreGitStatus(props.gitStatus, mainPrefix), [props.gitStatus, mainPrefix]);
  useFigureSourceRefresh(props.projectKey, props.rootDocuments);
  const expansionStorageKey = `lattice:expanded-directories-v2:${props.projectKey}`;
  const propsRef = useLatestRef(props);
  const treeRef = useLatestRef(tree);
  const trellisRef = useLatestRef(useTrellisController());
  const syncingSelectionRef = useRef(false);
  const lastLikelyFileRef = useRef<string | null>(null);
  const displayLabelOf = useCallback(
    (docPath: string) => `${mainPrefix}/${docPath}`,
    [mainPrefix],
  );
  const canDrag = (paths: readonly string[]) => paths.length > 0 && paths.every((path) => {
    const docPath = treeRef.current.nodes.get(path)?.path;
    return docPath !== undefined && docPath !== "" && !climbsOutside(docPath);
  });
  const resetTree = () => model.resetPaths(treeRef.current.paths);
  const commitMove = (draggedPaths: readonly string[], target: FileTreeDropTarget) => {
    const targetDisplay = dropTargetDirectory(target);
    void afterNextPaint()
      .then(() => {
        const nodes = treeRef.current.nodes;
        const sources = draggedPaths.map((draggedPath) => nodes.get(draggedPath)?.path);
        const targetDirectory = directoryDocPath(targetDisplay, nodes);
        // Only project files move, and only within the project folder: a
        // linked folder's files stay where they are.
        if (sources.some((source) => source === undefined || source === "" || climbsOutside(source))
          || targetDirectory === null || climbsOutside(targetDirectory)) {
          resetTree();
          return;
        }
        return propsRef.current.onMoveEntries(sources as string[], targetDirectory);
      })
      .catch(resetTree);
  };

  const initialExpandedPaths = useMemo(
    () => initialExpandedTrees(expansionStorageKey, tree.roots),
    [expansionStorageKey, tree.roots],
  );
  const initialActivePath = displayPathForDocPath(
    props.activeAssetPath || props.activeFile, tree.roots, tree.nodes,
  ) ?? "";
  const { model } = useFileTree({
    paths: tree.paths,
    initialExpansion: "closed",
    initialExpandedPaths,
    initialSelectedPaths: initialActivePath ? [initialActivePath] : [],
    composition: { contextMenu: { triggerMode: "right-click" } },
    density: "default",
    itemHeight: PROJECT_TREE_ITEM_HEIGHT,
    fileTreeSearchMode: "hide-non-matches",
    flattenEmptyDirectories: true,
    gitStatus,
    icons: PROJECT_FILE_TREE_ICONS,
    search: true,
    searchBlurBehavior: "retain",
    stickyFolders: true,
    unsafeCSS: PIERRE_TREE_CSS,
    onSelectionChange: (selectedPaths) => {
      if (syncingSelectionRef.current) return;
      const node = treeRef.current.nodes.get(selectedPaths.at(-1) ?? "");
      if (!node || isDirectoryNode(node)) return;
      // A press or an arrow key here is a quick look: the file opens as its
      // panel's preview tab, which the next one replaces (trellis-tab-policy.ts).
      trellisRef.current?.tabs.preview(node.path);
      if (node.kind === "figure" || node.contentKind === "binary" || node.contentKind === "symlink") propsRef.current.onAsset(node.path);
      else propsRef.current.onFile(node.path);
    },
    renaming: {
      canRename: ({ path }) => {
        if (creation.isPending(fromPierrePath(path))) return true;
        const docPath = treeRef.current.nodes.get(path)?.path;
        return docPath !== undefined && docPath !== "" && !climbsOutside(docPath);
      },
      onError: (message) => propsRef.current.onError(message),
      onRename: (event) => {
        const source = fromPierrePath(event.sourcePath);
        const destination = fromPierrePath(event.destinationPath);
        const name = baseName(destination);
        if (!name) return;
        if (creation.persist(source, destination, event.isFolder)) return;
        const docPath = treeRef.current.nodes.get(event.sourcePath)?.path;
        if (docPath === undefined || docPath === "" || climbsOutside(docPath)) return;
        settleTreePath(
          model,
          event.destinationPath,
          propsRef.current.onRenameEntry(docPath, name).then((renamed) => treePath(displayLabelOf(renamed), event.isFolder)),
          resetTree,
        );
      },
    },
    dragAndDrop: {
      canDrag,
      onDropComplete: ({ draggedPaths, target }) => commitMove(draggedPaths, target),
      onDropError: (message) => propsRef.current.onError(message),
    },
  });
  const creation = useInlineCreation(model, {
    onCreateEntry: (displayPath, kind) => {
      // The draft row is not in the node table yet: strip the project's label
      // by text. A linked folder's row offers no creation.
      const doc = displayPath.startsWith(`${mainPrefix}/`)
        ? displayPath.slice(mainPrefix.length + 1)
        : displayPath === mainPrefix ? "" : null;
      // eslint-disable-next-line lingui/no-unlocalized-strings -- never shown: the rejection just resets the tree
      if (doc === null || !doc) return Promise.reject(new Error("Choose a folder inside the project."));
      if (kind === "presentation") {
        return propsRef.current.onCreateEntry(doc.replace(/^slides\//, ""), kind).then(() => displayPath);
      }
      return propsRef.current.onCreateEntry(doc, kind).then(displayLabelOf);
    },
    resetTree,
  });
  const pointerDrag = useProjectTreePointerDrag(model, {
    canDrag,
    onError: (message) => propsRef.current.onError(message),
    onDropped: commitMove,
    resetTree,
  });
  const getTreeScrollViewport = useCallback(
    () => model.getFileTreeContainer()?.shadowRoot
      ?.querySelector<HTMLElement>('[data-file-tree-virtualized-scroll="true"]') ?? null,
    [model],
  );
  useProjectTreeMotion(getTreeScrollViewport);

  const clipboard = useProjectTreeClipboard(model, () => ({
    ...propsRef.current, nodes: treeRef.current.nodes, linkedRoots: propsRef.current.linkedRoots,
  }));

  const treeSignature = tree.paths.join("\u0000");
  const lastTreeIdentityRef = useRef(`${props.projectKey}\u0000${treeSignature}`);
  useEffect(() => {
    const identity = `${props.projectKey}\u0000${treeSignature}`;
    if (lastTreeIdentityRef.current === identity) return;
    lastTreeIdentityRef.current = identity;
    model.resetPaths(tree.paths, { initialExpandedPaths: initialExpandedTrees(expansionStorageKey, tree.roots) });
  }, [expansionStorageKey, model, props.projectKey, tree.paths, tree.roots, treeSignature]);

  // A folder linked while the window is open shows its files at once: a root
  // row the tree did not show a moment ago opens itself. Roots remembered
  // from a previous session keep whatever expansion the writer left them.
  const seenRootsRef = useRef<{ key: string; prefixes: Set<string> } | null>(null);
  useEffect(() => {
    const prefixes = tree.roots.map((root) => root.prefix);
    const seen = seenRootsRef.current;
    seenRootsRef.current = { key: props.projectKey, prefixes: new Set(prefixes) };
    if (!seen || seen.key !== props.projectKey) return;
    for (const prefix of prefixes) {
      if (seen.prefixes.has(prefix)) continue;
      const item = model.getItem(toPierreDirectoryPath(prefix));
      if (item && "expand" in item && !item.isExpanded()) item.expand();
    }
  }, [model, props.projectKey, tree.roots, treeSignature]);

  const activePath = props.activeAssetPath || props.activeFile;
  const activeDisplay = displayPathForDocPath(activePath, tree.roots, tree.nodes) ?? "";
  // The open file is focused and brought into view once, when it opens or
  // first appears in the tree. The sync below reruns on every tree change to
  // restore the selection a reset may drop; scrolling there too yanked the
  // list back to the open file each time a file arrived from disk.
  const scrolledToPathRef = useRef("");
  useEffect(() => {
    syncingSelectionRef.current = true;
    try {
      const selectedPaths = model.getSelectedPaths();
      // Opening the newest member of a Command/Shift selection re-renders App
      // with that file as active. Keep the rest selected so the next drag or
      // delete remains a batch; external navigation to an unselected file
      // still replaces the tree selection.
      if (!activeDisplay || !selectedPaths.includes(activeDisplay)) {
        for (const selected of selectedPaths) {
          if (selected !== activeDisplay) model.getItem(selected)?.deselect();
        }
        const item = activeDisplay ? model.getItem(activeDisplay) : null;
        if (item && !item.isSelected()) item.select();
      }
      // resetPaths keeps the focused row itself; focusing it again scrolls it
      // into view as surely as scrollToPath does.
      if (activeDisplay !== scrolledToPathRef.current && (!activeDisplay || model.getItem(activeDisplay))) {
        scrolledToPathRef.current = activeDisplay;
        if (activeDisplay) {
          model.focusPath(activeDisplay);
          model.scrollToPath(activeDisplay, { focus: false, offset: "nearest" });
        }
      }
    } finally {
      syncingSelectionRef.current = false;
    }
  }, [activeDisplay, model, treeSignature]);

  // An import selects what it added, opening the folders down to it and
  // bringing the first into view. The paths can reach the tree a render after
  // the request, so the request waits, through tree changes, until every one
  // is listed; selecting here, like the sync above, opens no file.
  const revealedSerialRef = useRef(0);
  useEffect(() => {
    const request = props.revealRequest;
    if (!request || request.serial === revealedSerialRef.current) return;
    const { nodes } = treeRef.current;
    const ids = request.paths.map((path) => displayPathForDocPath(path, treeRef.current.roots, nodes));
    if (!ids.length || ids.some((id) => !id)) return;
    revealedSerialRef.current = request.serial;
    syncingSelectionRef.current = true;
    try {
      for (const id of ids as string[]) {
        const segments = fromPierrePath(id).split("/").slice(0, -1);
        segments.forEach((_segment, index) => {
          const folder = model.getItem(toPierreDirectoryPath(segments.slice(0, index + 1).join("/")));
          if (folder && "expand" in folder && !folder.isExpanded()) folder.expand();
        });
      }
      for (const selected of model.getSelectedPaths()) model.getItem(selected)?.deselect();
      for (const id of ids as string[]) model.getItem(id)?.select();
      model.focusPath(ids[0] as string);
      model.scrollToPath(ids[0] as string, { focus: false, offset: "nearest" });
    } finally {
      syncingSelectionRef.current = false;
    }
  }, [model, props.revealRequest, treeRef, treeSignature]);

  useEffect(() => {
    if (props.searchOpen) model.openSearch();
    else model.closeSearch();
  }, [model, props.searchOpen]);

  useEffect(() => {
    model.setGitStatus(gitStatus);
  }, [gitStatus, model]);

  // Persist expansion (without Pierre's trailing slash) and report search
  // visibility changes the user makes inside the tree.
  useEffect(() => {
    let expandedSignature = "";
    let searchOpen = model.isSearchOpen();
    return model.subscribe(() => {
      const expanded = treeRef.current.directoryPaths
        .filter((path) => {
          const item = model.getItem(path);
          return !!item && "isExpanded" in item && item.isExpanded();
        })
        .map(fromPierrePath);
      const nextExpandedSignature = expanded.join("\u0000");
      if (nextExpandedSignature !== expandedSignature) {
        expandedSignature = nextExpandedSignature;
        try {
          localStorage.setItem(expansionStorageKey, JSON.stringify(expanded));
        } catch {
          // Expansion still works in memory when persistence is unavailable.
        }
      }
      const nextSearchOpen = model.isSearchOpen();
      if (nextSearchOpen !== searchOpen) {
        searchOpen = nextSearchOpen;
        propsRef.current.onSearchOpenChange(nextSearchOpen);
      }
    });
  }, [expansionStorageKey, model, propsRef, treeRef]);

  // Files dragged in from Finder light their target as a row drag does.
  // AppKit keeps reporting a resting pointer, so useProjectTree re-aims after
  // a scroll; here the marks only follow the rows Pierre re-renders.
  useEffect(() => {
    const directory = props.assetDropTarget;
    const root = model.getFileTreeContainer()?.shadowRoot;
    if (directory === null || !root) return;
    const paint = () => paintDropTarget(root, directory);
    paint();
    const stopFollowing = followTreeMotion(root, paint);
    const unsubscribe = model.subscribe(paint);
    return () => {
      stopFollowing();
      unsubscribe();
      clearDropTarget(root);
    };
  }, [model, props.assetDropTarget]);

  // A writing file or folder lands beside the selection, as a context-menu one
  // lands beside the row it was opened on. Spreadsheets and boards start at
  // the project root, and decks always live under slides/.
  useNewEntryRequest(props.newEntryRequest, (type) => {
    const selected = model.getSelectedPaths().at(-1) ?? "";
    const selection = selectionDirectory(selected, treeRef.current.nodes);
    const selectedDocDirectory = directoryDocPath(selection, treeRef.current.nodes);
    // Without a selected folder inside the project (nothing selected, or a
    // linked folder's row), new entries land at the project root. A linked
    // folder is not the project's to write into.
    const directory = selection && selectedDocDirectory !== null && !climbsOutside(selectedDocDirectory)
      ? selection
      : mainPrefix;
    if (type === "latex") creation.begin(directory, "file", "tex", true);
    else if (type === "markdown") creation.begin(directory, "file", "md", true);
    else if (type === "folder") creation.begin(directory, "folder");
    else if (type === "import") props.onImportFiles(directoryDocPath(directory, treeRef.current.nodes) ?? "");
    else if (type === "spreadsheet") creation.begin(mainPrefix, "file", "lattice-sheet");
    else if (type === "board") creation.begin(mainPrefix, "file", "excalidraw");
    // eslint-disable-next-line lingui/no-unlocalized-strings -- the deck folder's name, not interface copy
    else creation.begin(mainPrefix + "/slides", "presentation");
  });

  const creationActions = (directory: string): MenuAction[] => [
    { icon: FilePlus, label: t`New file`, run: () => creation.begin(directory, "file") },
    { icon: FolderPlus, label: t`New folder`, run: () => creation.begin(directory, "folder") },
    { icon: FolderInput, label: t`Import files…`, disabled: props.assetImporting, run: () => props.onImportFiles(displayDirectoryDocPath(directory, tree.roots) ?? "") },
  ];
  const hiddenFilesAction: MenuAction = {
    icon: showHidden ? Check : Eye,
    label: t`Show hidden files`,
    checked: showHidden,
    run: toggleHidden,
  };
  // For a change the watcher could not see; the panel's ⋯ menu has it too.
  const refreshAction: MenuAction = { icon: RotateCw, label: i18n._(REFRESH_FILE_TREE), run: requestProjectTreeRefresh };

  // Hide rows from the pane; the files stay on disk and in builds.
  const removeAction = (docPaths: string[]): MenuAction => ({
    icon: FileMinus,
    label: t`Remove from project`,
    group: true,
    run: () => props.onRemoveEntries(docPaths),
  });

  const renderContextMenu = (item: PierreContextMenuItem, context: ContextMenuOpenContext) => {
    const display = fromPierrePath(item.path);
    const node = tree.nodes.get(item.path) ?? tree.nodes.get(toPierreDirectoryPath(display));
    const docPath = node?.path ?? display;
    const directory = node ? isDirectoryNode(node) : item.kind === "directory";
    const rootRow = tree.roots.find((candidate) => candidate.prefix === display);
    const linked = climbsOutside(docPath);
    const selectedDocPaths = selectionIncluding(model, item.path)
      .map((selected) => tree.nodes.get(selected)?.path)
      .filter((selected): selected is string => selected !== undefined);
    const deletable = selectedDocPaths.length > 0
      && selectedDocPaths.every((selected) => selected !== "" && !climbsOutside(selected));
    const protectedEntry = deletable && deletesProtectedPath(selectedDocPaths, props.protectedPaths);
    const figureEntry = directory || linked ? null : figureEntryBeside(item.path, tree.paths);
    const copyPathAction: MenuAction = {
      icon: Copy,
      label: t`Copy path`,
      run: () => void writeText(docAbsolutePath(props.projectKey, props.linkedRoots, docPath))
        .then(() => notifyCopied(t`Path copied`)),
    };
    const revealAction: MenuAction = { icon: FolderOpen, label: t(showInFileManager()), run: () => props.onReveal(docPath === "" ? "" : docPath) };
    // A linked folder's own row only lets go of the folder, or finds it again.
    if (rootRow?.linked) {
      const actions: MenuAction[] = [
        { icon: FolderSymlink, label: t`Remove folder from project`, run: () => props.onDetachRoot(rootRow.folder) },
        ...(rootRow.missing ? [] : [copyPathAction, revealAction]),
        { ...hiddenFilesAction, group: true },
        refreshAction,
      ];
      return <ProjectTreeItemMenu context={context} actions={actions} destructive={null} />;
    }
    // The project's own row: make and import things at its root.
    if (rootRow) {
      const actions: MenuAction[] = [
        ...creationActions(rootRow.prefix),
        { icon: ImagePlus, label: t`Import images here`, disabled: props.assetImporting, run: () => props.onImportAssets("") },
        { icon: ClipboardPaste, label: t`Paste clipboard image as figure`, run: () => props.onPasteImage("") },
        { icon: FolderSymlink, label: t`Add folder to project…`, group: true, run: props.onAttachFolder },
        revealAction,
        { ...hiddenFilesAction, group: true },
        refreshAction,
      ];
      return <ProjectTreeItemMenu context={context} actions={actions} destructive={null} />;
    }
    // A linked folder's file: open, copy, reveal; its structure is not ours to change.
    if (linked) {
      const actions: MenuAction[] = [
        ...(!directory && /\.pdf$/i.test(docPath) ? [{
          icon: Columns2,
          label: t`Open to the side`,
          run: () => {
            if (trellisRef.current) openToTheSide(trellisRef.current, docPath);
            props.onAsset(docPath);
          },
        }] : []),
        copyPathAction,
        revealAction,
        removeAction([docPath]),
        { ...hiddenFilesAction, group: true },
        refreshAction,
      ];
      return <ProjectTreeItemMenu context={context} actions={actions} destructive={null} />;
    }
    // Grouped as make, change, locate, view; a folder's imports make things too.
    // A PDF opens beside the document in front, to read the two side by side.
    const beside: MenuAction[] = !directory && /\.pdf$/i.test(docPath) ? [{
      icon: Columns2,
      label: t`Open to the side`,
      run: () => {
        if (trellisRef.current) openToTheSide(trellisRef.current, docPath);
        props.onAsset(docPath);
      },
    }] : [];
    const actions: MenuAction[] = [
      ...beside,
      ...creationActions(directory ? display : parentDirectory(display)).map((action, index) => (index || !beside.length ? action : { ...action, group: true })),
      ...(directory ? [
        { icon: ImagePlus, label: t`Import images here`, disabled: props.assetImporting, run: () => props.onImportAssets(docPath) },
        { icon: ClipboardPaste, label: t`Paste clipboard image as figure`, run: () => props.onPasteImage(docPath) },
      ] : []),
      // Which file Build compiles is the writer's to choose, as in Overleaf's
      // Main document setting; the check says which one was chosen.
      ...(!directory && /\.tex$/i.test(docPath) ? [{
        icon: docPath === props.mainDocument ? Check : FilePlay, label: t`Set as main document`, group: true,
        checked: docPath === props.mainDocument,
        run: () => { if (docPath !== props.mainDocument) props.onSetMainDocument(docPath); },
      }] : []),
      ...(figureEntry ? [{ icon: PenTool, label: t`Edit figure source`, group: true, run: () => void openDrawingOf(displayDocPath(figureEntry, tree.nodes) ?? figureEntry) }] : []),
      ...(!directory && isConvertibleDrawing(docPath) ? [{ icon: PenTool, label: t`Use as editable figure`, group: true, run: () => void makeEditableFigure(docPath, props.projectKey) }] : []),
      { icon: Pencil, label: t`Rename`, group: true, run: () => model.startRenaming(item.path) },
      copyPathAction,
      // The path as the project names it, as a \input or \includegraphics takes it.
      { icon: Copy, label: t`Copy relative path`, run: () => void writeText(docPath).then(() => notifyCopied(t`Path copied`)) },
      revealAction,
      ...(docPath === "" ? [] : [removeAction(selectedDocPaths.filter((selected) => selected !== ""))]),
      { ...hiddenFilesAction, group: true },
      refreshAction,
    ];
    const destructive = protectedEntry ? null : {
      label: creation.isPending(display) && deletable && selectedDocPaths.length === 1 ? t`Cancel creation` : t`Delete`,
      run: () => {
        const persistedPaths = selectedDocPaths.filter((selected) => !creation.clear(selected));
        if (persistedPaths.length) props.onDeleteEntries(persistedPaths);
      },
    };
    return <ProjectTreeItemMenu context={context} actions={actions} destructive={deletable ? destructive : null} />;
  };

  const reportLikelyFile = (event: React.SyntheticEvent) => {
    const path = findPierreItemPath(event);
    const node = path ? tree.nodes.get(path) : null;
    if (!node || isDirectoryNode(node) || climbsOutside(node.path) || !/\.mdx?$/i.test(node.path)) return;
    if (lastLikelyFileRef.current === node.path) return;
    lastLikelyFileRef.current = node.path;
    props.onLikelyFile?.(node.path);
  };
  // Enter renames the single selected row; Command-C/V copy and paste files.
  const shortcut = (event: React.KeyboardEvent): (() => void) | undefined => {
    if (event.altKey || event.shiftKey) return undefined;
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLocaleLowerCase();
      if (key === "c") return clipboard.copy;
      if (key === "v") return () => void clipboard.paste().catch((reason) => propsRef.current.onError(String(reason)));
      return undefined;
    }
    const selected = event.key === "Enter" ? model.getSelectedPaths() : [];
    return selected.length === 1 ? () => model.startRenaming(selected[0]) : undefined;
  };
  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    const editingText = composedPathHas(event, (target) => (
      target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable)
    ));
    const action = editingText ? undefined : shortcut(event);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  };

  const backgroundActions: MenuAction[] = [
    ...creationActions(mainPrefix),
    { icon: FolderSymlink, label: t`Add folder to project…`, disabled: props.assetImporting, run: props.onAttachFolder },
    ...(props.removedFiles.length
      ? [{ icon: Undo2, label: t`Restore removed files`, group: true, run: props.onRestoreRemoved } satisfies MenuAction]
      : []),
    hiddenFilesAction,
    refreshAction,
  ];

  return (
    <aside className="navigator">
      <div className="navigator-section project-section">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div className="project-file-tree-surface" aria-label={t`Project files`} onKeyDownCapture={onKeyDownCapture}>
              <FileTree
                className="lattice-file-tree"
                model={model}
                renderContextMenu={renderContextMenu}
                onPointerOverCapture={reportLikelyFile}
                onFocusCapture={reportLikelyFile}
                onContextMenu={(event) => {
                  if (findPierreItemPath(event) || composedPathHas(event, (target) => target instanceof HTMLInputElement)) {
                    event.stopPropagation();
                  }
                }}
                onMouseDown={(event) => {
                  // A row button cut off by the viewport edge scrolls itself into
                  // view when the mousedown focuses it. That scroll makes the
                  // virtualized list recycle its row elements, so mouseup lands on
                  // a different button, the browser sends the click to their
                  // common ancestor, and the file never opens. Pierre's click
                  // handler moves focus itself (it already cancels this default
                  // while the search field is open), so the native focus can go.
                  if (event.button === 0 && rowPathFromPointer(event)) event.preventDefault();
                }}
                onPointerDown={(event) => {
                  const path = rowPathFromPointer(event);
                  if (!path) return;
                  pointerDrag.begin(path, event);
                  const node = tree.nodes.get(path);
                  if (!node || climbsOutside(node.path)) return;
                  if (node.kind === "figure" || node.contentKind === "binary") {
                    props.onBeginFigureDrag(node.path, node.name, event);
                  } else if (!isDirectoryNode(node)) {
                    props.onBeginFileDrag(node.path, node.name, event);
                  }
                }}
                onDragStartCapture={pointerDrag.onDragStartCapture}
                // A double-click keeps the file's tab, opened as a preview by the first press.
                onDoubleClick={(event) => {
                  const node = tree.nodes.get(rowPathFromPointer(event) ?? "");
                  if (!node || isDirectoryNode(node)) return;
                  if (isDrawingFile(node.path) && !climbsOutside(node.path)) void openFigureSource(node.path);
                  else trellisRef.current?.tabs.keep(node.path);
                }}
                onClickCapture={pointerDrag.onClickCapture}
                // A click on the empty space below the rows clears the
                // selection, as in Finder, so + makes the next file at the
                // project root. The open document stays as it is.
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  if (findPierreItemPath(event) || composedPathHas(event, (target) => (
                    target instanceof HTMLInputElement || target instanceof HTMLButtonElement
                  ))) return;
                  for (const selected of model.getSelectedPaths()) model.getItem(selected)?.deselect();
                }}
              />
              <ExternalScrollbar getViewport={getTreeScrollViewport} getHoverArea={treeScrollFrame} />
              <ProjectTreeHover getViewport={getTreeScrollViewport} />
            </div>
          </ContextMenuTrigger>
          <ProjectTreeBackgroundMenu actions={backgroundActions} />
        </ContextMenu>
      </div>
    </aside>
  );
}
