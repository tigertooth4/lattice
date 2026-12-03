import { sharedSetting, useSharedSetting } from "./shared-setting";

/**
 * How latexindent shapes .tex source, beside the on/off switch in
 * use-format-on-save.ts: the column text wraps at (0 wraps nothing) and the
 * spaces each nesting level is indented.
 */
export const FORMAT_LINE_WIDTH_KEY = "lattice.format-line-width.v1";
export const FORMAT_INDENT_WIDTH_KEY = "lattice.format-indent-width.v1";

export const DEFAULT_FORMAT_LINE_WIDTH = 80;
export const DEFAULT_FORMAT_INDENT_WIDTH = 2;
export const FORMAT_LINE_WIDTH_RANGE = [0, 500] as const;
export const FORMAT_INDENT_WIDTH_RANGE = [0, 16] as const;

const clamp = (value: number, [minimum, maximum]: readonly [number, number]) => (
  Math.min(maximum, Math.max(minimum, Math.round(value)))
);

const readInteger = (key: string, fallback: number, range: readonly [number, number]) => {
  const stored = localStorage.getItem(key);
  const value = stored === null ? Number.NaN : Number.parseInt(stored, 10);
  return Number.isFinite(value) ? clamp(value, range) : fallback;
};

const formatLineWidthSetting = sharedSetting(
  FORMAT_LINE_WIDTH_KEY,
  () => readInteger(FORMAT_LINE_WIDTH_KEY, DEFAULT_FORMAT_LINE_WIDTH, FORMAT_LINE_WIDTH_RANGE),
  { serialize: String },
);

const formatIndentWidthSetting = sharedSetting(
  FORMAT_INDENT_WIDTH_KEY,
  () => readInteger(FORMAT_INDENT_WIDTH_KEY, DEFAULT_FORMAT_INDENT_WIDTH, FORMAT_INDENT_WIDTH_RANGE),
  { serialize: String },
);

export const useFormatLineWidth = () => useSharedSetting(formatLineWidthSetting);
export const useFormatIndentWidth = () => useSharedSetting(formatIndentWidthSetting);

/** The options as they stand, for the commands that format without rendering. */
export const readFormatOptions = () => ({
  lineWidth: formatLineWidthSetting.get(),
  indentWidth: formatIndentWidthSetting.get(),
});
