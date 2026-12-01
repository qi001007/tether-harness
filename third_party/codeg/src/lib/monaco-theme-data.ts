import type { editor as MonacoEditorNs } from "monaco-editor"
import type { ThemeColor } from "./theme-presets"

// Editor canvas background per theme color = that theme's `--card` token (see the
// [data-theme="…"] blocks in globals.css). The file editor is a card surface, so it
// stays pure white for the neutral/gray presets in light mode and #171717
// (= oklch(0.205 0 0)) for neutral dark — exactly today's values — while the accent
// presets carry their hue. Keep in sync with the --card values in globals.css.
export const EDITOR_CANVAS_BG: Record<
  ThemeColor,
  { light: string; dark: string }
> = {
  neutral: { light: "#ffffff", dark: "#171717" },
  zinc: { light: "#ffffff", dark: "#18181b" },
  slate: { light: "#ffffff", dark: "#0f172b" },
  stone: { light: "#ffffff", dark: "#1c1917" },
  gray: { light: "#ffffff", dark: "#101828" },
  red: { light: "#fffcfc", dark: "#1d1514" },
  rose: { light: "#fffcfc", dark: "#1d1515" },
  orange: { light: "#fffcfb", dark: "#1d1512" },
  green: { light: "#fbfefc", dark: "#131914" },
  blue: { light: "#fcfdff", dark: "#14171e" },
  yellow: { light: "#fefdfa", dark: "#1a1710" },
  violet: { light: "#fdfdff", dark: "#17161d" },
}

// Current-line highlight per theme color = that theme's `--muted` token (see the
// [data-theme="…"] blocks in globals.css). Follows the accent hue instead of a
// fixed zinc gray, so the focused line reads as the app's muted surface — plain
// gray for the neutral/zinc/slate/stone/gray presets, faintly tinted for the
// accent presets. (Zinc reproduces today's #f4f4f5 / #27272a exactly.) Keep in
// sync with the --muted values in globals.css.
export const EDITOR_LINE_HIGHLIGHT: Record<
  ThemeColor,
  { light: string; dark: string }
> = {
  neutral: { light: "#f5f5f5", dark: "#262626" },
  zinc: { light: "#f4f4f5", dark: "#27272a" },
  slate: { light: "#f1f5f9", dark: "#1d293d" },
  stone: { light: "#f5f5f4", dark: "#292524" },
  gray: { light: "#f3f4f6", dark: "#1e2939" },
  red: { light: "#fdf1f0", dark: "#2f2423" },
  rose: { light: "#fdf1f1", dark: "#2f2425" },
  orange: { light: "#fcf2ed", dark: "#2e2521" },
  green: { light: "#eef7ef", dark: "#222a23" },
  blue: { light: "#eff4fd", dark: "#23282f" },
  yellow: { light: "#f8f4eb", dark: "#2b271f" },
  violet: { light: "#f4f3fc", dark: "#27262f" },
}

// Monaco's "unicode highlight" feature boxes characters it deems ambiguous with
// ASCII or non-basic-ASCII. Its default flags ordinary CJK full-width
// punctuation — `：` `；` `，` `！` `？` `（` `）` etc. — turning normal
// Chinese/Japanese prose into a wall of orange boxes (issue #329).
//
// We disable the two mechanisms that flag *visible* characters
// (`ambiguousCharacters`, `nonBasicASCII`) so CJK punctuation renders as plain
// text on every surface. `invisibleCharacters` is left at its default (on):
// surfacing zero-width / BOM characters is genuinely useful and never boxes
// legible text.
//
// Tradeoff, made deliberately: this also stops highlighting genuine homoglyph
// look-alikes (e.g. a Cyrillic `а` posing as `a` in an identifier). For a
// CJK-first editor the false-positive noise on every line of prose far outweighs
// that rare hint. Shared by the file editor, diff viewer, and merge editor so
// they behave consistently.
export const MONACO_UNICODE_HIGHLIGHT_OPTIONS: MonacoEditorNs.IUnicodeHighlightOptions =
  {
    ambiguousCharacters: false,
    nonBasicASCII: false,
  }

export function editorTypography(
  fontFamily: string,
  fontSize: number,
  zoomLevel: number,
  fontLigatures: boolean,
  wordWrap: boolean
): MonacoEditorNs.IEditorOptions {
  return {
    fontFamily,
    fontSize: (fontSize * zoomLevel) / 100,
    fontLigatures,
    wordWrap: wordWrap ? "on" : "off",
    mouseWheelZoom: true,
    unicodeHighlight: MONACO_UNICODE_HIGHLIGHT_OPTIONS,
  }
}

