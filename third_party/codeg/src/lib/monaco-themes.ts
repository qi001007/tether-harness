"use client"

import { useEffect, useState } from "react"
import type { BeforeMount, Monaco } from "@monaco-editor/react"
import {
  THEME_COLORS,
  DEFAULT_THEME_COLOR,
  type ThemeColor,
} from "./theme-presets"
import { useCustomStyle, useWorkspaceBackground } from "@/hooks/use-appearance"
import { toHexColor } from "./custom-style"
import {
  EDITOR_CANVAS_BG,
  EDITOR_LINE_HIGHLIGHT,
  monacoThemeColors,
  monacoTokenRules,
  withCanvasBackground,
} from "./monaco-theme-data"

export {
  EDITOR_CANVAS_BG,
  EDITOR_LINE_HIGHLIGHT,
  MONACO_UNICODE_HIGHLIGHT_OPTIONS,
  monacoThemeColors,
  monacoTokenRules,
} from "./monaco-theme-data"

// A Monaco theme name encodes both axes: light/dark mode and the active theme color.
// `defineMonacoThemes` registers one per (color, mode); `useMonacoThemeSync` returns
// the matching name so flipping either axis re-applies through the editor `theme` prop.
export function monacoThemeName(color: ThemeColor, dark: boolean): string {
  return `codeg-${dark ? "dark" : "light"}-${color}`
}

// Neutral-preset names, exported as the stable defaults (e.g. the initial value
// before the DOM is read).
export const MONACO_LIGHT_THEME = monacoThemeName(DEFAULT_THEME_COLOR, false)
export const MONACO_DARK_THEME = monacoThemeName(DEFAULT_THEME_COLOR, true)

export const defineDiffLanguage: BeforeMount = (monaco) => {
  const hasDiffLanguage = monaco.languages
    .getLanguages()
    .some((language: { id: string }) => language.id === "diff")

  if (!hasDiffLanguage) {
    monaco.languages.register({ id: "diff" })
  }

  monaco.languages.setMonarchTokensProvider("diff", {
    defaultToken: "diff.context",
    tokenizer: {
      root: [
        [/^diff --git .*$/, "diff.header"],
        [/^index .*$/, "diff.meta"],
        [/^@@ .*@@.*$/, "diff.range"],
        [/^(?:\+\+\+|---) .*$/, "diff.file"],
        [/^\+.*$/, "diff.inserted"],
        [/^-.*$/, "diff.deleted"],
        [/^\\ No newline at end of file$/, "diff.meta"],
        [/^Binary files .* differ$/, "diff.meta"],
        [/^.*$/, "diff.context"],
      ],
    },
  })
}

/**
 * Override Monaco's built-in Python tokenizer to fix triple-quoted string
 * handling. The default monarch tokenizer doesn't correctly parse `f"""..."""`
 * or `"""..."""`, causing everything after the closing quotes to be highlighted
 * as a string.
 */
