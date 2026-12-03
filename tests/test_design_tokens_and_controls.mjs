import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DESIGN_TOKENS,
  DIALOG_TOKENS,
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
import { createUiOverlays, UI_OVERLAY_MOTION_CSS, overlayMotionDuration } from '../packages/tether-ui/src/ui-overlays.js'
import { createGlyph } from '../packages/tether-ui/src/tether-glyph.js'
import { AGENT_ICONS } from '../packages/tether-ui/src/agent-icons.js'
import { computeSelectPlacement, updateSlidingHighlight } from '../packages/tether-ui/src/ui-controls.js'
import { SIDEBAR_COMPACT_THRESHOLD, formatRootGroupTitle } from '../packages/tether-ui/src/target-file-explorer.js'
import { TAB_MOTION_CSS, TAB_MOTION_MS } from '../third_party/codeg/src/lib/tether-tab-motion.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('Codeg and the Tether file editor consume the same tab motion preset', () => {
  const app = fs.readFileSync(path.join(root, 'packages/tether-ui/src/app.js'), 'utf8')
  const concat = fs.readFileSync(path.join(root, 'packages/tether-ui/scripts/build.mjs'), 'utf8')
  const codegLayout = fs.readFileSync(path.join(root, 'third_party/codeg/src/app/workspace/layout.tsx'), 'utf8')
  const codegComponents = 'third_party/codeg/src/components/'
  const readComponent = (file) => fs.readFileSync(path.join(root, codegComponents, file), 'utf8')
  const shellEditor = app.slice(app.indexOf('const fileTabBar ='), app.indexOf('const previewBody ='))
  assert.match(app, /import \{ TAB_MOTION_CSS, tabLayoutTransition \} from '[^']+\/tether-tab-motion\.mjs'/)
  assert.match(app, /\$\{TAB_MOTION_CSS\}/)
  assert.match(shellEditor, /transition: fileTabLayoutTransition/)
  assert.match(app, /const fileTabLayoutTransition = tabLayoutTransition\(/)
  assert.match(readComponent('conversations/conversation-detail-panel.tsx'), /<TabBar groupId=\{groupId\}/)
  assert.match(readComponent('conversations/group-split-handle.tsx'), /setDragging\(true\)/)
  for (const file of ['tabs/tab-item.tsx', 'files/file-workspace-tab-bar.tsx']) {
    const strip = readComponent(file)
    assert.match(strip, /import \{ tabLayoutTransition \} from "@\/lib\/tether-tab-motion\.mjs"/)
    assert.match(strip, /tabLayoutTransition\(useReducedMotion\(\)\)/)
  }
  for (const tab of [shellEditor, readComponent('tabs/tab-item.tsx'), readComponent('files/file-workspace-tab-bar.tsx')]) {
    for (const className of ['browser-tab-seat', 'browser-tab-content', 'browser-tab-follow-clip', 'browser-tab-close']) {
      assert.ok(tab.includes(className), 'missing shared tab slot: ' + className)
    }
  }
  assert.match(codegLayout, /from "@\/lib\/tether-tab-motion\.mjs"/)
  assert.match(codegLayout, /<style>\{TAB_MOTION_CSS\}<\/style>/)
  assert.match(concat, /strip\('[^']+\/tether-tab-motion\.mjs'\)/)
  assert.match(concat, /\$\{tabMotion\}[\s\S]*\$\{menuSurface\}\s+\$\{designTokens\}/)
  assert.ok(TAB_MOTION_CSS.includes('--ease-physics: ' + MOTION_TOKENS.ease))
  assert.equal(TAB_MOTION_MS + 'ms', MOTION_TOKENS.fast)
})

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
  const dsh = Glyph({ name: 'dsh', size: 18 })
  assert.equal(dsh.props.style.backgroundColor, 'currentColor')
  assert.ok(dsh.props.style.mask.includes(AGENT_ICONS.dsh))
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