export const monacoTokenRules = {
  light: [
    { token: "diff.header", foreground: "52525B", fontStyle: "bold" },
    { token: "diff.meta", foreground: "71717A" },
    { token: "diff.range", foreground: "0369A1", fontStyle: "bold" },
    { token: "diff.file", foreground: "334155" },
    { token: "diff.inserted", foreground: "166534" },
    { token: "diff.deleted", foreground: "991B1B" },
    { token: "diff.context", foreground: "3F3F46" },
  ],
  dark: [
    { token: "diff.header", foreground: "D4D4D8", fontStyle: "bold" },
    { token: "diff.meta", foreground: "A1A1AA" },
    { token: "diff.range", foreground: "7DD3FC", fontStyle: "bold" },
    { token: "diff.file", foreground: "D4D4D8" },
    { token: "diff.inserted", foreground: "86EFAC" },
    { token: "diff.deleted", foreground: "FDA4AF" },
    { token: "diff.context", foreground: "E4E4E7" },
  ],
}

export const monacoThemeColors = {
  light: {
    focusBorder: "#a1a1aa",
    "editor.background": "#ffffff",
    "editor.foreground": "#09090b",
    "editorGutter.background": "#ffffff",
    "editorLineNumber.foreground": "#a1a1aa",
    "editorLineNumber.activeForeground": "#18181b",
    "editor.lineHighlightBackground": "#f4f4f5",
    "editor.selectionBackground": "#e4e4e7",
    "editor.inactiveSelectionBackground": "#f4f4f5",
    // Side-by-side diff seam. Monaco leaves `diffEditor.border` unset by default,
    // so the only thing marking the split is the 6px BLURRED `scrollbar.shadow`
    // its stylesheet paints on both inner edges — a soft smudge instead of a
    // divider (it reads especially washed out over a workspace background image,
    // where the canvas is transparent). Naming the colour turns Monaco's own
    // `border-left/right: 1px solid var(--vscode-diffEditor-border)` rule on; the
    // blurred shadows are dropped in globals.css so the seam is just this line.
    // Zinc-300/700: a touch stronger than the widget borders above, so the seam
    // stays legible between two busy code panes.
    "diffEditor.border": "#d4d4d8",
    "editorWidget.background": "#ffffff",
    "editorWidget.foreground": "#09090b",
    "editorWidget.border": "#e4e4e7",
    "editorHoverWidget.background": "#ffffff",
    "editorHoverWidget.foreground": "#09090b",
    "editorHoverWidget.border": "#e4e4e7",
    "editorHoverWidget.statusBarBackground": "#f4f4f5",
    "editorSuggestWidget.background": "#ffffff",
    "editorSuggestWidget.border": "#e4e4e7",
    "editorSuggestWidget.foreground": "#09090b",
    "editorSuggestWidget.highlightForeground": "#18181b",
    "editorSuggestWidget.selectedBackground": "#f4f4f5",
    "menu.background": "#ffffff",
    "menu.foreground": "#09090b",
    "menu.selectionBackground": "#f4f4f5",
    "menu.selectionForeground": "#09090b",
    "menu.separatorBackground": "#e4e4e7",
    "menu.border": "#e4e4e7",
    "input.background": "#ffffff",
    "input.foreground": "#09090b",
    "input.border": "#e4e4e7",
    "dropdown.background": "#ffffff",
    "dropdown.foreground": "#09090b",
    "dropdown.border": "#e4e4e7",
    "list.hoverBackground": "#f4f4f5",
    "list.activeSelectionBackground": "#f4f4f5",
    "list.activeSelectionForeground": "#09090b",
    "list.inactiveSelectionBackground": "#f4f4f5",
    "list.inactiveSelectionForeground": "#09090b",
    "list.focusOutline": "#a1a1aa",
    "peekView.border": "#e4e4e7",
    "peekViewEditor.background": "#ffffff",
    "peekViewEditor.matchHighlightBackground": "#e4e4e7",
    "peekViewEditorGutter.background": "#ffffff",
    "peekViewResult.background": "#ffffff",
    "peekViewResult.fileForeground": "#09090b",
    "peekViewResult.lineForeground": "#71717a",
    "peekViewResult.matchHighlightBackground": "#e4e4e7",
    "peekViewResult.selectionBackground": "#f4f4f5",
    "peekViewResult.selectionForeground": "#09090b",
    "peekViewTitle.background": "#f4f4f5",
    "peekViewTitleLabel.foreground": "#09090b",
    "peekViewTitleDescription.foreground": "#71717a",
  },
  dark: {
    focusBorder: "#71717a",
    "editor.background": "#171717",
    "editor.foreground": "#fafafa",
    "editorGutter.background": "#171717",
    "editorLineNumber.foreground": "#71717a",
    "editorLineNumber.activeForeground": "#fafafa",
    "editor.lineHighlightBackground": "#27272a",
    "editor.selectionBackground": "#3f3f46",
    "editor.inactiveSelectionBackground": "#27272a",
    // Side-by-side diff seam — see the light theme above.
    "diffEditor.border": "#3f3f46",
    "editorWidget.background": "#18181b",
    "editorWidget.foreground": "#fafafa",
    "editorWidget.border": "#27272a",
    "editorHoverWidget.background": "#18181b",
    "editorHoverWidget.foreground": "#fafafa",
    "editorHoverWidget.border": "#27272a",
    "editorHoverWidget.statusBarBackground": "#27272a",
    "editorSuggestWidget.background": "#18181b",
    "editorSuggestWidget.border": "#27272a",
    "editorSuggestWidget.foreground": "#fafafa",
    "editorSuggestWidget.highlightForeground": "#ffffff",
    "editorSuggestWidget.selectedBackground": "#27272a",
    "menu.background": "#18181b",
    "menu.foreground": "#fafafa",
    "menu.selectionBackground": "#27272a",
    "menu.selectionForeground": "#fafafa",
    "menu.separatorBackground": "#3f3f46",
    "menu.border": "#27272a",
    "input.background": "#18181b",
    "input.foreground": "#fafafa",
    "input.border": "#27272a",
    "dropdown.background": "#18181b",
    "dropdown.foreground": "#fafafa",
    "dropdown.border": "#27272a",
    "list.hoverBackground": "#27272a",
    "list.activeSelectionBackground": "#27272a",
    "list.activeSelectionForeground": "#fafafa",
    "list.inactiveSelectionBackground": "#27272a",
    "list.inactiveSelectionForeground": "#fafafa",
    "list.focusOutline": "#71717a",
    "peekView.border": "#27272a",
    "peekViewEditor.background": "#171717",
    "peekViewEditor.matchHighlightBackground": "#3f3f46",
    "peekViewEditorGutter.background": "#171717",
    "peekViewResult.background": "#18181b",
    "peekViewResult.fileForeground": "#fafafa",
    "peekViewResult.lineForeground": "#a1a1aa",
    "peekViewResult.matchHighlightBackground": "#3f3f46",
    "peekViewResult.selectionBackground": "#27272a",
    "peekViewResult.selectionForeground": "#fafafa",
    "peekViewTitle.background": "#27272a",
    "peekViewTitleLabel.foreground": "#fafafa",
    "peekViewTitleDescription.foreground": "#a1a1aa",
  },
}

