import * as monaco from 'monaco-editor/editor/editor.api'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/fira-code'
import '@fontsource-variable/geist-mono'
import {
  DEFAULT_EDITOR_FONT_ID, DEFAULT_EDITOR_FONT_SIZE, resolveFontStack
} from '../../../third_party/codeg/src/lib/font-presets.ts'
import { THEME_COLORS, ZOOM_LEVELS } from '../../../third_party/codeg/src/lib/theme-presets.ts'
import {
  editorTypography, monacoThemeColors, monacoTokenRules, withCanvasBackground
} from '../../../third_party/codeg/src/lib/monaco-theme-data.ts'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/cpp/register.js'
import 'monaco-editor/languages/definitions/java/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/ini/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/sql/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/powershell/register.js'
import 'monaco-editor/languages/definitions/go/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import 'monaco-editor/languages/definitions/csharp/register.js'
import 'monaco-editor/languages/definitions/php/register.js'
import 'monaco-editor/languages/definitions/ruby/register.js'
import 'monaco-editor/languages/definitions/swift/register.js'
import 'monaco-editor/languages/definitions/kotlin/register.js'
import 'monaco-editor/languages/definitions/lua/register.js'
import 'monaco-editor/languages/definitions/r/register.js'
import 'monaco-editor/languages/definitions/perl/register.js'
import 'monaco-editor/languages/definitions/dart/register.js'
import 'monaco-editor/languages/definitions/dockerfile/register.js'
import 'monaco-editor/languages/definitions/less/register.js'
import 'monaco-editor/languages/definitions/scss/register.js'

const WORKER_SOURCE = __TETHER_MONACO_WORKER_SOURCE__
let workerUrl = ''

function editorWorkerUrl() {
  if (!workerUrl) {
    workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
  }
  return workerUrl
}

globalThis.MonacoEnvironment = {
  getWorker() {
    return new Worker(editorWorkerUrl(), { name: 'tether-monaco-editor' })
  }
}

for (const color of THEME_COLORS) {
  for (const mode of ['light', 'dark']) {
    monaco.editor.defineTheme('tether-' + mode + '-' + color, {
      base: mode === 'dark' ? 'vs-dark' : 'vs',
      inherit: true,
      rules: monacoTokenRules[mode],
      colors: withCanvasBackground(monacoThemeColors[mode], color, mode === 'dark')
    })
  }
}

export function editorAppearanceOptions(preferences, zoom) {
  return editorTypography(
    resolveFontStack(preferences?.fontId ?? DEFAULT_EDITOR_FONT_ID, preferences?.customFont ?? '', 'mono'),
    preferences?.fontSize ?? DEFAULT_EDITOR_FONT_SIZE,
    ZOOM_LEVELS.includes(zoom) ? zoom : 100,
    preferences?.ligatures ?? false,
    preferences?.wordWrap ?? false
  )
}

export function languageForPath(path) {
  const lower = String(path || '').toLowerCase()
  const name = lower.split(/[\\/]/).pop() || ''
  if (name === 'dockerfile') return 'dockerfile'
  if (name === 'makefile') return 'makefile'
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : ''
  return ({
    '.py': 'python', '.pyw': 'python', '.js': 'javascript', '.mjs': 'javascript',
    '.cjs': 'javascript', '.jsx': 'javascript', '.ts': 'typescript', '.tsx': 'typescript',
    '.json': 'json', '.css': 'css', '.scss': 'scss', '.less': 'less', '.html': 'html',
    '.htm': 'html', '.md': 'markdown', '.markdown': 'markdown', '.c': 'c', '.h': 'c',
    '.cpp': 'cpp', '.hpp': 'cpp', '.cc': 'cpp', '.java': 'java', '.xml': 'xml',
    '.yml': 'yaml', '.yaml': 'yaml', '.sql': 'sql', '.sh': 'shell', '.bat': 'bat',
    '.ps1': 'powershell', '.ini': 'ini', '.toml': 'ini', '.go': 'go', '.rs': 'rust'
  })[extension] || 'plaintext'
}

export function modelUri(deviceId, path) {
  const device = encodeURIComponent(String(deviceId || 'unknown'))
  const normalized = String(path || 'untitled.txt').replace(/\\/g, '/').replace(/^\/+/, '')
  return monaco.Uri.parse(`tether://${device}/${normalized}`)
}

export function preferredTheme() {
  if (typeof document === 'undefined') return 'tether-light-neutral'
  const dark = !!(document.body && document.body.hasAttribute('data-ds-dark-theme'))
    || !!(document.documentElement && document.documentElement.hasAttribute('data-ds-dark-theme'))
  const color = document.documentElement.getAttribute('data-tether-editor-accent')
  return (dark ? 'tether-dark-' : 'tether-light-') + (THEME_COLORS.includes(color) ? color : 'neutral')
}

function watchHostTheme() {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  const apply = () => {
    try { monaco.editor.setTheme(preferredTheme()) } catch (_) { /* no editor yet */ }
  }
  const observer = new MutationObserver(apply)
  const options = { attributes: true, attributeFilter: ['data-ds-dark-theme', 'data-tether-editor-accent'] }
  observer.observe(document.documentElement, options)
  if (document.body) observer.observe(document.body, options)
}

watchHostTheme()

export { monaco }
