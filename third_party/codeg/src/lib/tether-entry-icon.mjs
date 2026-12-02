// The tree, directory list and picker render the same 24-unit drawing at 16px.
const documentLines = 'M7 7h10M7 12h10M7 17h7'
const codeBrackets = 'm9 8-4 4 4 4m6-8 4 4-4 4'
const promptMark = 'm6 7 5 5-5 5m7 0h5'
const entryBadges = [
  ['text', '#64748b', documentLines, 'txt text log out lst'],
  ['document', '#2b6cb0', documentLines, 'doc docx odt rtf wps pages'],
  ['pdf', '#d64545', 'M7 17c3-3 5-9 5-11-1 4 2 8 6 9-4-2-8-1-11 2Z', 'pdf'],
  ['slides', '#dd6b20', 'M5 6h14v10H5zM12 16v3m-3 0h6', 'ppt pptx odp dps keynote key'],
  ['sheet', '#2f855a', 'M5 6h14v12H5zM5 11h14M11 6v12', 'xls xlsx xlsm ods csv tsv et numbers'],
  ['markdown', '#48596e', 'M5 16V8l3 4 3-4v8m5-8v8m-3-3 3 3 3-3', 'md markdown mdx qmd rmd'],
  ['archive', '#b7791f', 'M10 5h3v3h-3v3h3m-3 0v3h3v-3m-4 5h5v3H9z', 'zip rar 7z tar gz tgz bz2 xz zst cab jar whl'],
  ['image', '#6b46c1', 'M5 17l5-6 3 3 2-2 4 5zm10-10a1.5 1.5 0 1 0 .01 0', 'png jpg jpeg gif bmp ico tif tiff webp avif heic jpegxl jxl psd'],
  ['vector', '#995b06', 'm6 17 4-10 8 6-12 4zm4-10 .1 0m8 6 .1 0', 'svg svgz ai eps'],
  ['audio', '#a63879', 'M10 16V8l8-2v8M10 16a2 2 0 1 1-2-2h2m8 0a2 2 0 1 1-2-2h2', 'mp3 wav flac m4a aac ogg opus midi mid'],
  ['video', '#8650a1', 'M6 7h9v10H6zm9 4 4-3v8l-4-3', 'mp4 mkv mov webm avi m4v mpg mpeg'],
  ['python', '#356892', 'M6 12V8q0-2 2-2h5v5H9v3H6m12-2v4q0 2-2 2h-5v-5h4v-3h3', 'py pyw pyi pyx ipynb'],
  ['javascript', '#927018', 'M9 7v8c0 3-2 3-4 1m13-8c-5-3-7 2-3 4s3 7-2 4', 'js mjs cjs'],
  ['typescript', '#2764a3', 'M4 8h8m-4 0v9m11-9c-5-3-7 2-3 4s3 7-2 4', 'ts mts cts'],
  ['react', '#13768a', 'M4 12c0-4 16-4 16 0s-16 4-16 0zm4-7c4-2 12 12 8 14S4 7 8 5Z', 'jsx tsx'],
  ['web', '#b6542b', 'm8 8-4 4 4 4m8-8 4 4-4 4m-3-10-2 12', 'htm html xhtml xml xsl vue svelte astro'],
  ['style', '#87578c', 'm10 5-2 14m8-14-2 14M5 10h14M4 15h14', 'css scss sass less styl'],
  ['json', '#237b6b', 'M9 6H7v4l-2 2 2 2v4h2m6-12h2v4l2 2-2 2v4h-2', 'json jsonc jsonl ndjson geojson'],
  ['powershell', '#395a9c', 'm6 6 7 6-7 6m7 0h6', 'ps1 psd1 psm1 ps1xml'],
  ['shell', '#386947', promptMark, 'sh bash zsh fish cmd bat ksh'],
  ['config', '#62688b', 'M5 8h4m4 0h6M9 5v6M5 16h9m3 0h2m-3-3v6', 'ini cfg conf env toml yml yaml properties plist editorconfig'],
  ['database', '#356e85', 'M5 8c0-4 14-4 14 0s-14 4-14 0zm0 0v8c0 4 14 4 14 0V8m-14 4c0 4 14 4 14 0', 'sql db db3 sqlite sqlite3 parquet'],
  ['rust', '#97503a', 'M7 17V7h5c6 0 6 6 0 6H7m6 0 4 4', 'rs'],
  ['go', '#08788b', 'M4 9h6m-5 4h3m2 0c1-6 11-7 9 0s-11 6-9 0z', 'go'],
  ['c-family', '#4e6895', 'M13 8c-8-5-11 11 0 8m4-7v6m-3-3h6', 'c h cc cpp cxx hpp hxx cs ino'],
  ['java', '#a65328', 'M6 10h10v4q0 3-4 3H9q-3 0-3-3zm10 1h3v3h-3m-7-7 2-3m2 3 2-3', 'java kt kts groovy scala'],
  ['code', '#0f766e', codeBrackets, 'rb php swift lua dart elm ex exs erl fs fsx pl r m v sv vhd vhdl zig asm s'],
  ['package', '#99475b', 'm5 8 7-4 7 4v8l-7 4-7-4zm0 0 7 4 7-4m-7 4v8', 'nupkg gem'],
  ['lock', '#706244', 'M6 11h12v8H6zm3 0V8a3 3 0 0 1 6 0v3m-3 3v2', 'lock'],
  ['git', '#a64e34', 'M8 6v11m0-4c6 0 8-2 8-5m-8-3a2 2 0 1 0 .1 0m0 12a1.5 1.5 0 1 0 .1 0m8-12a2 2 0 1 0 .1 0', 'gitignore gitattributes gitmodules patch diff'],
  ['container', '#307398', 'M4 12h15c-1 5-5 6-9 6-3 0-5-2-6-6zm3-2h3m2 0h3m-3-3h3', 'dockerfile containerfile'],
  ['font', '#83566c', 'm5 17 5-11 5 11M7 13h6m2-3h5m-2-2v9', 'ttf ttc otf woff woff2 eot'],
  ['data', '#387168', 'M5 17V7m0 10h14m-10-3 3-4 3 2 3-5', 'npy npz mat h5 hdf5 arrow feather fits nc'],
  ['tex', '#536198', 'M5 7h12m-6 0v11m3-4 4 4m0-4-4 4', 'tex bib cls sty bst'],
  ['binary', '#536272', 'M7 7h10v10H7zM9 4v3m6-3v3M9 17v3m6-3v3M4 9h3m-3 6h3m10-6h3m-3 6h3', 'exe dll so dylib bin wasm msi apk deb rpm appimage'],
  ['unknown', '#748295', 'M7 5h7l3 3v11H7zm7 0v4h3', '']
]
const entryByExtension = new Map()
const entryByKind = new Map()
for (const [kind, color, path, extensions] of entryBadges) {
  const appearance = { kind, color, paths: [path] }
  entryByKind.set(kind, appearance)
  for (const extension of extensions.split(' ').filter(Boolean)) entryByExtension.set(extension, appearance)
}
const entrySpecialNames = new Map([
  ['package.json', 'package'], ['pyproject.toml', 'package'], ['cargo.toml', 'package'],
  ['go.mod', 'package'], ['package-lock.json', 'lock'], ['npm-shrinkwrap.json', 'lock'],
  ['pnpm-lock.yaml', 'lock'], ['bun.lockb', 'lock'], ['go.sum', 'lock'],
  ['makefile', 'shell'], ['cmakelists.txt', 'config'], ['.npmrc', 'config'],
  ['.bashrc', 'shell'], ['.zshrc', 'shell']
])
export function fileAppearance(/** @type {string} */ path) {
  const name = String(path || '').split(/[\\/]/).pop().toLowerCase()
  let kind = entrySpecialNames.get(name)
  if (!kind && (name === '.env' || name.startsWith('.env.'))) kind = 'config'
  if (!kind && /^(?:dockerfile|containerfile)(?:\.|$)/.test(name)) kind = 'container'
  if (kind) return entryByKind.get(kind)
  const dot = name.lastIndexOf('.')
  return (dot >= 0 && entryByExtension.get(name.slice(dot + 1))) || entryByKind.get('unknown')
}
const folderInk = 'var(--muted-foreground, var(--dsw-alias-label-secondary, #60656c))'
const closedEntryFolder = { kind: 'folder', color: folderInk, paths: [
  'M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2Z', 'M6 11h12'
] }
const openEntryFolder = { kind: 'folder-open', color: folderInk, paths: [
  'M2 18V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2M2 18l2.5-6.7A2 2 0 0 1 6.4 10H21a1 1 0 0 1 1 1.2l-2.1 7.3A2 2 0 0 1 18 20H4a2 2 0 0 1-2-2Z'
] }
export function folderAppearance(/** @type {boolean} */ open) {
  return open ? openEntryFolder : closedEntryFolder
}

export function createEntryIcon(/** @type {Pick<typeof import('react'), 'createElement'>} */ React) {
  const h = React.createElement
  /** @param {{ name?: string, directory?: boolean, open?: boolean, size?: number, className?: string }} props */
  return function EntryIcon({ name = '', directory = false, open = false, size = 16, className }) {
    const icon = directory ? folderAppearance(open) : fileAppearance(name)
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      'aria-hidden': true, 'data-entry-kind': icon.kind, className,
      style: { color: icon.color, flexShrink: 0 }, strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      directory ? null : h('rect', { x: 2.25, y: 2.25, width: 19.5, height: 19.5, rx: 4.5, fill: icon.color }),
      directory && open ? h('path', { d: 'M2 18l2.5-6.7A2 2 0 0 1 6.4 10H21a1 1 0 0 1 1 1.2l-2.1 7.3A2 2 0 0 1 18 20H4a2 2 0 0 1-2-2Z', fill: 'currentColor', opacity: .16 }) : null,
      ...icon.paths.map((d, key) => h('path', { key, d, stroke: directory ? 'currentColor' : '#fff' })))
  }
}
