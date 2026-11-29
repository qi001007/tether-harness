import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DESIGN_TOKENS,
  GLOBAL_SCROLLBAR_CSS,
  ICON_METRICS,
  LIQUID_GLASS_STYLE,
  MOTION_TOKENS,
  OS_NODE_PALETTE,
  RADIUS_SCALE,
  SPACING_SCALE,
  SURFACE_PALETTES,
  TYPOGRAPHY_SCALE,
  injectDesignTokenVars,
  injectGlobalScrollbarStyles
} from '../packages/tether-ui/src/design-tokens.js'
import { createGlyph } from '../packages/tether-ui/src/tether-glyph.js'
import { computeSelectPlacement, updateSlidingHighlight } from '../packages/tether-ui/src/ui-controls.js'
import { SIDEBAR_COMPACT_THRESHOLD, formatRootGroupTitle } from '../packages/tether-ui/src/target-file-explorer.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('design-tokens exports frozen scales and injects CSS custom properties', () => {
  assert.equal(TYPOGRAPHY_SCALE.xs, '11px')
  assert.equal(TYPOGRAPHY_SCALE.sm, '12.5px')
  assert.equal(TYPOGRAPHY_SCALE.base, '13.5px')
  assert.equal(TYPOGRAPHY_SCALE.titleSm, '15px')
  assert.equal(TYPOGRAPHY_SCALE.titleLg, '18px')
  assert.equal(ICON_METRICS.viewBox, '0 0 24 24')
  assert.equal(ICON_METRICS.strokeWidth, 1.75)
  assert.deepEqual(ICON_METRICS.sizes, { micro: 13, control: 15, nav: 18, entity: 20, hero: 24 })
  assert.deepEqual(SPACING_SCALE, { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32 })
  assert.deepEqual(RADIUS_SCALE, { sm: 6, md: 10, lg: 16, pill: 999 })
  assert.equal(MOTION_TOKENS.ease, 'cubic-bezier(0.22, 1, 0.36, 1)')
  assert.equal(MOTION_TOKENS.fast, '150ms')
  assert.equal(MOTION_TOKENS.normal, '200ms')
  assert.equal(SURFACE_PALETTES.light.canvas, '#FFFFFF')
  assert.equal(SURFACE_PALETTES.dark.canvas, '#1B1E24')
  assert.deepEqual(Object.keys(OS_NODE_PALETTE), ['center', 'windows', 'linux', 'mac', 'offline'])
  assert.equal(OS_NODE_PALETTE.center.color, '#121418')
  assert.equal(OS_NODE_PALETTE.windows.color, '#2563EB')
  assert.equal(OS_NODE_PALETTE.linux.color, '#D97706')
  assert.equal(OS_NODE_PALETTE.mac.color, '#7C3AED')
  assert.match(LIQUID_GLASS_STYLE.backdropFilter, /blur\(16px\)/)
  assert.equal(DESIGN_TOKENS.icons, ICON_METRICS)

  const applied = new Map()
  const appended = []
  const fakeDoc = {
    getElementById: (id) => appended.find((el) => el.id === id) || null,
    createElement: (tag) => ({ tag, id: '', textContent: '' }),
    head: { appendChild: (el) => appended.push(el) }
  }
  const fakeRoot = { ownerDocument: fakeDoc, style: { setProperty: (k, v) => applied.set(k, v) } }
  const vars = injectDesignTokenVars(fakeRoot)
  assert.equal(applied.get('--tether-text-base'), '13.5px')
  assert.equal(applied.get('--tether-radius-md'), '10px')
  assert.equal(applied.get('--tether-icon-stroke'), '1.75')
  assert.equal(vars['--tether-ease'], 'cubic-bezier(0.22, 1, 0.36, 1)')
  assert.equal(appended.length, 1)
  assert.equal(appended[0].id, 'tether-global-scrollbar-styles')
  assert.equal(injectGlobalScrollbarStyles(fakeDoc), false)
  assert.match(GLOBAL_SCROLLBAR_CSS, /width:\s*5px/)
  assert.match(GLOBAL_SCROLLBAR_CSS, /--tether-scrollbar-thumb/)
  assert.match(GLOBAL_SCROLLBAR_CSS, /\.tether-sliding-indicator/)
})

test('tether-glyph defaults strokeWidth to ICON_METRICS and provides Lucide viewer/sidebar/OS icons', () => {
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) }
  const Glyph = createGlyph(React)
  for (const name of ['panelLeft', 'zoomIn', 'zoomOut', 'rotateCw', 'flipH', 'maximize', 'copy', 'osWindows', 'osLinux', 'osMac', 'search', 'folderOpen', 'folderClose', 'terminal']) {
    const svg = Glyph({ name, size: ICON_METRICS.sizes.nav, className: 'test-glyph' })
    assert.equal(svg.type, 'svg')
    assert.equal(svg.props.strokeWidth, ICON_METRICS.strokeWidth)
    assert.equal(svg.props.viewBox, '0 0 24 24')
    assert.equal(svg.props.className, 'test-glyph')
    assert.ok(Array.isArray(svg.children[0]) ? svg.children[0].length > 0 : svg.children.length > 0, `expected paths for ${name}`)
  }
})

