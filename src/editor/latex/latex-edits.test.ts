import { describe, expect, it } from "vitest";
import {
  commentSelection,
  countWords,
  selectionIsCommented,
  sortSelectedLines,
  textStats,
  toggleLineComments,
  transformCase,
  uncommentSelection,
  wrapCommentRegion,
  wrapEnvironment,
  wrapRange,
} from "./latex-edits";

describe("LaTeX text edits", () => {
  it("counts words for the editor status bar", () => {
    expect(countWords("Hello, world — and pre-trained models.")).toBe(5);
    expect(countWords("")).toBe(0);
    expect(textStats("one two\nthree").words).toBe(3);
  });

  it("wraps a selection or empty cursor for bold and math", () => {
    expect(wrapRange("hello world", 0, 5, "\\textbf{", "}"))
      .toEqual({ from: 0, to: 5, insert: "\\textbf{hello}", cursorFrom: 8, cursorTo: 13 });
    expect(wrapRange("x", 0, 0, "$", "$")).toEqual({ from: 0, to: 0, insert: "$$", cursorFrom: 1, cursorTo: 1 });
  });

  it("wraps selections in environments, comment environments, or iffalse blocks", () => {
    expect(wrapEnvironment("x", 0, 1, "equation").insert).toBe("\\begin{equation}\nx\n\\end{equation}");
    expect(wrapEnvironment("", 0, 0, " ")).toMatchObject({ insert: "\\begin{equation}\n  \n\\end{equation}", cursorFrom: 19, cursorTo: 19 });
    expect(wrapCommentRegion("draft", 0, 5, "comment-env").insert).toBe("\\begin{comment}\ndraft\n\\end{comment}");
    expect(wrapCommentRegion("draft", 0, 5, "iffalse").insert).toBe("\\iffalse\ndraft\n\\fi");
  });

  it("toggles % line comments", () => {
    const source = "alpha\nbeta\ngamma\n";
    const commented = toggleLineComments(source, 6, 10);
    expect(commented.insert).toBe("% beta");
    const next = `${source.slice(0, commented.from)}${commented.insert}${source.slice(commented.to)}`;
    expect(toggleLineComments(next, commented.from, commented.from + commented.insert.length).insert).toBe("beta");
  });

  it("sorts selected lines and transforms case", () => {
    const source = "zeta\nalpha\nbeta\n";
    expect(sortSelectedLines(source, 0, source.length - 1)).toEqual({ from: 0, to: 15, insert: "alpha\nbeta\nzeta" });
    expect(transformCase("hello WORLD", 0, 11, "title")?.insert).toBe("Hello World");
    expect(transformCase("Hello", 0, 5, "upper")?.insert).toBe("HELLO");
  });
});

describe("comment out / uncomment a selection", () => {
  const apply = (text: string, edit: { from: number; to: number; insert: string } | null) =>
    edit ? text.slice(0, edit.from) + edit.insert + text.slice(edit.to) : text;

  it("comments whole lines after their indent, leaving blank lines alone", () => {
    const text = "  alpha\n\n  beta\n";
    const edit = commentSelection(text, 0, 15)!;
    expect(edit.insert).toBe("  % alpha\n\n  % beta");
    expect(apply(text, edit)).toBe("  % alpha\n\n  % beta\n");
    expect(edit.cursorFrom).toBe(0);
    expect(edit.cursorTo).toBe("  % alpha\n\n  % beta".length);
  });

  it("moves the trailing part of a partial line to a new line below", () => {
    const text = "hello world\n";
    const edit = commentSelection(text, 0, 5)!;
    expect(edit.insert).toBe("% hello\n world");
    expect(apply(text, edit)).toBe("% hello\n world\n");
  });

  it("keeps the leading part of a partial line above the comment", () => {
    const text = "hello world\n";
    const edit = commentSelection(text, 6, 11)!;
    expect(edit.insert).toBe("hello \n% world");
    expect(apply(text, edit)).toBe("hello \n% world\n");
  });

  it("splits both ends when the selection is mid-line", () => {
    const text = "one two three\n";
    const edit = commentSelection(text, 4, 7)!;
    expect(edit.insert).toBe("one \n% two\n three");
    expect(apply(text, edit)).toBe("one \n% two\n three\n");
  });

  it("absorbs whitespace-only remainders instead of making blank lines", () => {
    const text = "  alpha  \n";
    const edit = commentSelection(text, 2, 7)!;
    expect(edit.insert).toBe("  % alpha  ");
    expect(apply(text, edit)).toBe("  % alpha  \n");
  });

  it("reports whether the touched lines are already commented", () => {
    expect(selectionIsCommented("% alpha\n% beta\n", 0, 13)).toBe(true);
    expect(selectionIsCommented("  % alpha\n", 0, 9)).toBe(true);
    expect(selectionIsCommented("% alpha\nbeta\n", 0, 12)).toBe(false);
    expect(selectionIsCommented("alpha\n", 0, 5)).toBe(false);
    expect(selectionIsCommented("\n\n", 0, 2)).toBe(false);
    expect(selectionIsCommented("alpha", 2, 2)).toBe(false);
  });

  it("uncomments whole lines, stripping one % and an optional space", () => {
    const text = "  % alpha\n%beta\n";
    const edit = uncommentSelection(text, 0, 15)!;
    expect(edit.insert).toBe("  alpha\nbeta");
    expect(apply(text, edit)).toBe("  alpha\nbeta\n");
  });

  it("round-trips a whole-line comment back to the original", () => {
    const text = "alpha\nbeta\n";
    const commented = commentSelection(text, 0, 10)!;
    const next = apply(text, commented);
    const back = uncommentSelection(next, commented.cursorFrom, commented.cursorTo)!;
    expect(apply(next, back)).toBe(text);
  });

  it("returns null for an empty selection or a no-op", () => {
    expect(commentSelection("alpha", 2, 2)).toBeNull();
    expect(uncommentSelection("alpha", 2, 2)).toBeNull();
    expect(uncommentSelection("alpha\n", 0, 5)).toBeNull();
    expect(commentSelection("\n\n", 0, 2)).toBeNull();
  });
});
