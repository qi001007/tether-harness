import { FEEDBACK_DURATIONS, MOTION_TOKENS } from './design-tokens.js'
import { createUiOverlays, UI_OVERLAY_MOTION_CSS } from './ui-overlays.js'

async function copyText(text) {
  const value = String(text || '')
  if (!value) return false
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch (_) { /* fall through */ }
  try {
    const area = document.createElement('textarea')
    area.value = value
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch (_) { return false }
}

function parentOf(path) {
  const clean = String(path || '').replace(/[\\/]+$/, '')
  if (!clean) return ''
  if (/^[A-Za-z]:$/.test(clean)) return clean + '\\'
  const slash = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'))
  if (slash < 0) return ''
  if (slash === 0 && clean.startsWith('/')) return '/'
  const parent = clean.slice(0, slash)
  return /^[A-Za-z]:$/.test(parent) ? parent + '\\' : parent
}

function crumbsFor(path, root) {
  const value = String(path || '').replace(/[\\/]+$/, '')
  if (!value) return []
  const base = String(root || '').replace(/[\\/]+$/, '')
  if (!base || !value.toLowerCase().startsWith(base.toLowerCase())) {
    const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'))
    return [{ label: index >= 0 ? value.slice(index + 1) || value : value, path: value }]
  }
  const separator = value.includes('\\') ? '\\' : '/'
  const baseLabelIndex = Math.max(base.lastIndexOf('\\'), base.lastIndexOf('/'))
  const out = [{ label: base.slice(baseLabelIndex + 1) || base, path: base }]
  let current = base
  for (const part of value.slice(base.length).replace(/^[\\/]+/, '').split(/[\\/]+/).filter(Boolean)) {
    current = current.replace(/[\\/]+$/, '') + separator + part
    out.push({ label: part, path: current })
  }
  return out
}

const treePaneWidths = new Map()
const TREE_PANE_MIN = 120
const TREE_PANE_LIST_RESERVE = 180
export const SIDEBAR_COMPACT_THRESHOLD = 188

export function formatRootGroupTitle(label, deviceName, sidebarWidth) {
  if (!deviceName) return label
  if (Number.isFinite(sidebarWidth) && sidebarWidth > 0 && sidebarWidth < SIDEBAR_COMPACT_THRESHOLD) {
    return label
  }
  return label + ' · ' + deviceName
}

function clampTreePaneWidth(value, hostWidth, fallback) {
  const width = Number.isFinite(value) ? value : fallback
  const max = Math.max(TREE_PANE_MIN, (Number(hostWidth) || 0) - TREE_PANE_LIST_RESERVE)
  return Math.round(Math.min(max, Math.max(TREE_PANE_MIN, width)))
}

function sortEntries(entries, sort) {
  const key = sort && ['name', 'mtime', 'size'].includes(sort.key) ? sort.key : 'name'
  const direction = sort && sort.dir === 'desc' ? -1 : 1
  return [...(entries || [])].sort((left, right) => {
    if (left.dir !== right.dir) return left.dir ? -1 : 1
    let a
    let b
    if (key === 'size') { a = Number(left.size || 0); b = Number(right.size || 0) }
    else if (key === 'mtime') { a = Number(left.mtime || 0); b = Number(right.mtime || 0) }
    else { a = String(left.name || '').toLowerCase(); b = String(right.name || '').toLowerCase() }
    if (a < b) return -direction
    if (a > b) return direction
    return 0
  })
}

export function TargetFileExplorer({
  React, colors, roots = [], rootPath = '', path = '', entries = null,
  loading = false, error = '', selectedPath = '', disabled = false,
  onRoot, onPath, onSelect, onOpen, onRefresh,
  singleClickOpens = false, editablePath = false, pathLabel = '路径',
  fileIcon, formatTime = () => '', formatSize = () => '',
  emptyText = '空文件夹', placeholder = '从左侧选择工作区或磁盘',
  searchPlaceholder = '搜索当前目录',
  sort = { key: 'name', dir: 'asc' }, onSort, search = '', onSearch = () => {},
  treeChildren = null, expanded = {}, onToggleTree, layoutKey = 'default',
  compact = false, selectionMode = 'single', selectedPaths = [], onSelectionChange,
  onContextMenu, onTreeContextMenu, onBlankContextMenu, onDragItem, onRowPointerDown, onDismissError, deviceName = ''
}) {
  const ReactRuntime = React
  const h = ReactRuntime.createElement
  const { TetherMenu } = ReactRuntime.useMemo(() => createUiOverlays(ReactRuntime, {
    createPortal: typeof globalThis !== 'undefined' && typeof globalThis.__tetherCreatePortal === 'function'
      ? globalThis.__tetherCreatePortal
      : (typeof globalThis !== 'undefined' && globalThis.ReactDOM && typeof globalThis.ReactDOM.createPortal === 'function'
        ? globalThis.ReactDOM.createPortal
        : null)
  }), [ReactRuntime])
  const C = colors || {}
  // No per-file size ceiling here: the explorer only browses/selections paths,
  // and every consumer (DSH attachments, agent workspace picks) accepts any
  // file size, so rows are never disabled or greyed by size.
  const [innerMenu, setInnerMenu] = React.useState(null)
  const [dismissedError, setDismissedError] = React.useState('')
  const dismissErrorRef = React.useRef(onDismissError)
  dismissErrorRef.current = onDismissError
  const [band, setBand] = React.useState(null)
  const defaultTreeWidth = compact ? 148 : 224
  const treeWidth = treePaneWidths.has(layoutKey) ? treePaneWidths.get(layoutKey) : defaultTreeWidth
  const treePaneRef = React.useRef(null)
  const [compactSidebarHeader, setCompactSidebarHeader] = React.useState(() => treeWidth < SIDEBAR_COMPACT_THRESHOLD)
  const [draggingTreeSplit, setDraggingTreeSplit] = React.useState(false)
  React.useEffect(() => {
    setCompactSidebarHeader(treeWidth < SIDEBAR_COMPACT_THRESHOLD)
    const node = treePaneRef.current
    if (!node) return undefined
    const syncCompact = (nextWidth) => {
      const rounded = Math.round(nextWidth)
      if (rounded > 0) {
        const nextCompact = rounded < SIDEBAR_COMPACT_THRESHOLD
        setCompactSidebarHeader((prev) => (prev === nextCompact ? prev : nextCompact))
      }
    }
    if (typeof node.getBoundingClientRect === 'function') {
      const rect = node.getBoundingClientRect()
      if (rect && rect.width > 0) syncCompact(rect.width)
    }
    if (typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect ? entry.contentRect.width : node.getBoundingClientRect().width
        syncCompact(w)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [layoutKey, treeWidth])
  const dismissError = () => {
    setDismissedError(error)
    if (dismissErrorRef.current) dismissErrorRef.current()
  }
  React.useEffect(() => { setDismissedError('') }, [error, path])
  React.useEffect(() => {
    if (!error || loading || dismissedError === error || (entries === null && !path)) return undefined
    const timer = setTimeout(dismissError, FEEDBACK_DURATIONS.error)
    return () => clearTimeout(timer)
  }, [error, loading, path, dismissedError])
  const openInnerMenu = (event, item) => {
    event.preventDefault()
    event.stopPropagation()
    setInnerMenu({ x: event.clientX, y: event.clientY, item: item || null })
  }
  const beginBand = (event) => {
    if (disabled || selectionMode !== 'multiple' || !onSelectionChange) return
    if (event.button !== 0) return
    const target = event.target
    if (target && target.closest && target.closest('[data-row-path]')) return
    if (target && target.closest && target.closest('button, input, select, textarea')) return
    const host = event.currentTarget
    const keep = !!(event.ctrlKey || event.metaKey)
    const base = keep ? [...(selectedPaths || [])] : []
    const startX = event.clientX
    const startY = event.clientY
    let moved = false
    const move = (moveEvent) => {
      const dx = moveEvent.clientX - startX
      const dy = moveEvent.clientY - startY
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true
      const rect = {
        left: Math.min(startX, moveEvent.clientX), top: Math.min(startY, moveEvent.clientY),
        right: Math.max(startX, moveEvent.clientX), bottom: Math.max(startY, moveEvent.clientY)
      }
      setBand(rect)
      const hits = []
      host.querySelectorAll('[data-row-path]').forEach((element) => {
        const box = element.getBoundingClientRect()
        if (box.right >= rect.left && box.left <= rect.right && box.bottom >= rect.top && box.top <= rect.bottom) {
          hits.push(element.getAttribute('data-row-path'))
        }
      })
      onSelectionChange([...new Set([...base, ...hits])])
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setBand(null)
      if (!moved && !keep) { if (onSelect) onSelect(null); onSelectionChange([]) }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const workspaces = roots.filter((item) => (item.kind || 'workspace') === 'workspace')
  const drives = roots.filter((item) => item.kind === 'drive')
  const crumbs = crumbsFor(path, rootPath)
  const up = parentOf(path)
  const term = search.trim().toLowerCase()
  const visible = sortEntries(entries, sort)
    .filter((item) => !term || String(item.name || '').toLowerCase().includes(term))
  const sortHeader = (key, label, align) => h('button', {
    type: 'button', title: '按' + label + '排序', 'aria-label': '按' + label + '排序',
    'data-sort': sort.key === key ? sort.dir : undefined,
    onClick: () => {
      if (onSort) onSort(sort.key === key
        ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' })
    },
    className: 'tether-hover',
    style: {
      display: 'flex', alignItems: 'center', gap: 3,
      justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
      minWidth: 0, height: 22, padding: '0 4px', margin: '0 -4px', border: 0,
      borderRadius: 6, background: 'transparent',
      color: sort.key === key ? C.ink : C.mute, fontSize: 11, cursor: 'pointer'
    }
  }, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
    sort.key === key ? h('span', { 'aria-hidden': true, style: { fontSize: 9 } }, sort.dir === 'asc' ? '▲' : '▼') : null)
  const chevron = (open) => h('svg', {
    width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    className: 'tether-tree-chevron', style: { transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }
  }, h('path', { d: 'm9 18 6-6-6-6' }))
  const treeRow = (item, group, depth = 0, parentPath = '') => {
    const key = group + ':' + item.path
    const children = treeChildren && treeChildren[item.path]
    const isOpen = !!(expanded && expanded[item.path])
    const openRow = () => {
      if (disabled) return
      if (!item.dir) { if (onOpen) onOpen(item); return }
      if (onToggleTree) onToggleTree(item)
      if (depth === 0 && onRoot) onRoot(item.path, { fromTree: true })
      else if (onPath) onPath(item.path, { fromTree: true })
    }
    return h(ReactRuntime.Fragment, { key },
      h('div', { style: { display: 'flex', alignItems: 'center', minWidth: 0, paddingLeft: depth * 14, whiteSpace: 'nowrap', overflow: 'hidden', contain: 'layout style' } },
        h('button', {
          type: 'button', title: item.path, disabled,
          'aria-expanded': item.dir ? isOpen : undefined,
          onClick: openRow,
          onContextMenu: onTreeContextMenu && ((event) => {
            if (disabled) return
            event.preventDefault()
            event.stopPropagation()
            onTreeContextMenu(item, event, parentPath)
          }),
          className: 'tether-hover',
          style: {
            display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: '1 1 auto',
            height: 26, lineHeight: '26px', padding: '0 6px', border: 0, borderRadius: 6,
            background: path === item.path ? (C.hover || C.soft) : 'transparent', color: C.ink,
            font: 'inherit', fontSize: 13, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden',
            contain: 'layout style', cursor: disabled ? 'default' : 'pointer'
          }
        },
          h('span', {
            'aria-hidden': true,
            style: { width: 18, height: 18, flex: '0 0 auto', display: 'grid', placeItems: 'center', color: C.mute }
          }, item.dir ? chevron(isOpen) : null),
          fileIcon ? fileIcon(item) : null,
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } },
            item.name))),
      isOpen && children ? children.map((child) => treeRow(child, group, depth + 1, item.path)) : null)
  }
  const rootGroup = (label, items, empty) => {
    const groupTitle = formatRootGroupTitle(
      label,
      deviceName,
      compactSidebarHeader ? SIDEBAR_COMPACT_THRESHOLD - 1 : SIDEBAR_COMPACT_THRESHOLD
    )
    const fullTitle = deviceName ? label + ' · ' + deviceName : label
    return h('div', { key: label, style: { marginBottom: 10, contain: 'layout style' } },
      h('div', {
        title: fullTitle,
        style: {
          height: 24,
          padding: '0 8px',
          color: C.mute,
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: 0.2,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          display: 'flex',
          alignItems: 'center',
          minWidth: 0
        }
      }, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } }, groupTitle)),
      items.length ? items.map((item) => treeRow(item, label))
        : h('div', { style: { padding: '2px 8px 6px', color: C.mute, fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, empty))
  }
  const iconButton = (icon, label, onClick, disabled) => h('button', {
    type: 'button', title: label, 'aria-label': label, disabled,
    onClick: () => { if (!disabled && onClick) onClick() },
    className: 'tether-hover',
    style: {
      width: 26, height: 26, flex: '0 0 auto', display: 'grid', placeItems: 'center',
      border: 0, borderRadius: 6, background: 'transparent', color: C.sub,
      cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1
    }
  }, h('svg', {
    width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
  }, icon === 'up'
    ? h('path', { d: 'M8 12.5V3.5M4.2 7.3 8 3.5l3.8 3.8' })
    : [h('path', { key: 'a', d: 'M12.6 7.2A4.7 4.7 0 1 0 11.2 11.6' }),
      h('path', { key: 'b', d: 'M12.8 3.2v3.7h-3.7' })]))
  const activate = (item, double) => {
    if (disabled || !item) return
    if (double) { if (!singleClickOpens && onOpen) onOpen(item); return }
    if (onSelect) onSelect(item)
    if (singleClickOpens && onOpen) onOpen(item)
  }
  const row = (item) => {
    const selected = selectionMode === 'multiple'
      ? (selectedPaths || []).includes(item.path)
      : selectedPath === item.path
    return h('button', {
      key: item.path, type: 'button', title: item.path, disabled,
      'data-row-path': item.path,
      draggable: !!onDragItem,
      onDragStart: (event) => { if (onDragItem) onDragItem(event, item) },
      onPointerDown: (event) => { if (onRowPointerDown) onRowPointerDown(event, item) },
      onContextMenu: (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (onContextMenu) onContextMenu(item, event)
        else openInnerMenu(event, item)
      },
      onClick: (event) => {
        if (selectionMode === 'multiple' && onSelectionChange) {
          const current = selectedPaths || []
          if (event && (event.ctrlKey || event.metaKey)) {
            onSelectionChange(current.includes(item.path)
              ? current.filter((path) => path !== item.path)
              : [...current, item.path])
          } else {
            onSelectionChange([item.path])
          }
          if (onSelect) onSelect(item)
          return
        }
        activate(item, false)
      },
      onDoubleClick: () => activate(item, true),
      className: 'tether-hover',
      style: {
        display: 'grid', gridTemplateColumns: compact ? 'minmax(0,1fr) 84px' : 'minmax(0,1fr) 132px 84px', gap: 8,
        alignItems: 'center', width: '100%', height: compact ? 28 : 32, padding: '0 12px',
        border: 0, borderRadius: 6,
        background: selected ? (C.soft || 'transparent') : 'transparent',
        color: C.ink, font: 'inherit', fontSize: compact ? 12.5 : 13, textAlign: 'left',
        cursor: disabled ? 'default' : 'pointer',
        userSelect: 'none'
      }
    },
      h('span', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
        h('span', { style: { width: 16, height: 16, display: 'grid', placeItems: 'center', flex: '0 0 auto' } },
          fileIcon ? fileIcon(item) : null),
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
          item.name)),
      compact ? null : h('span', { style: { color: C.mute, fontSize: 11, whiteSpace: 'nowrap' } }, formatTime(item.mtime)),
      h('span', { style: { color: C.mute, fontSize: 11, textAlign: 'right' } }, item.dir ? '' : formatSize(Number(item.size))))
  }
  let body
  if (!path) {
    body = h('div', { style: { flex: '1 1 auto', display: 'grid', placeItems: 'center', color: C.mute, fontSize: 12, padding: 24, textAlign: 'center' } },
      error ? h('span', { role: 'alert', style: { color: C.red || C.danger } }, error) : placeholder)
  } else if (entries === null) {
    body = loading
      ? h('div', { style: { flex: '1 1 auto' } })
      : h('div', { style: { flex: '1 1 auto', display: 'grid', placeItems: 'center', color: C.mute, fontSize: 12, padding: 24, textAlign: 'center' } },
        '目录暂不可用')
  } else if (!visible.length) {
    body = h('div', { style: { flex: '1 1 auto', display: 'grid', placeItems: 'center', alignContent: 'center', gap: 8, color: C.mute, fontSize: 12, padding: 24, textAlign: 'center' } },
      h('span', null, term ? '未找到匹配 “' + search.trim() + '” 的项目' : emptyText),
      term ? h('button', {
        type: 'button', onClick: () => onSearch(''), className: 'tether-hover',
        style: { border: 0, borderRadius: 6, padding: '4px 10px', background: C.soft, color: C.ink, fontSize: 12, cursor: 'pointer' }
      }, '清除搜索') : null)
  } else {
    const activePath = selectedPath || ((selectedPaths && selectedPaths.length) ? selectedPaths[selectedPaths.length - 1] : '')
    const handleListKeyDown = (event) => {
      if (disabled || event.altKey || event.ctrlKey || event.metaKey) return
      const tag = event.target && event.target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (event.key === 'F5') {
        if (path && onRefresh) { event.preventDefault(); onRefresh(path) }
        return
      }
      if (!visible.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const idx = visible.findIndex((item) => item.path === activePath)
        const nextIdx = event.key === 'ArrowDown'
          ? (idx < 0 ? 0 : Math.min(visible.length - 1, idx + 1))
          : (idx <= 0 ? 0 : idx - 1)
        const nextItem = visible[nextIdx]
        if (!nextItem) return
        if (selectionMode === 'multiple' && onSelectionChange) onSelectionChange([nextItem.path])
        if (onSelect) onSelect(nextItem)
        const host = event.currentTarget
        const rows = host && host.querySelectorAll ? Array.from(host.querySelectorAll('[data-row-path]')) : []
        const rowEl = rows.find((el) => el.getAttribute('data-row-path') === nextItem.path)
        if (rowEl && typeof rowEl.scrollIntoView === 'function') rowEl.scrollIntoView({ block: 'nearest' })
        return
      }
      if (event.key === 'Enter') {
        const current = visible.find((item) => item.path === activePath)
        if (current && onOpen) { event.preventDefault(); onOpen(current) }
      }
    }
    body = h('div', {
      tabIndex: 0,
      onKeyDown: handleListKeyDown,
      style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '0 8px 18px', userSelect: 'none', outline: 'none' },
      onPointerDown: beginBand,
      onContextMenu: (event) => {
        const target = event.target
        if (target && target.closest && target.closest('[data-row-path]')) return
        if (onBlankContextMenu) { event.preventDefault(); event.stopPropagation(); onBlankContextMenu(event) }
        else if (!onContextMenu) openInnerMenu(event, null)
      }
    },
      h('div', {
        style: {
          display: 'grid', gridTemplateColumns: compact ? 'minmax(0,1fr) 84px' : 'minmax(0,1fr) 132px 84px', gap: 8,
          alignItems: 'center', height: 28, padding: '0 12px', color: C.mute, fontSize: 11, flex: '0 0 auto'
        }
      }, sortHeader('name', '名称'), compact ? null : sortHeader('mtime', '修改日期'),
        sortHeader('size', '大小', 'right')),
      visible.map((item) => row(item)))
  }
  const loadingOverlay = loading ? h('div', {
    className: 'tether-dir-loading', role: 'status', 'aria-live': 'polite', 'aria-label': '正在加载目录',
    style: {
      position: 'absolute', inset: 0, zIndex: 4, display: 'grid', placeItems: 'center',
      background: 'color-mix(in srgb, ' + (C.bg || '#ffffff') + ' 78%, transparent)',
      color: C.mute || '#667085'
    }
  },
    h('span', { className: 'tether-dir-loading-spinner', style: { width: 20, height: 20, display: 'grid', placeItems: 'center' } },
      h('svg', {
        width: 18, height: 18, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
      },
        h('g', null,
          h('animateTransform', { attributeName: 'transform', type: 'rotate', from: '0 8 8', to: '360 8 8', dur: '0.8s', repeatCount: 'indefinite' }),
          h('path', { d: 'M13 8a5 5 0 1 1-1.5-3.56' }), h('path', { d: 'M13.2 2.3v3.1h-3.1' }))))
  ) : null
  const errorToast = error && dismissedError !== error && !loading && (entries !== null || !!path) ? h('div', {
    role: 'alert',
    className: 'tether-feedback-card',
    style: {
      position: 'absolute', right: 12, bottom: 12, zIndex: 5,
      width: 'min(380px, calc(100% - 24px))', boxSizing: 'border-box',
      display: 'flex', alignItems: 'flex-start', gap: 8,
      padding: 12, borderRadius: 10, background: C.bg, color: C.red || C.danger,
      border: '1px solid var(--tether-glass-border, rgba(148, 163, 184, 0.20))',
      boxShadow: '0 12px 32px rgba(16,24,40,.18), 0 2px 8px rgba(16,24,40,.10)', fontSize: 12,
      animation: 'tether-feedback-card-enter ' + MOTION_TOKENS.normal + ' var(--tether-ease, ' + MOTION_TOKENS.ease + ') both'
    }
  },
    h('span', { style: { flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' } }, error),
    path && onRefresh ? h('button', {
      type: 'button', onClick: () => onRefresh(path), className: 'tether-hover',
      style: { border: 0, borderRadius: 6, padding: '4px 8px', background: C.soft, color: C.ink, fontSize: 11.5, cursor: 'pointer', flex: '0 0 auto' }
    }, '重试') : null,
    h('button', {
      type: 'button', title: '关闭', 'aria-label': '关闭', onClick: dismissError, className: 'tether-hover',
      style: { width: 22, height: 22, flex: '0 0 auto', border: 0, borderRadius: 6, background: 'transparent', color: C.mute, fontSize: 15, lineHeight: '22px', padding: 0, cursor: 'pointer' }
    }, '×')
  ) : null
  const resizeTreePane = (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    const pane = handle.parentElement
    const row = pane && pane.parentElement
    if (!pane || !row) return
    const startX = event.clientX
    const startWidth = pane.getBoundingClientRect().width
    handle.setAttribute('data-active', 'true')
    setDraggingTreeSplit(true)
    pane.style.transition = 'none'
    const previousCursor = document.body.style.cursor
    const previousSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    let rafId = 0
    let pendingX = startX
    const apply = () => {
      rafId = 0
      const next = clampTreePaneWidth(startWidth + pendingX - startX, row.getBoundingClientRect().width, defaultTreeWidth)
      pane.style.width = next + 'px'
      pane.style.flexBasis = next + 'px'
      treePaneWidths.set(layoutKey, next)
      const nextCompact = next < SIDEBAR_COMPACT_THRESHOLD
      setCompactSidebarHeader((prev) => (prev === nextCompact ? prev : nextCompact))
    }
    const move = (ev) => {
      pendingX = ev.clientX
      if (!rafId) rafId = requestAnimationFrame(apply)
    }
    const stop = () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; apply() }
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      handle.removeAttribute('data-active')
      setDraggingTreeSplit(false)
      pane.style.transition = ''
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousSelect
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }
  const resetTreePane = (event) => {
    event.preventDefault()
    event.stopPropagation()
    treePaneWidths.delete(layoutKey)
    const pane = event.currentTarget.parentElement
    if (!pane) return
    const motion = MOTION_TOKENS.fast + ' ' + MOTION_TOKENS.ease
    pane.style.transition = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'none'
      : 'width ' + motion + ', flex-basis ' + motion
    pane.style.width = defaultTreeWidth + 'px'
    pane.style.flexBasis = defaultTreeWidth + 'px'
    setCompactSidebarHeader(defaultTreeWidth < SIDEBAR_COMPACT_THRESHOLD)
    setTimeout(() => {
      if (pane.style.transition !== 'none') pane.style.transition = ''
    }, Number.parseFloat(MOTION_TOKENS.fast))
  }
  return h(ReactRuntime.Fragment, null,
    h('style', null, UI_OVERLAY_MOTION_CSS + `
      .tether-tree-chevron { transition: transform ${MOTION_TOKENS.fast} ${MOTION_TOKENS.ease}; }
      .tether-tree-split.tether-side-split::after { content: none; }
      .tether-tree-split > span { opacity: .24; transition: opacity ${MOTION_TOKENS.fast} ${MOTION_TOKENS.ease}; }
      .tether-tree-split:hover > span, .tether-tree-split[data-active="true"] > span { opacity: .72; }
      .tether-search-box {
        border: 1px solid var(--dsw-alias-border-l2, rgba(9, 30, 66, 0.14));
        transition: border-color ${MOTION_TOKENS.fast} ${MOTION_TOKENS.ease}, box-shadow ${MOTION_TOKENS.fast} ${MOTION_TOKENS.ease};
      }
      .tether-search-box:focus-within {
        border-color: var(--dsw-alias-state-business-primary, #1570ef);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary, #1570ef) 16%, transparent);
      }
      @media (prefers-reduced-motion: reduce) {
        .tether-tree-chevron, .tether-tree-split > span, .tether-search-box { transition: none; }
      }
    `),
    h('div', { style: { display: 'flex', flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden' } },
    h('div', {
      ref: treePaneRef,
      style: {
        position: 'relative', width: treeWidth, flex: '0 0 ' + treeWidth + 'px', alignSelf: 'stretch',
        minWidth: TREE_PANE_MIN, maxWidth: 'calc(100% - ' + TREE_PANE_LIST_RESERVE + 'px)',
        overflow: 'hidden', contain: 'layout style', borderRadius: 10, background: C.soft,
        ...(draggingTreeSplit ? { transition: 'none' } : {})
      }
    },
      h('div', {
        className: 'tether-scroll',
        style: {
          position: 'absolute', inset: 0, overflowX: 'hidden', overflowY: 'auto', padding: '6px 8px'
        }
      }, rootGroup('工作区', workspaces, '未发现工作区'), rootGroup('此电脑', drives, '未发现磁盘')),
      h('div', {
        className: 'tether-resizer tether-side-split tether-tree-split', role: 'separator', 'aria-orientation': 'vertical',
        title: '拖动调整目录树宽度，双击复位', 'aria-label': '调整目录树宽度',
        onPointerDown: resizeTreePane, onDoubleClick: resetTreePane,
        style: { position: 'absolute', top: 0, right: 0, width: 9, height: '100%', display: 'grid', placeItems: 'center', cursor: 'col-resize', zIndex: 3, touchAction: 'none', color: C.mute }
      }, h('span', { 'aria-hidden': true, style: { width: 2, height: 32, borderRadius: 999, background: 'currentColor', pointerEvents: 'none' } }))),
    h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 160, minHeight: 0, background: C.bg, borderRadius: 10, overflow: 'hidden', contain: 'layout style' } },
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, height: 46, padding: '0 14px',
          flex: '0 0 auto', minWidth: 0
        }
      },
        iconButton('up', '上一级', () => { if (up && onPath) onPath(up) }, disabled || !up),
        h('div', {
          className: 'tether-breadcrumbs',
          style: { display: 'flex', alignItems: 'center', gap: 1, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', height: 28 }
        },
          crumbs.length ? crumbs.map((segment, index) => h(ReactRuntime.Fragment, { key: segment.path },
            index ? h('span', { style: { color: C.mute, fontSize: 10, flex: '0 0 auto' } }, '›') : null,
            h('button', {
              type: 'button', title: segment.path, disabled,
              onClick: () => { if (!disabled && onPath) onPath(segment.path) },
              className: 'tether-hover',
              style: {
                border: 0, background: 'transparent', borderRadius: 6, padding: '3px 5px',
                fontSize: 12, lineHeight: '18px', color: index === crumbs.length - 1 ? C.ink : C.sub,
                cursor: disabled ? 'default' : 'pointer', whiteSpace: 'nowrap',
                overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 190
              }
            }, segment.label)))
            : h('span', { style: { color: C.sub, fontSize: 12 } }, placeholder)),
        editablePath ? h('input', {
          key: path, defaultValue: path || '', spellCheck: false, 'aria-label': pathLabel,
          onKeyDown: (event) => {
            if (event.key === 'Enter' && event.currentTarget.value.trim() && onPath) {
              onPath(event.currentTarget.value.trim())
            }
          },
          style: {
            height: 28, boxSizing: 'border-box', border: 0, borderRadius: 6,
            background: C.soft, color: C.ink, fontSize: 12, padding: '0 8px',
            outline: 'none', flex: '0 0 220px', minWidth: 100, fontFamily: 'Consolas, monospace'
          }
        }) : null,
        !compact && path && entries !== null ? h('div', {
          className: 'tether-search-box',
          style: {
            display: 'flex', alignItems: 'center', gap: 6, flex: '0 1 200px',
            minWidth: 120, height: 28, boxSizing: 'border-box',
            padding: '0 6px 0 8px', borderRadius: 6, background: C.soft, color: C.mute
          }
        },
          h('svg', {
            width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
            style: { flex: '0 0 auto' }
          }, h('path', { d: 'M19 11a8 8 0 1 0-16 0 8 8 0 0 0 16 0Zm-2.3 5.7L21 21' })),
          h('input', {
            value: search, placeholder: searchPlaceholder, 'aria-label': searchPlaceholder, spellCheck: false,
            onChange: (event) => onSearch(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Escape') { onSearch(''); event.currentTarget.blur() } },
            style: {
              flex: '1 1 auto', minWidth: 0, height: 22, padding: 0, border: 0,
              background: 'transparent', color: C.ink, fontSize: 12.5, outline: 'none'
            }
          }),
          search ? h('button', {
            type: 'button', title: '清除搜索', 'aria-label': '清除搜索',
            onClick: () => onSearch(''), className: 'tether-hover',
            style: {
              width: 18, height: 18, flex: '0 0 auto', display: 'grid', placeItems: 'center',
              border: 0, borderRadius: 4, background: 'transparent', color: C.mute,
              fontSize: 13, lineHeight: '14px', padding: 0, cursor: 'pointer'
            }
          }, '×') : null) : null,
        iconButton('refresh', '刷新', () => { if (path && onRefresh) onRefresh(path) }, disabled || !path)),
      h('div', {
        style: { position: 'relative', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0 }
      },
        body,
        loadingOverlay,
        errorToast))),
    band ? h('div', {
      style: {
        position: 'fixed', left: band.left, top: band.top,
        width: Math.max(0, band.right - band.left), height: Math.max(0, band.bottom - band.top),
        border: '1px solid ' + (C.blue || '#1677ff'),
        background: 'color-mix(in srgb, ' + (C.blue || '#1677ff') + ' 12%, transparent)',
        borderRadius: 3, pointerEvents: 'none', zIndex: 2147482000
      }
    }) : null,
    h(TetherMenu, {
      menu: innerMenu,
      onClose: () => setInnerMenu(null),
      label: '资源操作'
    }, (menu) => (menu.item
      ? [['复制路径', () => copyText(menu.item.path)], ['刷新', () => { if (path && onRefresh) onRefresh(path) }]]
      : [['复制当前路径', () => copyText(path)], ['刷新', () => { if (path && onRefresh) onRefresh(path) }]]
    ).map(([itemLabel, action]) => h('button', {
      key: itemLabel, type: 'button', role: 'menuitem',
      onClick: () => { setInnerMenu(null); action() },
      className: 'tether-hover',
      style: {
        display: 'block', width: '100%', padding: '6px 10px', border: 0, borderRadius: 6,
        background: 'transparent', color: C.ink, fontSize: 12, textAlign: 'left', cursor: 'pointer'
      }
    }, itemLabel))))
}