test('ui-controls computes fixed placement synchronously, never uses position absolute, and updates sliding highlight', () => {
  const below = computeSelectPlacement({ left: 40, top: 100, bottom: 132, width: 120 }, { width: 1280, height: 800 }, 5, false, 180)
  assert.deepEqual(below, { left: 40, width: 180, maxHeight: 260, top: 136 })

  const above = computeSelectPlacement({ left: 1200, top: 720, bottom: 752, width: 140 }, { width: 1280, height: 800 }, 6, true, 180)
  assert.equal(above.left, 1092)
  assert.equal(above.bottom, 84)
  assert.equal(above.top, undefined)

  const uiControlsSource = fs.readFileSync(path.join(root, 'packages/tether-ui/src/ui-controls.js'), 'utf8')
  assert.doesNotMatch(uiControlsSource, /position:\s*placement\s*\?\s*'fixed'\s*:\s*'absolute'/)
  assert.match(uiControlsSource, /open && placement \?/)
  assert.match(uiControlsSource, /position:\s*'fixed'/)
  assert.match(uiControlsSource, /requestAnimationFrame/)

  const indicator = {
    className: 'tether-sliding-indicator',
    classList: { contains: (cls) => cls === 'tether-sliding-indicator' },
    dataset: {},
    style: {},
    offsetWidth: 40
  }
  let activeTop = 12
  const itemA = { getBoundingClientRect: () => ({ left: 16, top: activeTop, width: 120, height: 32 }) }
  const container = {
    children: [indicator],
    scrollLeft: 0,
    scrollTop: 0,
    clientLeft: 0,
    clientTop: 0,
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 200, height: 300 }),
    querySelector: (sel) => (sel.includes('aria-current') ? itemA : null)
  }
  const first = updateSlidingHighlight(container)
  assert.deepEqual(first, { x: 6, y: 2, width: 120, height: 32 })
  assert.equal(indicator.style.transform, 'translate3d(6px, 2px, 0)')
  assert.equal(indicator.dataset.ready, '1')

  activeTop = 52
  const second = updateSlidingHighlight(container)
  assert.deepEqual(second, { x: 6, y: 42, width: 120, height: 32 })
  assert.equal(indicator.style.transform, 'translate3d(6px, 42px, 0)')
})

test('transfer-page renders an inset overlay ring, floating progress card, and aligned search box', () => {
  const transferSource = fs.readFileSync(path.join(root, 'packages/tether-ui/src/transfer-page.js'), 'utf8')
  assert.doesNotMatch(transferSource, /outline:\s*active\s*\?/)
  assert.match(transferSource, /'data-active-ring':\s*side/)
  assert.match(transferSource, /boxShadow:\s*'inset 0 0 0 1\.5px ' \+ C\.blue/)
  assert.match(transferSource, /zIndex:\s*4/)
  assert.match(transferSource, /'data-transfer-float':\s*'true'/)
  assert.match(transferSource, /job\.state === 'done' \? 1600/)
  assert.match(transferSource, /className:\s*'tether-search-box'/)
  assert.doesNotMatch(transferSource, /拖拽文件到另一侧，或用 Ctrl\+C/)
})

test('target-file-explorer hides device suffix below SIDEBAR_COMPACT_THRESHOLD and aligns search box', () => {
  assert.equal(SIDEBAR_COMPACT_THRESHOLD, 188)
  assert.equal(formatRootGroupTitle('工作区', 'DESKTOP-LOCAL', 224), '工作区 · DESKTOP-LOCAL')
  assert.equal(formatRootGroupTitle('工作区', 'DESKTOP-LOCAL', 188), '工作区 · DESKTOP-LOCAL')
  assert.equal(formatRootGroupTitle('工作区', 'DESKTOP-LOCAL', 187), '工作区')
  assert.equal(formatRootGroupTitle('此电脑', '', 224), '此电脑')

  const explorerSource = fs.readFileSync(path.join(root, 'packages/tether-ui/src/target-file-explorer.js'), 'utf8')
  assert.match(explorerSource, /ResizeObserver/)
  assert.match(explorerSource, /SIDEBAR_COMPACT_THRESHOLD\s*=\s*188/)
  assert.match(explorerSource, /whiteSpace:\s*'nowrap'/)
  assert.match(explorerSource, /draggingTreeSplit/)
  assert.match(explorerSource, /\.tether-search-box:focus-within/)
  assert.doesNotMatch(explorerSource, /'⌕'/)
})