test('DIALOG_TOKENS and packages/tether-ui/src have zero native confirm/alert/prompt and unified dialog radii', () => {
  assert.equal(DIALOG_TOKENS.enter, '180ms')
  assert.equal(DIALOG_TOKENS.exit, '140ms')
  assert.equal(DIALOG_TOKENS.enterMs, 180)
  assert.equal(DIALOG_TOKENS.exitMs, 140)
  assert.equal(DIALOG_TOKENS.radius, 16)
  assert.equal(DIALOG_TOKENS.cardRadius, 10)
  assert.equal(DIALOG_TOKENS.controlRadius, 6)
  assert.equal(DIALOG_TOKENS.ease, 'cubic-bezier(0.22, 1, 0.36, 1)')
  assert.equal(DESIGN_TOKENS.dialog, DIALOG_TOKENS)

  const srcDir = path.join(root, 'packages/tether-ui/src')
  const walkJs = (dir) => {
    const out = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) out.push(...walkJs(full))
      else if (entry.name.endsWith('.js')) out.push(full)
    }
    return out
  }
  const files = walkJs(srcDir)
  assert.ok(files.length >= 10)
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(text, /window\.(confirm|alert|prompt)\s*\(/, 'native dialog found in ' + path.relative(root, file))
  }

  // Light and dark contrast tokens + reduced-motion rules exist in shared overlay CSS.
  assert.match(UI_OVERLAY_MOTION_CSS, /:root\s*\{[\s\S]*--tether-dialog-ink:\s*#101828/)
  assert.match(UI_OVERLAY_MOTION_CSS, /:is\(\.dark,\s*\[data-ds-dark-theme\],\s*\[data-theme="dark"\]\)[\s\S]*--tether-dialog-ink:\s*#E6E8EC/)
  assert.match(UI_OVERLAY_MOTION_CSS, /--tether-dialog-danger-bg:\s*#dc2626/)
  assert.match(UI_OVERLAY_MOTION_CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.tether-dialog-surface/)
})

test('ConfirmDialog and useConfirmDialog support 180ms/140ms delayed unmount, Esc, backdrop cancel, and danger semantics', async () => {
  const listeners = new Map()
  const prevWindow = globalThis.window
  let reducedMotion = false
  globalThis.window = {
    matchMedia: () => ({ matches: reducedMotion }),
    addEventListener: (type, fn, capture) => {
      const key = type + ':' + (capture ? '1' : '0')
      if (!listeners.has(key)) listeners.set(key, new Set())
      listeners.get(key).add(fn)
    },
    removeEventListener: (type, fn, capture) => {
      const key = type + ':' + (capture ? '1' : '0')
      listeners.get(key)?.delete(fn)
    }
  }
  try {
    assert.equal(overlayMotionDuration(DIALOG_TOKENS.exit), 140)
    const hooks = []
    let cursor = 0
    let pendingEffects = []
    const React = {
      Fragment: Symbol.for('react.fragment'),
      createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
      useState(initial) {
        const idx = cursor++
        if (!hooks[idx]) hooks[idx] = { value: typeof initial === 'function' ? initial() : initial }
        return [hooks[idx].value, (next) => {
          hooks[idx].value = typeof next === 'function' ? next(hooks[idx].value) : next
        }]
      },
      useRef(initial) {
        const idx = cursor++
        if (!hooks[idx]) hooks[idx] = { current: initial }
        return hooks[idx]
      },
      useCallback(fn) { return fn },
      useEffect(effect, deps) {
        const idx = cursor++
        const prior = hooks[idx]
        const changed = !prior || !deps || deps.some((v, i) => !Object.is(v, prior.deps?.[i]))
        if (changed) pendingEffects.push({ idx, effect, deps })
      }
    }
    const { ConfirmDialog, useConfirmDialog } = createUiOverlays(React, { createPortal: null })
    let api = null
    function Harness() {
      const hook = useConfirmDialog()
      api = hook
      return React.createElement(ConfirmDialog, hook.confirmDialogProps)
    }
    const flushEffects = () => {
      const list = pendingEffects
      pendingEffects = []
      for (const item of list) {
        hooks[item.idx]?.cleanup?.()
        const cleanup = item.effect()
        hooks[item.idx] = { deps: item.deps, cleanup }
      }
    }
    const renderAll = () => {
      cursor = 0
      const rootEl = Harness()
      const dialogTree = ConfirmDialog(rootEl.props)
      flushEffects()
      return dialogTree
    }
    const findNode = (node, pred) => {
      if (!node || typeof node !== 'object') return null
      if (pred(node)) return node
      const kids = Array.isArray(node.children) ? node.children.flat(Infinity) : []
      for (const child of kids) {
        const found = findNode(child, pred)
        if (found) return found
      }
      return null
    }

    // Initially closed -> unmounted.
    assert.equal(renderAll(), null)

    // Open a dangerous confirm dialog.
    const decisionPromise = api.confirmAction({
      title: '移入回收站',
      message: '确定删除 test.txt？',
      confirmLabel: '删除',
      danger: true
    })
    let tree = renderAll()
    assert.ok(tree, 'dialog mounts immediately on open')
    await new Promise((r) => setTimeout(r, 15))
    tree = renderAll()
    const backdrop = findNode(tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('tether-dialog-backdrop'))
    const panel = findNode(tree, (n) => n.props?.role === 'dialog')
    const confirmBtn = findNode(tree, (n) => n.type === 'button' && n.props?.['data-variant'] === 'destructive')
    assert.ok(backdrop)
    assert.equal(backdrop.props['data-state'], 'open')
    assert.equal(panel.props['aria-modal'], 'true')
    assert.equal(panel.props.style.borderRadius, 16)
    assert.match(panel.props.style.transition, /180ms/)
    assert.equal(confirmBtn.props.style.borderRadius, 6)
    assert.match(confirmBtn.props.className, /tether-dialog-btn-danger/)

    // Escape key cancels in capture phase and stops propagation.
    let stopped = false
    for (const fn of listeners.get('keydown:1') || []) {
      fn({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true } })
    }
    assert.equal(stopped, true)
    assert.equal(await decisionPromise, false)

    // Immediately after closing, dialog MUST remain mounted for 140ms exit transition.
    tree = renderAll()
    assert.ok(tree, 'dialog stays mounted during 140ms exit animation')
    const closingPanel = findNode(tree, (n) => n.props?.role === 'dialog')
    assert.equal(closingPanel.props['data-state'], 'closed')
    assert.match(closingPanel.props.style.transition, /140ms/)

    // After 140ms elapses, exit timer clears mounted state.
    await new Promise((r) => setTimeout(r, 175))
    tree = renderAll()
    assert.equal(tree, null, 'dialog unmounts after 140ms exit delay')

    // Confirm path resolves true, and reduced motion skips exit wait.
    reducedMotion = true
    assert.equal(overlayMotionDuration(DIALOG_TOKENS.exit), 0)
    const okPromise = api.confirmAction({ title: '确认继续', message: '继续？' })
    tree = renderAll()
    const okBtn = findNode(tree, (n) => n.type === 'button' && n.props?.['data-variant'] === 'primary')
    okBtn.props.onClick()
    assert.equal(await okPromise, true)
    renderAll()
    tree = renderAll()
    assert.equal(tree, null, 'reduced motion unmounts immediately without 140ms wait')
    for (const h of hooks) h?.cleanup?.()
  } finally {
    globalThis.window = prevWindow
  }
})