// Overlay the theme color's canvas background onto the base surface colors so the
// editor / gutter / peek surfaces read as the app's card instead of a fixed
// white/black, and tint the current-line highlight to the theme's `--muted` so the
// focused line follows the accent hue instead of a fixed zinc gray. Selection and
// widgets keep their neutral shadcn values. The line highlight stays opaque even
// when the canvas goes translucent (alphaHexSuffix), matching the pre-existing
// behaviour, so the focused line stays legible over a background image.
export function withCanvasBackground(
  base: (typeof monacoThemeColors)["light"],
  color: ThemeColor,
  dark: boolean,
  // When set (a 2-hex-digit alpha like "b8"), the canvas backgrounds become
  // semi-transparent 8-digit hex so a workspace background image shows through
  // the editor. Empty (default) keeps them fully opaque — unchanged behaviour.
  alphaHexSuffix = "",
  // 外观设置页的「自定义配色」改了 --card / --muted 时传进来（已转成 #rrggbb）。
  // 不传即沿用预设的硬编码表 —— 零回归。
  canvasOverride?: string,
  lineHighlightOverride?: string
): Record<string, string> {
  const opaqueBg =
    canvasOverride ?? EDITOR_CANVAS_BG[color][dark ? "dark" : "light"]
  const bg = opaqueBg + alphaHexSuffix
  return {
    ...base,
    "editor.background": bg,
    "editorGutter.background": bg,
    "peekViewEditor.background": bg,
    "peekViewEditorGutter.background": bg,
    // Sticky scroll (pinned parent-scope lines) defaults its background to
    // `editor.background`; keep it tracking the canvas here (so it follows `bg`,
    // not a fixed value). In the opaque base theme that's the solid canvas colour
    // — unchanged. When a workspace background image makes the canvas translucent,
    // a fully OPAQUE sticky band read as a stark dark slab floating over the image
    // ("一坨黑色"), and Monaco's inner `.sticky-widget-lines-scrollable` only spans
    // the content width — leaving the vertical-scrollbar strip bare so scrolled
    // code bled through on the right. So we let the band go transparent with the
    // canvas and instead paint ONE full-width frosted surface on `.sticky-widget`
    // in CSS (globals.css `[data-workspace-bg="on"] .monaco-editor .sticky-widget`):
    // a translucent tint + backdrop blur that covers the strip and blends the
    // header into the frosted-panel aesthetic while keeping the pinned lines
    // legible. `bg` = opaque canvas when off (zero regression), transparent when on.
    "editorStickyScroll.background": bg,
    "editorStickyScrollGutter.background": bg,
    "editor.lineHighlightBackground":
      lineHighlightOverride ??
      EDITOR_LINE_HIGHLIGHT[color][dark ? "dark" : "light"],
  }
}

