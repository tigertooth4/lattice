/** Pure text edits behind the source editor's commands and status bar. */
export type TextEdit = { from: number; to: number; insert: string };
export type SelectionEdit = TextEdit & { cursorFrom: number; cursorTo: number };

const WORD = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

export function countWords(text: string): number {
  // Counts matches without collecting them: a long document has hundreds of
  // thousands of words, and `match` built a string for each (half the time in
  // JavaScriptCore).
  let count = 0;
  WORD.lastIndex = 0;
  while (WORD.test(text)) count += 1;
  return count;
}

export type TextStats = { words: number; chars: number; lines: number };

export function textStats(text: string): TextStats {
  if (!text) return { words: 0, chars: 0, lines: 0 };
  return { words: countWords(text), chars: text.length, lines: text.split("\n").length };
}

export function sortSelectedLines(text: string, from: number, to: number): TextEdit | null {
  if (from === to) return null;
  const start = text.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const newline = text.indexOf("\n", to);
  const end = newline === -1 ? text.length : newline;
  const block = text.slice(start, end);
  const lines = block.split("\n");
  if (lines.length < 2) return null;
  const insert = lines.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })).join("\n");
  return insert === block ? null : { from: start, to: end, insert };
}

export type CaseMode = "upper" | "lower" | "title";

const CASES: Record<CaseMode, (text: string) => string> = {
  upper: (text) => text.toLocaleUpperCase(),
  lower: (text) => text.toLocaleLowerCase(),
  title: (text) => text.replace(WORD, (word) => word.charAt(0).toLocaleUpperCase() + word.slice(1).toLocaleLowerCase()),
};

export function transformCase(text: string, from: number, to: number, mode: CaseMode): TextEdit | null {
  if (from === to) return null;
  const selected = text.slice(from, to);
  const insert = CASES[mode](selected);
  return insert === selected ? null : { from, to, insert };
}

/**
 * Surround the selection and keep it selected. An empty selection gets
 * `placeholder` between the delimiters and the cursor after it.
 */
export function wrapRange(
  text: string,
  from: number,
  to: number,
  before: string,
  after: string,
  placeholder = "",
): SelectionEdit {
  const selected = text.slice(from, to);
  const inner = selected || placeholder;
  const start = from + before.length;
  return {
    from,
    to,
    insert: `${before}${inner}${after}`,
    cursorFrom: selected ? start : start + inner.length,
    cursorTo: start + inner.length,
  };
}

export function wrapEnvironment(text: string, from: number, to: number, name: string): SelectionEdit {
  const env = name.trim() || "equation";
  return wrapRange(text, from, to, `\\begin{${env}}\n`, `\n\\end{${env}}`, "  ");
}

export type CommentWrapStyle = "comment-env" | "iffalse";

export function wrapCommentRegion(text: string, from: number, to: number, style: CommentWrapStyle): SelectionEdit {
  return style === "comment-env"
    ? wrapEnvironment(text, from, to, "comment")
    : wrapRange(text, from, to, "\\iffalse\n", "\n\\fi", "  ");
}

/** The whole lines a selection touches, from the first line's start to the last line's end. */
function lineBlock(text: string, from: number, to: number): { start: number; end: number } {
  const start = text.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const lineEnd = text.indexOf("\n", to > from ? to - 1 : from);
  return { start, end: lineEnd === -1 ? text.length : lineEnd };
}

/** Whether every non-blank line the selection touches already starts with `%`. */
export function selectionIsCommented(text: string, from: number, to: number): boolean {
  if (from === to) return false;
  const { start, end } = lineBlock(text, from, to);
  const lines = text.slice(start, end).split("\n").filter((line) => line.trim());
  return lines.length > 0 && lines.every((line) => /^\s*%/.test(line));
}

/**
 * Comment out exactly the selection: each touched line gets `% ` after its
 * indent. Text before the selection on its first line stays above it; text
 * after the selection on its last line moves to a new line below, so only the
 * selected words end up commented. Whitespace-only remainders are absorbed
 * into the commented lines instead of becoming blank lines of their own.
 */
export function commentSelection(text: string, from: number, to: number): SelectionEdit | null {
  if (from === to) return null;
  const { start, end } = lineBlock(text, from, to);
  const lead = text.slice(start, from);
  const trail = text.slice(to, end);
  const splitLead = Boolean(lead.trim());
  const splitTrail = Boolean(trail.trim());
  const middle = text.slice(splitLead ? from : start, splitTrail ? to : end);
  const commented = middle.split("\n").map((line) => {
    if (!line.trim()) return line;
    const indent = line.match(/^\s*/)![0];
    return `${indent}% ${line.slice(indent.length)}`;
  }).join("\n");
  const before = splitLead ? `${lead}\n` : "";
  const after = splitTrail ? `\n${trail}` : "";
  const insert = before + commented + after;
  if (insert === text.slice(start, end)) return null;
  const cursorFrom = start + before.length;
  return { from: start, to: end, insert, cursorFrom, cursorTo: cursorFrom + commented.length };
}

/** Strip the leading `%` (and one space) from every touched line. */
export function uncommentSelection(text: string, from: number, to: number): SelectionEdit | null {
  if (from === to) return null;
  const { start, end } = lineBlock(text, from, to);
  const block = text.slice(start, end);
  const insert = block.split("\n").map((line) => line.replace(/^(\s*)%\s?/, "$1")).join("\n");
  return insert === block ? null : { from: start, to: end, insert, cursorFrom: start, cursorTo: start + insert.length };
}

export function toggleLineComments(text: string, from: number, to: number): SelectionEdit {
  const start = text.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const lineEnd = text.indexOf("\n", to > from ? to - 1 : from);
  const end = lineEnd === -1 ? text.length : lineEnd;
  const lines = text.slice(start, end).split("\n");
  const contentLines = lines.filter((line) => line.trim());
  const uncomment = contentLines.length > 0 && contentLines.every((line) => /^\s*%/.test(line));
  const insert = lines.map((line) => {
    if (!line.trim()) return line;
    if (uncomment) return line.replace(/^(\s*)%\s?/, "$1");
    const indent = line.match(/^\s*/)![0];
    return `${indent}% ${line.slice(indent.length)}`;
  }).join("\n");
  return { from: start, to: end, insert, cursorFrom: start, cursorTo: start + insert.length };
}