const fixPythonTripleQuotes: BeforeMount = (monaco) => {
  monaco.languages.setMonarchTokensProvider("python", {
    defaultToken: "",
    keywords: [
      "False",
      "None",
      "True",
      "and",
      "as",
      "assert",
      "async",
      "await",
      "break",
      "class",
      "continue",
      "def",
      "del",
      "elif",
      "else",
      "except",
      "finally",
      "for",
      "from",
      "global",
      "if",
      "import",
      "in",
      "is",
      "lambda",
      "nonlocal",
      "not",
      "or",
      "pass",
      "raise",
      "return",
      "try",
      "while",
      "with",
      "yield",
    ],
    builtins: [
      "abs",
      "all",
      "any",
      "bin",
      "bool",
      "breakpoint",
      "bytearray",
      "bytes",
      "callable",
      "chr",
      "classmethod",
      "compile",
      "complex",
      "delattr",
      "dict",
      "dir",
      "divmod",
      "enumerate",
      "eval",
      "exec",
      "filter",
      "float",
      "format",
      "frozenset",
      "getattr",
      "globals",
      "hasattr",
      "hash",
      "help",
      "hex",
      "id",
      "input",
      "int",
      "isinstance",
      "issubclass",
      "iter",
      "len",
      "list",
      "locals",
      "map",
      "max",
      "memoryview",
      "min",
      "next",
      "object",
      "oct",
      "open",
      "ord",
      "pow",
      "print",
      "property",
      "range",
      "repr",
      "reversed",
      "round",
      "set",
      "setattr",
      "slice",
      "sorted",
      "staticmethod",
      "str",
      "sum",
      "super",
      "tuple",
      "type",
      "vars",
      "zip",
    ],
    brackets: [
      { open: "{", close: "}", token: "delimiter.curly" },
      { open: "[", close: "]", token: "delimiter.bracket" },
      { open: "(", close: ")", token: "delimiter.parenthesis" },
    ],
    tokenizer: {
      root: [
        // decorators
        [/^(\s*)(@\w+)/, ["white", "tag"]],
        // triple-quoted strings (must come before single-quoted)
        [/(?:[fFrRbBuU]{1,2})?"""/, "string", "@tdqs"],
        [/(?:[fFrRbBuU]{1,2})?'''/, "string", "@tsqs"],
        // single-line strings
        [/(?:[fFrRbBuU]{1,2})?"([^"\\]|\\.)*$/, "string.invalid"],
        [/(?:[fFrRbBuU]{1,2})?'([^'\\]|\\.)*$/, "string.invalid"],
        [/(?:[fFrRbBuU]{1,2})?"/, "string", "@dqs"],
        [/(?:[fFrRbBuU]{1,2})?'/, "string", "@sqs"],
        // comments
        [/#.*$/, "comment"],
        // identifiers and keywords
        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              "@keywords": "keyword",
              "@builtins": "type.identifier",
              "@default": "identifier",
            },
          },
        ],
        // numbers
        [/0[xX][0-9a-fA-F](_?[0-9a-fA-F])*/, "number.hex"],
        [/0[oO][0-7](_?[0-7])*/, "number.octal"],
        [/0[bB][01](_?[01])*/, "number.binary"],
        [/\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d[\d_]*)?[jJ]?/, "number"],
        // operators
        [/[+\-*/%&|^~<>!=]=?/, "operator"],
        [/[{}()[\]]/, "@brackets"],
        [/[;,.]/, "delimiter"],
      ],
      // triple-double-quoted string
      tdqs: [
        [/[^"\\]+/, "string"],
        [/\\./, "string.escape"],
        [/"""/, "string", "@pop"],
        [/"/, "string"],
      ],
      // triple-single-quoted string
      tsqs: [
        [/[^'\\]+/, "string"],
        [/\\./, "string.escape"],
        [/'''/, "string", "@pop"],
        [/'/, "string"],
      ],
      // double-quoted string
      dqs: [
        [/[^"\\]+/, "string"],
        [/\\./, "string.escape"],
        [/"/, "string", "@pop"],
      ],
      // single-quoted string
      sqs: [
        [/[^'\\]+/, "string"],
        [/\\./, "string.escape"],
        [/'/, "string", "@pop"],
      ],
    },
  })
}

// Codeg renders files from arbitrary projects but never loads their build
// context — there is no tsconfig, no `node_modules`, no `--jsx` flag, and no
// network access to fetch a `$schema` URL. Monaco's bundled TypeScript and JSON
// language services don't know that, so they decorate ordinary files with
// squiggles that are *always* false positives here:
//
//   - "Cannot find namespace 'React'."              (no @types/react resolved)
//   - "Cannot find module '@/components/…'."         (path alias unresolved)
//   - "Cannot use JSX unless the '--jsx' flag …"     (no compiler config)
//   - "Unable to load schema from 'https://…'."      (no schema request service)
//
// In a read-oriented viewer these mislead far more than they help, so we switch
// off the *environment-dependent* checks (type/module resolution, remote-schema
// validation) while keeping the checks that are genuinely context-free and
// still useful: plain TS/JS *syntax* errors and JSON *structural* errors.
//
// These settings are global to Monaco (not per-editor) and idempotent, so
// running them from every surface's `beforeMount` is safe.
export const configureLanguageValidation: BeforeMount = (monaco) => {
  const ts = monaco.languages.typescript
  if (ts) {
    // Permissive baseline so JSX/TSX parses and no compiler-flag diagnostic can
    // fire. Module resolution is moot with semantic validation off, but the
    // values keep tokenization and other language features well-behaved.
    const compilerOptions = {
      allowJs: true,
      allowNonTsExtensions: true,
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
      esModuleInterop: true,
      noEmit: true,
    }
    const diagnosticsOptions = {
      // Type/module/namespace/JSX-flag errors all need a real project graph we
      // never load → false positives without exception.
      noSemanticValidation: true,
      // Genuinely malformed code is context-free; keep surfacing it.
      noSyntaxValidation: false,
      // Suggestion-level hints (unused symbol, "could be const", …) also lean
      // on project context.
      noSuggestionDiagnostics: true,
    }
    ts.typescriptDefaults.setCompilerOptions(compilerOptions)
    ts.javascriptDefaults.setCompilerOptions(compilerOptions)
    ts.typescriptDefaults.setDiagnosticsOptions(diagnosticsOptions)
    ts.javascriptDefaults.setDiagnosticsOptions(diagnosticsOptions)
  }

  const json = monaco.languages.json
  if (json) {
    json.jsonDefaults.setDiagnosticsOptions({
      // Keep JSON structural validation — a stray comma or missing brace is a
      // real, context-free error worth flagging.
      validate: true,
      // Never reach out for a remote schema: we're often offline, and the fetch
      // failure is exactly what surfaces as "No schema request service
      // available".
      enableSchemaRequest: false,
      // Suppress any leftover schema-resolution problems …
      schemaRequest: "ignore",
      // … and don't validate a perfectly valid config against a schema we can't
      // load or that doesn't apply outside its own project.
      schemaValidation: "ignore",
    })
  }
}

export const defineMonacoThemes: BeforeMount = (monaco) => {
  defineDiffLanguage(monaco)
  fixPythonTripleQuotes(monaco)
  configureLanguageValidation(monaco)

  // One theme per (color, mode). `defineTheme` just stores a config, so this is
  // cheap and idempotent even re-run on every editor mount.
  for (const color of THEME_COLORS) {
    monaco.editor.defineTheme(monacoThemeName(color, false), {
      base: "vs",
      inherit: true,
      rules: monacoTokenRules.light,
      colors: withCanvasBackground(monacoThemeColors.light, color, false),
    })
    monaco.editor.defineTheme(monacoThemeName(color, true), {
      base: "vs-dark",
      inherit: true,
      rules: monacoTokenRules.dark,
      colors: withCanvasBackground(monacoThemeColors.dark, color, true),
    })
  }
}

export function useMonacoThemeSync() {
  const [theme, setTheme] = useState(MONACO_LIGHT_THEME)

  useEffect(() => {
    if (typeof window === "undefined") return
    const root = document.documentElement

    const syncTheme = () => {
      const dark = root.classList.contains("dark")
      const attr = root.getAttribute("data-theme")
      const color = (THEME_COLORS as readonly string[]).includes(attr ?? "")
        ? (attr as ThemeColor)
        : DEFAULT_THEME_COLOR
      setTheme(monacoThemeName(color, dark))
    }

    syncTheme()

    // Watch both axes: `class` (light/dark via next-themes) and `data-theme`
    // (theme color via AppearanceProvider). Either flip re-applies the matching theme.
    const observer = new MutationObserver(syncTheme)
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    })
    return () => {
      observer.disconnect()
    }
  }, [])

  return theme
}

// ———————————————————————————————————————————————————————————————————————————
// Workspace 背景图片：编辑器画布全透明，与会话区 canvas 一致，透出背景图 + 遮罩
// ———————————————————————————————————————————————————————————————————————————

// 2-hex-digit alpha (00–ff) from a 0–1 opacity, for Monaco's 8-digit hex colors.
function editorAlphaHex(alpha: number): string {
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
  return a.toString(16).padStart(2, "0")
}

// A distinct theme name per (base, alpha bucket), bucketed to whole percents so
// the name space — and the defineTheme churn — stays bounded even if the canvas
// alpha ever varies. Today the canvas is a fixed fully-transparent 0 (matching
// the conversation), so this resolves to a single `…-wsbg0` per (color, mode).
export function monacoWsbgThemeName(baseTheme: string, alpha: number): string {
  const pct = Math.round(Math.min(1, Math.max(0, alpha)) * 100)
  return `${baseTheme}-wsbg${pct}`
}

// Recover (color, dark) from a base name produced by `monacoThemeName`
// (`codeg-{light|dark}-{color}`).
function parseMonacoThemeName(baseTheme: string): {
  color: ThemeColor
  dark: boolean
} {
  const dark = baseTheme.includes("-dark-")
  const tail = baseTheme.slice(baseTheme.lastIndexOf("-") + 1)
  const color = (THEME_COLORS as readonly string[]).includes(tail)
    ? (tail as ThemeColor)
    : DEFAULT_THEME_COLOR
  return { color, dark }
}

// Per-instance record of already-defined wsbg theme names, so redefinition is a
// genuine no-op: re-`defineTheme`ing the ACTIVE theme re-fires Monaco's theme
// event (a synchronous CSS refresh), and this hook may run on every render. The
// name encodes (base, alpha bucket), so once a name is defined its colors are
// fixed — a plain "seen" set is sufficient. Keyed by the monaco instance (via
// WeakMap) so a fresh instance (HMR / reload) re-defines rather than trusting a
// stale flag.
const wsbgDefinedThemes = new WeakMap<Monaco, Set<string>>()

// Idempotently define a transparent-canvas variant of `baseTheme` whose
// editor/gutter/peek backgrounds carry `alpha`, and return its name. MUST run
// against the SAME monaco instance the editors use (the AMD loader in
// monaco-local.ts means an ESM import would be a different instance whose themes
// the live editor never sees) — callers pass the instance from the editor's
// onMount (or useMonaco()).
export function defineWorkspaceBgTheme(
  monaco: Monaco,
  baseTheme: string,
  alpha: number
): string {
  const name = monacoWsbgThemeName(baseTheme, alpha)
  let defined = wsbgDefinedThemes.get(monaco)
  if (!defined) {
    defined = new Set()
    wsbgDefinedThemes.set(monaco, defined)
  }
  if (defined.has(name)) return name

  const { color, dark } = parseMonacoThemeName(baseTheme)
  monaco.editor.defineTheme(name, {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: dark ? monacoTokenRules.dark : monacoTokenRules.light,
    // Only the canvas surfaces go translucent; selection, line-highlight and
    // widgets keep their neutral opaque values so code stays readable.
    colors: withCanvasBackground(
      dark ? monacoThemeColors.dark : monacoThemeColors.light,
      color,
      dark,
      editorAlphaHex(alpha)
    ),
  })
  defined.add(name)
  return name
}

// 画布/当前行底色跟随用户自定义的 --card / --muted。名字里编进两个颜色（与可选的
// wsbg alpha），所以取值一变就是一个新主题名，`defineTheme` 的幂等缓存照旧成立。
function canvasColorKey(hex: string): string {
  return hex.replace(/[^0-9a-f]/gi, "").toLowerCase()
}

export function defineCustomCanvasTheme(
  monaco: Monaco,
  baseTheme: string,
  canvas: string,
  lineHighlight: string,
  alpha?: number
): string {
  const alphaSuffix =
    alpha === undefined
      ? ""
      : `-wsbg${Math.round(Math.min(1, Math.max(0, alpha)) * 100)}`
  const name = `${baseTheme}-c${canvasColorKey(canvas)}-l${canvasColorKey(
    lineHighlight
  )}${alphaSuffix}`

  let defined = wsbgDefinedThemes.get(monaco)
  if (!defined) {
    defined = new Set()
    wsbgDefinedThemes.set(monaco, defined)
  }
  if (defined.has(name)) return name

  const { color, dark } = parseMonacoThemeName(baseTheme)
  monaco.editor.defineTheme(name, {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: dark ? monacoTokenRules.dark : monacoTokenRules.light,
    colors: withCanvasBackground(
      dark ? monacoThemeColors.dark : monacoThemeColors.light,
      color,
      dark,
      alpha === undefined ? "" : editorAlphaHex(alpha),
      canvas,
      lineHighlight
    ),
  })
  defined.add(name)
  return name
}

// The editor canvas is a fully transparent (alpha 0) surface, so the code area
// matches the conversation canvas exactly — both let the masked background image
// show straight through. Readability comes from the shared background mask (and
// the image-blur setting), not a per-editor tint, so the file side and the chat side
// stay consistent as those sliders move. (The panel-opacity slider governs only
// the frosted chrome — headers, toolbars, composer — not this canvas.)
const WSBG_CANVAS_ALPHA = 0

// Like `useMonacoThemeSync`, but when a workspace background image is enabled it
// swaps in a fully transparent-canvas theme (see `WSBG_CANVAS_ALPHA`) so the code
// area reads like the conversation canvas rather than a frosted panel. Disabled →
// the opaque base theme, visually unchanged (zero regression: the sticky-scroll
// keys equal `editor.background` when opaque). Shared by the file editor, diff
// viewer and merge editor.
//
// The caller supplies the loaded monaco instance (from the editor's onMount, or
// `useMonaco()` for conditionally-mounted editors) rather than this hook calling
// `useMonaco()` itself — so an always-mounted host (FileWorkspacePanel's empty
// state) never eagerly loads Monaco just to read a theme name. `monaco` is null
// until an editor mounts → we return the base theme; the editor's mount bumps
// state and re-runs this with the instance.
export function useMonacoWorkspaceTheme(monaco: Monaco | null): string {
  const baseTheme = useMonacoThemeSync()
  const { workspaceBgEnabled } = useWorkspaceBackground()
  const { activeTokenOverrides } = useCustomStyle()

  // 用户在「自定义配色」里改了 --card / --muted 时，编辑器画布与当前行高亮跟着走。
  // 不做的话画布仍是 EDITOR_CANVAS_BG 里的硬编码预设色，与已经变色的界面明显割裂。
  // Monaco 的 defineTheme 只认 hex，所以 oklch/hsl 先经 canvas 转换；转不出来的
  // 罕见取值回落到预设值（局部退化，不会整块崩掉）。
  const customCanvas = toHexColor(activeTokenOverrides.card ?? "")
  const customLine = toHexColor(activeTokenOverrides.muted ?? "")

  if (monaco && (customCanvas || customLine)) {
    const { color, dark } = parseMonacoThemeName(baseTheme)
    return defineCustomCanvasTheme(
      monaco,
      baseTheme,
      customCanvas ?? EDITOR_CANVAS_BG[color][dark ? "dark" : "light"],
      customLine ?? EDITOR_LINE_HIGHLIGHT[color][dark ? "dark" : "light"],
      workspaceBgEnabled ? WSBG_CANVAS_ALPHA : undefined
    )
  }

  // Off, or monaco not available yet → the opaque base theme (zero regression).
  if (!workspaceBgEnabled || !monaco) return baseTheme

  // The resolved name is derived state, computed in render (not an effect) so a
  // theme (color / dark) change re-applies via the `theme` prop with no setState
  // churn. `defineWorkspaceBgTheme` is idempotent (per-instance cache) and
  // registering the variant here guarantees it exists BEFORE @monaco-editor/react
  // applies the name, so the editor never falls back to a built-in vs/vs-dark
  // theme.
  return defineWorkspaceBgTheme(monaco, baseTheme, WSBG_CANVAS_ALPHA)
}
