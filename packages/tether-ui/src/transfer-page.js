import { newTransferId, transferCrocViaHub, transferFile, transferFileCroc, transferNativeJob } from './transfer.js'
import { TargetFileExplorer } from './target-file-explorer.js'
import { invalidateDirectory, loadDirectory } from './file-cache.js'
import { createUiControls } from './ui-controls.js'
import { createUiOverlays } from './ui-overlays.js'
import { ICON_METRICS, MOTION_TOKENS, RADIUS_SCALE, SPACING_SCALE, TYPOGRAPHY_SCALE } from './design-tokens.js'

const TRANSFER_UI = {
  space1: typeof SPACING_SCALE !== 'undefined' ? SPACING_SCALE[1] : 4,
  space2: typeof SPACING_SCALE !== 'undefined' ? SPACING_SCALE[2] : 8,
  space3: typeof SPACING_SCALE !== 'undefined' ? SPACING_SCALE[3] : 12,
  space4: typeof SPACING_SCALE !== 'undefined' ? SPACING_SCALE[4] : 16,
  radiusSm: typeof RADIUS_SCALE !== 'undefined' ? RADIUS_SCALE.sm : 6,
  radiusMd: typeof RADIUS_SCALE !== 'undefined' ? RADIUS_SCALE.md : 10,
  radiusLg: typeof RADIUS_SCALE !== 'undefined' ? RADIUS_SCALE.lg : 16,
  radiusPill: typeof RADIUS_SCALE !== 'undefined' ? RADIUS_SCALE.pill : 999,
  fontXs: typeof TYPOGRAPHY_SCALE !== 'undefined' ? TYPOGRAPHY_SCALE.xs : '11px',
  fontSm: typeof TYPOGRAPHY_SCALE !== 'undefined' ? TYPOGRAPHY_SCALE.sm : '12.5px',
  titleLg: typeof TYPOGRAPHY_SCALE !== 'undefined' ? TYPOGRAPHY_SCALE.titleLg : '18px',
  iconControl: typeof ICON_METRICS !== 'undefined' ? ICON_METRICS.sizes.control : 15,
  ease: typeof MOTION_TOKENS !== 'undefined' ? MOTION_TOKENS.ease : 'cubic-bezier(0.22, 1, 0.36, 1)'
}

const NATIVE_TRANSFER_MAX_ITEMS = 1024 // Matches the Controller's request limit.
const CROC_ROUTE_PREFERENCE_MS = 120_000
const CROC_LARGE_UPLOAD_BYTES = 32 * 1024 * 1024

function separator(path) {
  return String(path || '').includes('\\') ? '\\' : '/'
}

function joinPath(base, name) {
  if (!base) return name
  return String(base).replace(/[\\/]+$/, '') + separator(base) + name
}

export function selectNativeCopyBatch({ items, target, cut }) {
  if (cut || !items.length || items.length > NATIVE_TRANSFER_MAX_ITEMS) return null
  const first = items[0]
  const path = first.path.slice(0, first.path.length - first.name.length)
  if (!path || items.some((item) => item.dir || item.path !== path + item.name)) return null

  const windowsTarget = /^[A-Za-z]:[/\\]|^\\\\/.test(target.path)
  const nameKey = (name) => windowsTarget ? name.toLowerCase() : name
  const names = items.map((item) => item.name)
  const keys = new Set(names.map(nameKey))
  if (keys.size !== names.length || target.entries.some((entry) => keys.has(nameKey(entry.name)))) return null
  return { path, names }
}

export function hasNativeTransferEdge(result, sourceDevice, targetDevice) {
  return Array.isArray(result?.edges) && result.edges.some((edge) => {
    if (edge?.mode !== 'native') return false
    const from = edge.from ?? edge.from_device
    const to = edge.to ?? edge.to_device
    return (from === sourceDevice && to === targetDevice) || (from === targetDevice && to === sourceDevice)
  })
}

export function hasDirectLanRoute(source, target) {
  const direct = (caps) => Boolean(caps) && (
    caps.direct === true || caps.lan === true || caps.same_lan === true || caps.low_latency === true ||
    caps.direct?.available === true || caps.mesh?.p2p === true || caps.mesh?.direct === true
  )
  return direct(source?.capabilities) || direct(target?.capabilities)
}

export function isCrocUploadCandidate(source, target, bytes) {
  if (!(bytes >= CROC_LARGE_UPLOAD_BYTES)) return false
  if (!source?.online || !target?.online) return false
  if (hasDirectLanRoute(source, target)) return false
  const from = source.capabilities
  const to = target.capabilities
  return from?.os === 'Windows' && from.app_installed === true &&
    to?.os === 'Linux' && to.app_installed === false &&
    [from, to].every((caps) => caps.croc?.available === true && caps.croc?.relay === true)
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return ''
  if (value < 1024) return value + ' B'
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB'
  if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB'
  return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
}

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

function isTextInput(target) {
  if (!target) return false
  const tag = String(target.tagName || '').toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true
}

function uniqueName(destination, names) {
  const value = String(destination || '')
  const slash = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'))
  const dir = slash >= 0 ? value.slice(0, slash + 1) : ''
  const file = slash >= 0 ? value.slice(slash + 1) : value
  const dot = file.lastIndexOf('.')
  const stem = dot > 0 ? file.slice(0, dot) : file
  const ext = dot > 0 ? file.slice(dot) : ''
  const taken = new Set((names || []).map((name) => String(name).toLowerCase()))
  for (let index = 2; index < 1000; index += 1) {
    const candidate = stem + ' (' + index + ')' + ext
    if (!taken.has(candidate.toLowerCase())) return dir + candidate
  }
  return dir + stem + ' (' + Date.now() + ')' + ext
}

function directError(payload, status, operation) {
  const detail = payload && payload.error && typeof payload.error === 'object' ? payload.error : {}
  const error = new Error(detail.message || (operation + ' failed with HTTP ' + status))
  error.code = detail.code || 'direct_http_' + status
  error.directApplicationError = true
  return error
}

function isDirectTransportStatus(status) {
  return status === 502 || status === 503 || status === 504
}

function isTransferAbort(error, signal) {
  return Boolean(signal && signal.aborted) || !!(error && (error.code === 'aborted' || error.name === 'AbortError'))
}

function transferAborted() {
  return Object.assign(new Error('已取消'), { code: 'aborted' })
}

async function directErrorResponse(response, operation, signal) {
  let payload = null
  try { payload = await response.json() } catch (error) {
    if (isTransferAbort(error, signal)) throw transferAborted()
  }
  if (isTransferAbort(null, signal)) throw transferAborted()
  return directError(payload, response.status, operation)
}

function TetherTransferFilePane({ React, Glyph, api, postFs, C, StyledSelect, iconButton, devices,
  side, deviceId, deviceName = '', otherDeviceId, onDevice, path, onPath, selection, onSelection, onEntries,
  onPointerRow, onDropItems, onContextItem, onBlankContextItem, active, onActivate, refreshKey = 0, treeRefresh,
  onNewFolder, onNewFile, onRename, onDelete, onRefresh }) {
  const h = React.createElement
  const [roots, setRoots] = React.useState([])
  const [entries, setEntries] = React.useState(null)
  const [treeChildren, setTreeChildren] = React.useState({})
  const [expanded, setExpanded] = React.useState({})
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState('')
  const [sort, setSort] = React.useState({ key: 'name', dir: 'asc' })
  const [search, setSearch] = React.useState('')
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [localRefresh, setLocalRefresh] = React.useState(0)
  const run = React.useRef(0)
  const treeScopeRef = React.useRef(null)
  const treeScope = treeScopeRef.current?.deviceId === deviceId ? treeScopeRef.current : null
  const pathRef = React.useRef(path)
  const lastRefreshRef = React.useRef({ refreshKey, localRefresh })
  pathRef.current = path
  React.useLayoutEffect(() => {
    treeScopeRef.current = { deviceId }
    setTreeChildren({}); setExpanded({}); setRoots([]); setEntries(null)
    return () => { treeScopeRef.current = null }
  }, [deviceId])
  React.useEffect(() => {
    if (!deviceId) return
    const scope = treeScopeRef.current
    setLoading(true); setError('')
    Promise.all([
      api('/api/devices/' + encodeURIComponent(deviceId) + '/workspaces').catch(() => ({ workspaces: [] })),
      api('/api/devices/' + encodeURIComponent(deviceId) + '/drives').catch(() => ({ drives: [] }))
    ]).then(([workspaceData, driveData]) => {
      if (treeScopeRef.current !== scope) return
      const list = [
        ...((workspaceData && workspaceData.workspaces) || []).map((item) => ({ name: item.name || item.path, path: item.path, kind: 'workspace', dir: true })),
        ...((driveData && driveData.drives) || []).map((item) => ({ name: item.name || item.path, path: item.path, kind: 'drive', dir: true }))
      ].filter((item) => item.path)
      setRoots(list)
      if (!pathRef.current && list.length) onPath(list[0].path)
    }).catch((cause) => { if (treeScopeRef.current === scope) setError(cause.message || '读取根目录失败') })
      .finally(() => { if (treeScopeRef.current === scope) setLoading(false) })
  }, [deviceId])
  React.useEffect(() => {
    if (!deviceId || !path) { setEntries(null); onEntries([]); return undefined }
    const token = ++run.current
    let cancelled = false
    const fresh = lastRefreshRef.current.refreshKey !== refreshKey || lastRefreshRef.current.localRefresh !== localRefresh
    lastRefreshRef.current = { refreshKey, localRefresh }
    setLoading(true); setError('')
    loadDirectory({
      deviceId, path, fresh,
      load: () => postFs(deviceId, 'list', { path })
        .then((data) => ((data && data.entries) || []).filter((item) => item && item.path && item.name))
    })
      .then((list) => {
        if (cancelled || token !== run.current) return
        list.sort((left, right) => (left.dir === right.dir ? String(left.name).localeCompare(String(right.name)) : left.dir ? -1 : 1))
        setEntries(list)
        onEntries(list)
      })
      .catch((cause) => {
        if (!cancelled && token === run.current) { setEntries([]); onEntries([]); setError(cause.message || '读取目录失败') }
      })
      .finally(() => { if (!cancelled && token === run.current) setLoading(false) })
    return () => { cancelled = true }
  }, [deviceId, path, refreshKey, localRefresh])
  // A remounted tree must not reuse a list request from an earlier visit to the same device.
  const readTreeChildren = (scope, path) => postFs(scope.deviceId, 'list', { path })
    .then((data) => ((data && data.entries) || []).filter((entry) => entry && entry.path && entry.name))
  React.useEffect(() => {
    if (!treeScope || !treeRefresh || treeRefresh.device !== deviceId || !treeChildren[treeRefresh.path]) return undefined
    const key = treeRefresh.path
    let cancelled = false
    readTreeChildren(treeScope, key).then((list) => {
      if (!cancelled && treeScopeRef.current === treeScope) setTreeChildren((current) => ({ ...current, [key]: list }))
    }).catch(() => {
      if (!cancelled && treeScopeRef.current === treeScope) setTreeChildren((current) => { const next = { ...current }; delete next[key]; return next })
    })
    return () => { cancelled = true }
  }, [deviceId, treeRefresh])
  const toggleTree = async (item) => {
    if (!item || !item.dir || !treeScope || treeScopeRef.current !== treeScope) return
    const key = item.path
    if (expanded[key]) {
      setExpanded((current) => { const next = { ...current }; delete next[key]; return next })
      return
    }
    setExpanded((current) => ({ ...current, [key]: true }))
    if (treeChildren[key]) return
    try {
      const list = await readTreeChildren(treeScope, key)
      if (treeScopeRef.current === treeScope) setTreeChildren((current) => ({ ...current, [key]: list }))
    } catch (_) { /* the right pane shows the directory error */ }
  }
  const fileIcon = (item) => h('span', {
    'aria-hidden': true,
    style: { width: 15, height: 15, display: 'grid', placeItems: 'center', color: item.dir ? '#d99a2b' : C.mute, flex: '0 0 auto' }
  }, h(Glyph, { name: item.dir ? 'folderClose' : 'file', size: 14 }))
  const refresh = () => {
    if (deviceId && path) invalidateDirectory(deviceId, path)
    setLocalRefresh((value) => value + 1)
    if (onRefresh) onRefresh()
  }
  return h('div', {
    'data-pane': side,
    onMouseDown: onActivate,
    onDragOver: (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' },
    onDrop: (event) => { event.preventDefault(); if (onDropItems) onDropItems() },
    style: {
      position: 'relative', flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', background: C.bg,
      borderRadius: TRANSFER_UI.radiusMd, overflow: 'hidden'
    }
  },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: TRANSFER_UI.space1, padding: TRANSFER_UI.space2 + 'px', background: C.panel, flex: '0 0 auto' } },
      h(StyledSelect, {
        value: deviceId || '',
        ariaLabel: '设备',
        title: '选择这台电脑',
        placeholder: '选择设备…',
        style: { height: 28, border: 0, borderRadius: TRANSFER_UI.radiusSm, background: C.bg, color: C.ink, flex: '1 1 auto', fontSize: TRANSFER_UI.fontSm },
        options: devices.map((item) => ({
          value: item.device_id,
          disabled: (!item.online && item.device_id !== deviceId) || item.device_id === otherDeviceId,
          label: (item.name || item.device_id) + (item.online ? '' : ' · 离线') + (item.device_id === otherDeviceId ? ' · 已在另一侧' : '')
        })),
        onChange: (next) => { onDevice(next); onPath(''); onSelection([]); onActivate() }
      }),
      iconButton('folderPlus', '新建文件夹', onNewFolder, !deviceId || !path),
      iconButton('filePlus', '新建文件', onNewFile, !deviceId || !path),
      iconButton('pencil', '重命名', onRename, !selection.length),
      iconButton('trash', '删除', onDelete, !selection.length),
      iconButton('search', '搜索当前目录', () => setSearchOpen((prev) => !prev), !deviceId || !path),
      iconButton('refresh', '刷新', refresh, !deviceId || !path)),
    (searchOpen || search) ? h('div', { style: { padding: '0 8px 6px', background: C.panel, flex: '0 0 auto' } },
      h('div', {
        className: 'tether-search-box',
        style: {
          display: 'flex', alignItems: 'center', gap: 6, height: 28, boxSizing: 'border-box',
          padding: '0 6px 0 8px', borderRadius: TRANSFER_UI.radiusSm, background: C.bg, color: C.mute
        }
      },
        h(Glyph, { name: 'search', size: 14 }),
        h('input', {
          value: search, placeholder: '搜索当前目录', 'aria-label': '搜索当前目录', spellCheck: false,
          autoFocus: searchOpen && !search,
          onChange: (event) => setSearch(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Escape') { setSearch(''); setSearchOpen(false); event.currentTarget.blur() }
          },
          style: {
            flex: '1 1 auto', minWidth: 0, height: 22, padding: 0, border: 0,
            background: 'transparent', color: C.ink, fontSize: TRANSFER_UI.fontSm, outline: 'none'
          }
        }),
        h('button', {
          type: 'button', title: '清除搜索', 'aria-label': '清除搜索',
          onClick: () => { setSearch(''); setSearchOpen(false) }, className: 'tether-hover',
          style: {
            width: 18, height: 18, flex: '0 0 auto', display: 'grid', placeItems: 'center',
            border: 0, borderRadius: 4, background: 'transparent', color: C.mute,
            fontSize: 13, lineHeight: '14px', padding: 0, cursor: 'pointer'
          }
        }, '×'))) : null,
    TargetFileExplorer({
      React,
      colors: { bg: C.bg, soft: C.soft, ink: C.ink, sub: C.sub, mute: C.mute, line: C.line, hover: C.soft, red: C.red },
      compact: true,
      roots: treeScope ? roots : [],
      deviceName,
      rootPath: '',
      path,
      entries: treeScope ? entries : null,
      loading,
      error,
      selectedPaths: selection,
      selectionMode: 'multiple',
      onSelectionChange: onSelection,
      onRoot: (next) => onPath(next),
      onPath: (next) => onPath(next),
      onSelect: () => {},
      onOpen: (item) => { if (item.dir) onPath(item.path) },
      onRefresh: refresh,
      onRowPointerDown: onPointerRow,
      onContextMenu: (item, event) => { if (onContextItem) onContextItem(item, event) },
      onTreeContextMenu: (item, event, parentPath) => {
        if (!treeScope || treeScopeRef.current !== treeScope || !onContextItem) return
        onContextItem(item, event, { device: treeScope.deviceId, parentPath, isCurrent: () => treeScopeRef.current === treeScope })
      },
      onBlankContextMenu: (event) => { if (onBlankContextItem) onBlankContextItem(null, event) },
      fileIcon,
      formatTime: (value) => value ? new Date(value * 1000).toLocaleString('zh-CN', { hour12: false }) : '',
      formatSize: (value) => formatBytes(Number(value)),
      limit: Number.MAX_SAFE_INTEGER,
      emptyText: '空文件夹',
      placeholder: '选择左侧的电脑或磁盘',
      sort,
      onSort: setSort,
      search,
      onSearch: setSearch,
      treeChildren: treeScope ? treeChildren : null,
      expanded: treeScope ? expanded : {},
      onToggleTree: (item) => { void toggleTree(item) },
      layoutKey: side
    }),
    active ? h('div', {
      'aria-hidden': true,
      'data-active-ring': side,
      style: {
        pointerEvents: 'none',
        position: 'absolute',
        inset: 0,
        borderRadius: TRANSFER_UI.radiusMd,
        boxShadow: 'inset 0 0 0 1.5px ' + C.blue,
        zIndex: 4
      }
    }) : null)
}

export function createTransferPage({ React, Glyph, api, post, C, devices = [], localDevice = '', userId,
  onNotice, onError, onLocalRelay, onJobSummary, hubOnly = false }) {
  const h = React.createElement
  const { StyledSelect } = React.useMemo(() => createUiControls(React), [React])
  const { TetherMenu, ModalDialog } = React.useMemo(() => createUiOverlays(React, {
    createPortal: typeof globalThis !== 'undefined' && typeof globalThis.__tetherCreatePortal === 'function'
      ? globalThis.__tetherCreatePortal
      : (typeof globalThis !== 'undefined' && globalThis.ReactDOM && typeof globalThis.ReactDOM.createPortal === 'function'
        ? globalThis.ReactDOM.createPortal
        : null)
  }), [React])
  const dialogSnapshotRef = React.useRef(null)
  const field = {
    height: 28, boxSizing: 'border-box', border: 0, borderRadius: TRANSFER_UI.radiusSm,
    background: C.soft, color: C.ink, fontSize: TRANSFER_UI.fontSm, padding: '0 8px', outline: 'none'
  }
  const onlineDevices = devices.filter((item) => item && item.online)
  const deviceIds = devices.map((item) => item && item.device_id).filter(Boolean)
  const onlineDeviceIds = onlineDevices.map((item) => item.device_id)
  const initialLeft = localDevice && onlineDevices.some((item) => item.device_id === localDevice)
    ? localDevice
    : (onlineDevices[0] && onlineDevices[0].device_id) || ''
  const initialRight = (onlineDevices.find((item) => item.device_id !== initialLeft) || {}).device_id || ''
  const directCache = new Map()
  const directInfo = async (deviceId) => {
    if (hubOnly) return null
    const key = String(deviceId || '')
    if (!key) return null
    if (directCache.has(key)) return directCache.get(key)
    let info = null
    try {
      const response = await post('/api/devices/' + encodeURIComponent(key) + '/fs/direct_info', {})
      info = response && response.value && typeof response.value === 'object' ? response.value : response
    } catch (_) { info = null }
    const value = info && typeof info.host === 'string' && info.host
      && Number.isInteger(info.port) && info.port > 0 && info.port <= 65535
      && typeof info.token === 'string' && info.token ? info : null
    const normalized = value && key === String(localDevice || '')
      ? { ...value, host: '127.0.0.1' }
      : value
    if (normalized) directCache.set(key, normalized)
    return normalized
  }
  const postHubFs = (deviceId, operation, body, signal) => post(
    '/api/devices/' + encodeURIComponent(deviceId) + '/fs/' + operation, body,
    undefined, signal ? { signal } : undefined)
  const postFs = async (deviceId, operation, body, signal) => {
    if (signal && signal.aborted) throw transferAborted()
    const info = await directInfo(deviceId)
    if (signal && signal.aborted) throw transferAborted()
    if (info) {
      let response = null
      try {
        response = await fetch('http://' + info.host + ':' + info.port + '/fs/' + operation, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + info.token },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {})
        })
      } catch (error) {
        if (isTransferAbort(error, signal)) throw transferAborted()
        directCache.delete(String(deviceId || ''))
        /* the mesh may be down; use the Hub */
      }
      if (response && response.ok) {
        let payload
        try { payload = await response.json() } catch (error) {
          if (isTransferAbort(error, signal)) throw transferAborted()
          throw directError(null, response.status, operation)
        }
        if (isTransferAbort(null, signal)) throw transferAborted()
        if (payload && payload.ok === true) return payload.value
        throw directError(payload, response.status, operation)
      }
      if (response && !isDirectTransportStatus(response.status)) {
        directCache.delete(String(deviceId || ''))
        throw await directErrorResponse(response, operation, signal)
      }
    }
    if (signal && signal.aborted) throw transferAborted()
    return postHubFs(deviceId, operation, body, signal)
  }
  const directRead = async (deviceId, args) => {
    if (args.signal && args.signal.aborted) throw transferAborted()
    const info = await directInfo(deviceId)
    if (args.signal && args.signal.aborted) throw transferAborted()
    if (!info) return null
    try {
      const response = await fetch('http://' + info.host + ':' + info.port + '/fs/read_raw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + info.token },
        body: JSON.stringify({ path: args.path, offset: args.offset, limit: args.limit }),
        ...(args.signal ? { signal: args.signal } : {})
      })
      if (!response.ok) {
        if (isDirectTransportStatus(response.status)) { directCache.delete(String(deviceId || '')); return null }
        throw await directErrorResponse(response, 'read_raw', args.signal)
      }
      const rawSize = response.headers.get('X-Tether-Size')
      const rawOffset = response.headers.get('X-Tether-Offset')
      if (rawSize === null || rawOffset === null
          || !Number.isSafeInteger(Number(rawSize)) || Number(rawSize) < 0
          || !Number.isSafeInteger(Number(rawOffset)) || Number(rawOffset) < 0) {
        const payload = await response.json().catch(() => null)
        throw directError(payload, response.status, 'read_raw')
      }
      const buffer = await response.arrayBuffer()
      const size = Number(rawSize)
      const offset = Number(rawOffset)
      return {
        bytes: new Uint8Array(buffer),
        size,
        offset,
        reset: response.headers.get('X-Tether-Reset') === '1'
      }
    } catch (error) {
      if (isTransferAbort(error, args.signal)) throw transferAborted()
      if (error && error.directApplicationError) throw error
      directCache.delete(String(deviceId || ''))
      return null
    }
  }
  const directWrite = async (deviceId, args) => {
    if (args.signal && args.signal.aborted) throw transferAborted()
    const info = await directInfo(deviceId)
    if (args.signal && args.signal.aborted) throw transferAborted()
    if (!info) return null
    try {
      const query = new URLSearchParams({
        path: args.path, transfer_id: args.transferId, offset: String(args.offset),
        total: String(args.total), final: args.final ? '1' : '0',
        overwrite: args.overwrite ? '1' : '0', resume: args.resume ? '1' : '0'
      })
      const response = await fetch('http://' + info.host + ':' + info.port + '/fs/write_raw?' + query.toString(), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + info.token },
        body: args.bytes,
        ...(args.signal ? { signal: args.signal } : {})
      })
      if (!response.ok) {
        if (isDirectTransportStatus(response.status)) { directCache.delete(String(deviceId || '')); return null }
        throw await directErrorResponse(response, 'write_raw', args.signal)
      }
      let payload
      try { payload = await response.json() } catch (error) {
        if (isTransferAbort(error, args.signal)) throw transferAborted()
        throw directError(null, response.status, 'write_raw')
      }
      if (isTransferAbort(null, args.signal)) throw transferAborted()
      if (payload && payload.ok === true) return payload.value
      throw directError(payload, response.status, 'write_raw')
    } catch (error) {
      if (isTransferAbort(error, args.signal)) throw transferAborted()
      if (error && error.directApplicationError) throw error
      directCache.delete(String(deviceId || ''))
      return null
    }
  }
  const iconButton = (name, label, onClick, disabled) => h('button', {
    type: 'button', title: label, 'aria-label': label, disabled,
    onClick: () => { if (!disabled && onClick) onClick() },
    className: 'tether-hover',
    style: {
      width: 28, height: 28, flex: '0 0 auto', display: 'grid', placeItems: 'center',
      border: 0, borderRadius: TRANSFER_UI.radiusSm, background: 'transparent', color: disabled ? C.mute : C.sub,
      cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1
    }
  }, h(Glyph, { name, size: TRANSFER_UI.iconControl }))

  const [leftDevice, setLeftDevice] = React.useState(initialLeft)
  const [rightDevice, setRightDevice] = React.useState(initialRight)
  const [leftPath, setLeftPath] = React.useState('')
  const [rightPath, setRightPath] = React.useState('')
  const [leftSelection, setLeftSelection] = React.useState([])
  const [rightSelection, setRightSelection] = React.useState([])
  const [leftEntries, setLeftEntries] = React.useState([])
  const [rightEntries, setRightEntries] = React.useState([])
  React.useEffect(() => {
    if (!deviceIds.length) return
    const nextLeft = leftDevice && deviceIds.includes(leftDevice)
      ? leftDevice
      : (localDevice && onlineDeviceIds.includes(localDevice) ? localDevice : (onlineDeviceIds[0] || ''))
    const nextRight = rightDevice && deviceIds.includes(rightDevice) && rightDevice !== nextLeft
      ? rightDevice
      : (onlineDeviceIds.find((id) => id !== nextLeft) || '')
    if (nextLeft !== leftDevice) { setLeftDevice(nextLeft); setLeftPath(''); setLeftSelection([]) }
    if (nextRight !== rightDevice) { setRightDevice(nextRight); setRightPath(''); setRightSelection([]) }
  }, [deviceIds.join('\0'), onlineDeviceIds.join('\0'), localDevice, leftDevice, rightDevice])
  const [activeSide, setActiveSide] = React.useState('left')
  const [swapAnim, setSwapAnim] = React.useState(0)
  const firstPane = React.useRef(null)
  const secondPane = React.useRef(null)
  const swapPositions = React.useRef(null)
  const panesSwapped = swapAnim % 2 === 1
  React.useLayoutEffect(() => {
    const positions = swapPositions.current
    if (!positions) return undefined
    swapPositions.current = null
    const animations = [firstPane.current, secondPane.current].map((pane, index) => {
      const offset = positions[index] - pane.getBoundingClientRect().left
      return pane.animate([{ translate: offset + 'px 0' }, { translate: '0px 0' }], {
        duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
      })
    })
    return () => animations.forEach((animation) => animation.cancel())
  }, [swapAnim])
  const [refreshKey, setRefreshKey] = React.useState(0)
  const [job, setJob] = React.useState(null)
  React.useEffect(() => {
    if (typeof onJobSummary !== 'function') return
    onJobSummary(job ? {
      state: job.state || '',
      percent: Number(job.percent) || 0,
      count: Number(job.count) || 0,
      error: job.error || ''
    } : null)
  }, [job, onJobSummary])
  const [menu, setMenu] = React.useState(null)
  const [treeRefresh, setTreeRefresh] = React.useState(null)
  const [dialog, setDialog] = React.useState(null)
  const [dialogText, setDialogText] = React.useState('')
  const [drag, setDrag] = React.useState(null)
  const [dropSide, setDropSide] = React.useState('')
  const clipboardRef = React.useRef(null)
  const abortRef = React.useRef(null)
  const pendingNativeJobRef = React.useRef(null)
  const crocRouteRef = React.useRef(new Map())
  const dragRef = React.useRef(null)
  const dropSideRef = React.useRef('')
  const latest = React.useRef({})
  latest.current = {
    leftDevice, rightDevice, leftPath, rightPath, leftSelection, rightSelection,
    leftEntries, rightEntries, activeSide
  }

  React.useEffect(() => {
    if (leftDevice && rightDevice && leftDevice === rightDevice) {
      const replacement = (onlineDevices.find((item) => item.device_id !== leftDevice) || {}).device_id || ''
      setRightDevice(replacement)
      setRightPath(''); setRightSelection([])
      if (onNotice) onNotice('两侧不能是同一台电脑，已切换另一侧')
    }
  }, [leftDevice, rightDevice])

  const side = (name) => name === 'left'
    ? { device: leftDevice, path: leftPath, selection: leftSelection, entries: leftEntries, setDevice: setLeftDevice, setPath: setLeftPath, setSelection: setLeftSelection }
    : { device: rightDevice, path: rightPath, selection: rightSelection, entries: rightEntries, setDevice: setRightDevice, setPath: setRightPath, setSelection: setRightSelection }
  const other = (name) => name === 'left' ? 'right' : 'left'
  const itemsFor = (name) => {
    const current = side(name)
    return current.entries.filter((item) => current.selection.includes(item.path) && !item.dir)
  }
  const refresh = () => setRefreshKey((value) => value + 1)
  const refreshDirectory = (device, path) => {
    invalidateDirectory(device, path)
    setTreeRefresh({ device, path })
    refresh()
  }

  const askConflict = (item, destination) => new Promise((resolve) => {
    setDialog({ kind: 'conflict', item, destination, resolve })
  })

  const copyFileInChunks = ({ sourceDevice, targetDevice, source, destination, overwrite, signal,
    onProgress, relay = false }) => {
    const request = relay ? postHubFs : postFs
    return transferFile({
      source, destination, transferId: newTransferId(), overwrite, signal, onProgress,
      read: (args) => request(sourceDevice, 'read',
        { path: args.path, offset: args.offset, limit: args.limit, encoding: 'base64' }, args.signal),
      readBytes: relay ? undefined : (args) => directRead(sourceDevice, args),
      writeBytes: relay ? undefined : (args) => directWrite(targetDevice, args),
      write: (args) => {
        const { signal, ...body } = args
        return request(targetDevice, 'write_chunk', { ...body, transfer_id: args.transferId }, signal)
      },
      status: relay || hubOnly ? undefined : (args) => postFs(targetDevice, 'transfer_status',
        { path: args.path, transfer_id: args.transferId }, args.signal),
      cancel: (args) => request(targetDevice, 'transfer_cancel',
        { path: args.path, transfer_id: args.transferId })
    })
  }

  const runNativeJob = async (input, controller, operationId) => {
    const { source, destination, items, total, relayItem, relayItems, targetEntries } = input
    try {
      const fallbackItems = (Array.isArray(relayItems) && relayItems.length ? relayItems : (relayItem ? [relayItem] : []))
        .map((item) => ({ path: item.path, name: item.name, size: Number(item.size) || 0 }))
      const onProgress = (value) => setJob((current) => ({ ...current,
        percent: Math.min(99, value.percent), transferred: value.transferred,
        total: value.total || total, index: Math.min(items.length - 1, value.filesDone || 0) }))
      const onReconnecting = (reconnecting) => setJob((current) => ({ ...current, reconnecting }))
      const sourceDevice = source.device_id
      const targetDevice = destination.device_id
      const sourceNode = devices.find((device) => device?.device_id === sourceDevice)
      const targetNode = devices.find((device) => device?.device_id === targetDevice)
      const ownsBoth = userId && sourceNode?.owner_id === userId && targetNode?.owner_id === userId
      // Only keep the single-file Croc fast path that existed before batch relay.
      const crocTarget = hubOnly && fallbackItems.length === 1 && total > 0 ? fallbackItems[0] : null
      const routeKey = !operationId && crocTarget && ownsBoth ? JSON.stringify([userId, sourceDevice, targetDevice]) : null
      const previous = routeKey ? crocRouteRef.current.get(routeKey) : undefined
      const recent = previous?.until > Date.now() ? previous : undefined
      const preferCroc = recent?.worked === true
      const preferCrocUpload = Boolean(routeKey) && !recent &&
        isCrocUploadCandidate(sourceNode, targetNode, total)
      if (routeKey && recent?.worked !== false) crocRouteRef.current.delete(routeKey)
      const rememberCroc = (worked) => {
        if (routeKey) crocRouteRef.current.set(routeKey, { worked, until: Date.now() + CROC_ROUTE_PREFERENCE_MS })
      }
      const tryCroc = (item, notice) => transferCrocViaHub({
        post: postHubFs, sourceDevice, targetDevice, source: item.path,
        destination: destination.path, name: item.name, signal: controller.signal,
        onStart: () => { if (notice && onNotice) onNotice(notice) },
        onProgress: (value) => onProgress({ ...value,
          transferred: Math.round((Number(item.size) || 0) * (Number(value && value.percent) || 0) / 100) }),
        onReconnecting
      })
      // Compatible per-file queue used after a native job proves it wrote nothing.
      const runCompatibleFallback = async () => {
        const entries = Array.isArray(targetEntries) ? targetEntries : []
        let done = 0
        let crocUsable = true
        for (let index = 0; index < fallbackItems.length; index += 1) {
          controller.signal.throwIfAborted()
          const item = fallbackItems[index]
          setJob((current) => ({ ...(current || {}), state: 'running', index, count: fallbackItems.length }))
          let itemBytes = null
          if (crocUsable && item.size > 0) {
            try {
              const croc = await transferCrocViaHub({
                post: postHubFs, sourceDevice, targetDevice, source: item.path,
                destination: destination.path, name: item.name, signal: controller.signal,
                onStart: () => { if (onNotice) onNotice('直传未开始，已切换到 Croc 中转') },
                onProgress: (value) => {
                  const currentBytes = done + item.size * (Number(value && value.percent) || 0) / 100
                  setJob((current) => ({ ...(current || {}), percent: total ? Math.min(99, Math.round(currentBytes / total * 100)) : 0,
                    transferred: currentBytes, index, count: fallbackItems.length, state: 'running' }))
                },
                onReconnecting
              })
              if (croc) itemBytes = Number(croc.bytes) || item.size
            } catch (error) {
              if (isTransferAbort(error, controller.signal) || error?.code === 'croc_status_unconfirmed') throw error
            }
            // One Croc failure means this route pays handshake time for nothing; stop trying.
            if (itemBytes === null) crocUsable = false
          }
          if (itemBytes === null) {
            let dest = joinPath(destination.path, item.name)
            let overwrite = false
            while (true) {
              try {
                const chunk = await copyFileInChunks({
                  sourceDevice, targetDevice, source: item.path, destination: dest, overwrite,
                  signal: controller.signal, relay: true,
                  onProgress: (value) => {
                    const currentBytes = done + Math.max(0, Number(value && value.transferred) || 0)
                    setJob((current) => ({ ...(current || {}), percent: total ? Math.min(99, Math.round(currentBytes / total * 100)) : 0,
                      transferred: currentBytes, index, count: fallbackItems.length, state: 'running' }))
                  }
                })
                itemBytes = Number(chunk && chunk.bytes) || item.size
                break
              } catch (cause) {
                if (!cause || cause.code !== 'exists') throw cause
                const choice = await askConflict(item, dest)
                if (choice === 'cancel') throw Object.assign(new Error('已取消'), { code: 'aborted' })
                if (choice === 'overwrite') { overwrite = true; continue }
                if (choice === 'keep') { dest = uniqueName(dest, entries.map((entry) => entry.name)); overwrite = false; continue }
                throw cause
              }
            }
          }
          done += Number(itemBytes) || 0
          setJob((current) => ({ ...(current || {}), percent: total ? Math.round(done / total * 100) : 100,
            transferred: done, index, count: fallbackItems.length, state: 'running' }))
        }
        return { bytes: done }
      }
      const triedCroc = Boolean(preferCroc) || preferCrocUpload
      let result = triedCroc
        ? await tryCroc(crocTarget, preferCrocUpload ? '正在使用 Croc 发送大文件' : '使用上次成功的 Croc 中转')
        : null
      if (result && preferCroc) crocRouteRef.current.set(routeKey, recent)
      if (triedCroc && !result) rememberCroc(false)
      if (!result) {
        result = await transferNativeJob({
          post: postHubFs, source, destination, items, operationId, signal: controller.signal,
          allowRelay: fallbackItems.length > 0, onProgress, onReconnecting
        })
      }
      if (result.useRelay) {
        result = await runCompatibleFallback()
      }
      const doneBytes = result.bytes || total
      setJob((current) => ({ ...current, state: 'done', percent: 100, transferred: doneBytes }))
      if (onNotice) onNotice('已转移 ' + items.length + ' 个文件（' + formatBytes(doneBytes) + '）')
      invalidateDirectory(source.device_id, source.path)
      invalidateDirectory(destination.device_id, destination.path)
      refresh()
      setLeftSelection([]); setRightSelection([])
    } catch (error) {
      const cancelled = isTransferAbort(error, controller.signal) || error.code === 'cancelled'
      const unconfirmed = error.code === 'native_job_unconfirmed'
      if (unconfirmed) pendingNativeJobRef.current = { ...input, operationId: error.operationId }
      setJob((current) => ({ ...current, state: unconfirmed ? 'unconfirmed' : cancelled ? 'cancelled' : 'error',
        error: cancelled ? '传输已取消' : error.message || '原生传输失败' }))
      if (!cancelled && !unconfirmed && onError) onError(error)
    } finally {
      abortRef.current = null
    }
  }

  const resumeNativeJob = () => {
    const pending = pendingNativeJobRef.current
    if (!pending || abortRef.current) return
    pendingNativeJobRef.current = null
    const controller = new AbortController()
    abortRef.current = controller
    setJob((current) => ({ ...current, state: 'running', reconnecting: false, error: '' }))
    void runNativeJob(pending, controller, pending.operationId)
  }

  const startQueue = async (fromSide, items, targetPath, cut = false) => {
    const target = side(other(fromSide))
    if (abortRef.current || pendingNativeJobRef.current || !items.length || !target.path || !target.device) return
    const controller = new AbortController()
    abortRef.current = controller
    const total = items.reduce((sum, item) => sum + (Number(item.size) || 0), 0)
    setJob({ state: 'running', percent: 0, transferred: 0, total, count: items.length, index: 0, error: '', startedAt: Date.now() })
    let doneBytes = 0
    let useCroc = false
    let useNativeJob = false
    let cancelByTransferId = false
    const nativeBatch = selectNativeCopyBatch({ items, target, cut })
    if (nativeBatch) {
      try {
        useNativeJob = hasNativeTransferEdge(await api('/api/edges'), side(fromSide).device, target.device)
      } catch (_) { useNativeJob = false }
    }
    if (useNativeJob) {
      try {
        const [sourceInfo, targetInfo] = await Promise.all([
          postFs(side(fromSide).device, 'transfer_info', {}, controller.signal).catch(() => null),
          postFs(target.device, 'transfer_info', {}, controller.signal).catch(() => null)
        ])
        if (sourceInfo?.transfer_engines?.native_source === false ||
            targetInfo?.transfer_engines?.native_target === false) {
          useNativeJob = false
        }
      } catch (_) { /* probing must never block the native attempt */ }
    }
    if (useNativeJob) {
      return runNativeJob({
        source: { device_id: side(fromSide).device, path: nativeBatch.path },
        destination: { device_id: target.device, path: target.path },
        items: nativeBatch.names, total,
        relayItems: items.map((item) => ({ path: item.path, name: item.name, size: Number(item.size) || 0 })),
        targetEntries: target.entries || []
      }, controller)
    }
    if (!hubOnly) {
      try {
        const [sourceInfo, targetInfo] = await Promise.all([
          postFs(side(fromSide).device, 'transfer_info', {}),
          postFs(target.device, 'transfer_info', {})
        ])
        useCroc = !!(sourceInfo && sourceInfo.available && sourceInfo.relay
          && targetInfo && targetInfo.available && targetInfo.relay)
        cancelByTransferId = !!(sourceInfo && sourceInfo.cancel_by_transfer_id
          && targetInfo && targetInfo.cancel_by_transfer_id)
      } catch (error) {
        if (error && error.directApplicationError) {
          setJob((current) => ({ ...(current || {}), state: 'error', error: error.message || '传输能力检查失败' }))
          abortRef.current = null
          if (onError) onError(error)
          return
        }
        useCroc = false
      }
    }
    try {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index]
        const sourceDevice = side(fromSide).device
        if (useCroc) {
          let name = item.name
          let overwrite = false
          if ((target.entries || []).some((entry) => entry.name === name)) {
            const choice = await askConflict(item, joinPath(target.path, name))
            if (choice === 'cancel') throw Object.assign(new Error('已取消'), { code: 'aborted' })
            if (choice === 'overwrite') overwrite = true
            else if (choice === 'keep') name = uniqueName(item.name, (target.entries || []).map((entry) => entry.name))
          }
          const result = await transferFileCroc({
            source: item.path,
            destination: target.path,
            name,
            transferId: newTransferId(),
            overwrite,
            signal: controller.signal,
            cancelByTransferId,
            send: (args) => postFs(sourceDevice, 'transfer_send', args),
            receive: (args) => postFs(target.device, 'transfer_receive', args),
            status: (args) => postFs(target.device, 'transfer_status', args),
            finish: (args) => postFs(target.device, 'transfer_finish', args),
            cancel: (args) => postFs(target.device, 'transfer_cancel', args),
            cancelSend: (args) => postFs(sourceDevice, 'transfer_cancel', args),
            onProgress: (value) => {
              const percent = Number(value && value.percent) || 0
              const currentBytes = doneBytes + (Number(item.size) || 0) * percent / 100
              setJob((current) => ({ ...(current || {}), percent: total ? Math.min(99, Math.round(currentBytes / total * 100)) : 0,
                transferred: currentBytes, index, count: items.length, state: 'running' }))
            }
          })
          doneBytes += Number(result.bytes) || Number(item.size) || 0
          if (cut) {
            await postFs(sourceDevice, 'delete', { path: item.path })
              .catch(() => { if (onError) onError(new Error('已复制但未能删除源文件：' + item.name)) })
          }
          setJob((current) => ({ ...(current || {}), percent: total ? Math.round(doneBytes / total * 100) : 100,
            transferred: doneBytes, index, state: 'running' }))
          continue
        }
        let destination = joinPath(target.path, item.name)
        let overwrite = false
        while (true) {
          try {
            const result = await copyFileInChunks({
              sourceDevice,
              targetDevice: target.device,
              source: item.path,
              destination,
              overwrite,
              signal: controller.signal,
              onProgress: (value) => {
                const currentBytes = doneBytes + Math.max(0, Number(value && value.transferred) || 0)
                setJob((current) => ({ ...(current || {}), percent: total ? Math.min(99, Math.round(currentBytes / total * 100)) : 0,
                  transferred: currentBytes, index, count: items.length, state: 'running' }))
              }
            })
            doneBytes += Number(result.bytes) || Number(item.size) || 0
            break
          } catch (cause) {
            if (!cause || cause.code !== 'exists') throw cause
            const choice = await askConflict(item, destination)
            if (choice === 'cancel') throw Object.assign(new Error('已取消'), { code: 'aborted' })
            if (choice === 'overwrite') { overwrite = true; continue }
            if (choice === 'keep') {
              destination = uniqueName(destination, (side(other(fromSide)).entries || []).map((entry) => entry.name))
              overwrite = false
              continue
            }
            throw cause
          }
        }
        if (cut) {
          await postFs(sourceDevice, 'delete', { path: item.path })
            .catch(() => { if (onError) onError(new Error('已复制但未能删除源文件：' + item.name)) })
        }
        setJob((current) => ({ ...(current || {}), percent: total ? Math.round(doneBytes / total * 100) : 100,
          transferred: doneBytes, index, state: 'running' }))
      }
      setJob((current) => ({ ...(current || {}), state: 'done', percent: 100, transferred: doneBytes, count: items.length }))
      if (onNotice) onNotice('已转移 ' + items.length + ' 个文件（' + formatBytes(doneBytes) + '）')
      invalidateDirectory(side(fromSide).device, side(fromSide).path)
      invalidateDirectory(target.device, target.path)
      refresh()
      setLeftSelection([]); setRightSelection([])
    } catch (cause) {
      const aborted = cause && cause.code === 'aborted'
      setJob((current) => ({ ...(current || {}), state: aborted ? 'cancelled' : 'error', error: aborted ? '已取消' : (cause.message || '传输失败') }))
      if (!aborted && onError) onError(cause)
    } finally {
      abortRef.current = null
    }
  }

  const start = () => {
    const items = itemsFor(activeSide)
    if (!items.length) return
    void startQueue(activeSide, items, side(other(activeSide)).path)
  }
  const cancel = () => { if (abortRef.current) abortRef.current.abort() }
  const swap = () => {
    if (!leftDevice || !rightDevice || leftDevice === rightDevice) return
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // Measure the visible positions so a second click can reverse an in-flight swap.
      swapPositions.current = [firstPane.current, secondPane.current].map((pane) => pane.getBoundingClientRect().left)
    }
    setSwapAnim((value) => value + 1)
    setLeftDevice(rightDevice); setRightDevice(leftDevice)
    setLeftPath(rightPath); setRightPath(leftPath)
    setLeftEntries(rightEntries); setRightEntries(leftEntries)
    setLeftSelection([]); setRightSelection([])
    if (clipboardRef.current) clipboardRef.current.side = other(clipboardRef.current.side)
  }
  const selectAll = (name) => {
    const files = side(name).entries.filter((item) => !item.dir).map((item) => item.path)
    if (name === 'left') setLeftSelection(files); else setRightSelection(files)
  }
  const copySelection = (name, cut, items = itemsFor(name)) => {
    if (!items.length) return
    clipboardRef.current = { side: name, device: side(name).device, items, cut: !!cut }
    if (onNotice) onNotice((cut ? '已剪切 ' : '已复制 ') + items.length + ' 个文件')
  }
  const pasteInto = (name) => {
    const clip = clipboardRef.current
    if (abortRef.current || pendingNativeJobRef.current || !clip || clip.device !== side(clip.side).device || !clip.items.length || clip.side === name) return
    void startQueue(clip.side, clip.items, side(name).path, clip.cut)
    if (clip.cut) clipboardRef.current = null
  }
  const actionsRef = React.useRef({})
  actionsRef.current = { selectAll, copySelection, pasteInto, treeMenuOpen: !!menu?.tree }

  React.useEffect(() => {
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey) || isTextInput(event.target)) return
      const key = String(event.key || '').toLowerCase()
      const actions = actionsRef.current
      if (actions.treeMenuOpen) return
      if (key === 'a') { event.preventDefault(); actions.selectAll(latest.current.activeSide) }
      else if (key === 'c') { event.preventDefault(); actions.copySelection(latest.current.activeSide, false) }
      else if (key === 'x') { event.preventDefault(); actions.copySelection(latest.current.activeSide, true) }
      else if (key === 'v') { event.preventDefault(); actions.pasteInto(latest.current.activeSide) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const openDialog = (kind, name, extra = {}) => {
    const target = kind === 'rename' ? side(extra.side) : null
    setDialog({ kind, ...(target ? { device: target.device, parentPath: target.path } : {}), ...extra })
    setDialogText(name || '')
    setTimeout(() => {
      const input = document.getElementById('tether-explorer-name')
      if (input) { input.focus(); input.select() }
    }, 30)
  }
  const closeDialog = () => {
    const current = dialog
    setDialog(null); setDialogText('')
    if (current && current.kind === 'conflict' && current.resolve) current.resolve('cancel')
  }
  const submitName = async () => {
    if (!dialog) return
    const name = dialogText.trim()
    if (!name) return
    if (dialog.kind === 'rename' && /[\\/]|^[A-Za-z]:|^\.\.?$/.test(name)) {
      if (onError) onError(new Error('请输入单个文件或文件夹名称'))
      return
    }
    const current = side(dialog.side)
    const device = dialog.device || current.device
    const path = dialog.parentPath || current.path
    try {
      if (dialog.kind === 'newFolder') await postFs(device, 'mkdir', { path: joinPath(path, name) })
      else if (dialog.kind === 'newFile') await postFs(device, 'write', { path: joinPath(path, name), text: '', overwrite: false })
      else if (dialog.kind === 'rename') await postFs(device, 'rename', { path: dialog.item.path, dest: joinPath(path, name) })
      setDialog(null); setDialogText('')
      refreshDirectory(device, path)
    } catch (cause) { if (onError) onError(cause) }
  }
  const deleteSelected = (name, explicitItems, context = {}) => {
    const current = side(name)
    const items = explicitItems || current.entries.filter((item) => current.selection.includes(item.path))
    if (!items.length) return
    setDialog({ kind: 'delete', side: name, items, device: current.device, parentPath: current.path, ...context })
  }
  const confirmDelete = async () => {
    if (!dialog || dialog.kind !== 'delete') return
    try {
      for (const item of dialog.items) await postFs(dialog.device, 'delete', { path: item.path })
      setDialog(null)
      if (!dialog.tree && side(dialog.side).device === dialog.device) side(dialog.side).setSelection([])
      refreshDirectory(dialog.device, dialog.parentPath)
    } catch (cause) { if (onError) onError(cause) }
  }

  const startRowDrag = (name, event, item) => {
    if (!event || event.button !== 0 || dragRef.current) return
    const current = side(name)
    const selection = current.selection.includes(item.path) ? current.selection : [item.path]
    const items = current.entries.filter((entry) => selection.includes(entry.path))
    if (!items.length) return
    const state = { side: name, items, startX: event.clientX, startY: event.clientY, active: false }
    dragRef.current = state
    const move = (moveEvent) => {
      if (!dragRef.current) return
      if (!state.active && Math.hypot(moveEvent.clientX - state.startX, moveEvent.clientY - state.startY) < 6) return
      state.active = true
      const element = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)
      const pane = element && element.closest ? element.closest('[data-pane]') : null
      const target = pane ? pane.getAttribute('data-pane') : ''
      const nextDrop = target && target !== name ? target : ''
      dropSideRef.current = nextDrop
      setDropSide(nextDrop)
      setDrag({ side: name, items: state.items, x: moveEvent.clientX, y: moveEvent.clientY })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      const target = dropSideRef.current
      const dragging = dragRef.current
      dragRef.current = null
      dropSideRef.current = ''
      setDrag(null); setDropSide('')
      if (!dragging || !dragging.active || !target) return
      const targetSide = side(target)
      if (!targetSide.path) return
      void startQueue(dragging.side, dragging.items.filter((entry) => !entry.dir), targetSide.path)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const openContext = (name) => (item, event, treeContext) => {
    if (!event) return
    event.preventDefault(); event.stopPropagation()
    const current = side(name)
    const tree = !!treeContext
    if (tree && current.device !== treeContext.device) return
    if (!tree && item) {
      if (!current.selection.includes(item.path)) {
        const next = event.ctrlKey || event.metaKey ? [...current.selection, item.path] : [item.path]
        if (name === 'left') setLeftSelection(next); else setRightSelection(next)
      }
    } else if (!tree && current.selection.length) {
      if (name === 'left') setLeftSelection([]); else setRightSelection([])
    }
    setActiveSide(name)
    setMenu({ x: event.clientX, y: event.clientY, side: name, item: item || null,
      tree, device: current.device, parentPath: current.path, ...treeContext })
  }

  const [jobClosing, setJobClosing] = React.useState(false)
  React.useEffect(() => {
    if (!job || job.state === 'running' || job.state === 'unconfirmed') {
      setJobClosing(false)
      return undefined
    }
    const totalMs = job.state === 'done' ? 1600 : 3800
    const fadeTimer = setTimeout(() => setJobClosing(true), Math.max(0, totalMs - 220))
    const clearTimer = setTimeout(() => { setJob(null); setJobClosing(false) }, totalMs)
    return () => { clearTimeout(fadeTimer); clearTimeout(clearTimer) }
  }, [job && job.state])

  const progress = job ? Math.max(0, Math.min(100, Number(job.percent) || 0)) : 0
  const sourceCount = itemsFor(activeSide).length
  const target = side(other(activeSide))
  const relaySource = side(activeSide).device
  const canOfferRelay = typeof onLocalRelay === 'function' && !!userId && !!localDevice && job?.state !== 'running'
    && !!relaySource && !!target.device && new Set([localDevice, relaySource, target.device]).size === 3
    && [relaySource, target.device].every(id => devices.some(device => device.device_id === id && device.owner_id === userId && device.online))
  const elapsedSec = job && job.startedAt ? Math.max(0.25, (Date.now() - job.startedAt) / 1000) : 0
  const speedBytes = job && job.state === 'running' && elapsedSec > 0 ? Math.round((Number(job.transferred) || 0) / elapsedSec) : 0
  const speedLabel = speedBytes > 0 ? formatBytes(speedBytes) + '/s' : ''
  const metricText = job
    ? (job.state === 'running'
      ? [progress + '%', speedLabel].filter(Boolean).join(' · ')
      : (job.state === 'done'
        ? ('100%' + (job.total ? ' · ' + formatBytes(job.total) : ''))
        : (progress + '%')))
    : ''

  const sideProps = (name) => {
    const current = side(name)
    return {
      side: name, deviceId: current.device, otherDeviceId: side(other(name)).device, devices,
      deviceName: (devices.find((item) => item.device_id === current.device) || {}).name || current.device || '',
      onDevice: (id) => { current.setDevice(id); current.setPath(''); current.setSelection([]) },
      path: current.path, onPath: current.setPath, refreshKey,
      selection: current.selection, onSelection: current.setSelection,
      onEntries: name === 'left' ? setLeftEntries : setRightEntries,
      active: activeSide === name, onActivate: () => setActiveSide(name),
      onPointerRow: (event, item) => startRowDrag(name, event, item),
      onContextItem: openContext(name),
      onBlankContextItem: openContext(name),
      treeRefresh,
      onNewFolder: () => openDialog('newFolder', '', { side: name }),
      onNewFile: () => openDialog('newFile', '', { side: name }),
      onRename: () => { const item = current.entries.find((entry) => entry.path === current.selection[0]); if (item) openDialog('rename', item.name, { side: name, item }) },
      onDelete: () => { void deleteSelected(name) },
      onRefresh: refresh,
      onDropItems: () => {
        const dragging = dragRef.current
        if (!dragging || dragging.side === name) return
        const targetSide = side(name)
        if (!targetSide.path) return
        void startQueue(dragging.side, dragging.items.filter((entry) => !entry.dir), targetSide.path)
        dragRef.current = null
      }
    }
  }

  const renderPane = (name, ref) => {
    const dropColor = name === 'left' ? C.blue : C.green
    return h('div', {
      key: ref === firstPane ? 'first' : 'second', ref, 'data-swap': name,
      style: { flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', position: 'relative',
        borderRadius: 10, background: C.panel }
    },
      h(TetherTransferFilePane, { React, Glyph, api, postFs, C, StyledSelect, iconButton, ...sideProps(name) }),
      dropSide === name ? h('div', {
        style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', outline: '2px dashed ' + dropColor,
          outlineOffset: -2, background: 'color-mix(in srgb, ' + dropColor + ' 10%, transparent)',
          color: dropColor, fontSize: 12, pointerEvents: 'none', borderRadius: 10 }
      }, '松开，转移到这里') : null)
  }

  return h('div', { className: 'tether-transfer-page', style: { position: 'relative', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', padding: '12px 16px 16px', gap: TRANSFER_UI.space3, background: C.bg } },
    h('style', null, `
      @media (prefers-reduced-motion: no-preference) {
        .tether-swap-icon { transition: transform 240ms ${TRANSFER_UI.ease}; }
        .tether-transfer-page .tether-pop-in { animation: tether-transfer-pop-in 160ms ${TRANSFER_UI.ease}; }
        .tether-transfer-float { animation: tether-transfer-float-in 200ms ${TRANSFER_UI.ease}; }
      }
      @keyframes tether-transfer-pop-in {
        from { opacity: 0; transform: translateY(4px) scale(.98); }
      }
      @keyframes tether-transfer-float-in {
        from { opacity: 0; transform: translate3d(-50%, 10px, 0) scale(.98); }
        to { opacity: 1; transform: translate3d(-50%, 0, 0) scale(1); }
      }
    `),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: TRANSFER_UI.space3, flex: '0 0 auto', minHeight: 28 } },
      h('div', { style: { fontSize: TRANSFER_UI.titleLg, fontWeight: 600, color: C.ink, whiteSpace: 'nowrap' } }, '文件转移'),
      canOfferRelay ? h('button', { type: 'button', className: 'tether-hover',
        onClick: () => void onLocalRelay(relaySource, target.device),
        style: { height: 28, padding: '0 8px', border: 0, borderRadius: TRANSFER_UI.radiusSm, background: C.panel, color: C.sub, fontSize: TRANSFER_UI.fontSm } },
      '自动中转') : null,
      h('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: TRANSFER_UI.space2, color: C.mute, fontSize: TRANSFER_UI.fontXs } },
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
          h('span', { style: { width: 6, height: 6, borderRadius: TRANSFER_UI.radiusPill, background: C.blue } }),
          (devices.find((item) => item.device_id === leftDevice) || {}).name || '左侧'),
        h(Glyph, { name: 'transfer', size: TRANSFER_UI.iconControl }),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
          h('span', { style: { width: 6, height: 6, borderRadius: TRANSFER_UI.radiusPill, background: C.green } }),
          (devices.find((item) => item.device_id === rightDevice) || {}).name || '右侧'))),
    h('div', { style: { display: 'flex', gap: TRANSFER_UI.space2, flex: '1 1 auto', minHeight: 0 } },
      renderPane('left', panesSwapped ? secondPane : firstPane),
      h('button', {
        key: 'swap', type: 'button', onClick: swap, title: '交换两侧电脑', 'aria-label': '交换两侧电脑',
        className: 'tether-hover', disabled: !leftDevice || !rightDevice,
        style: { alignSelf: 'center', width: 28, height: 28, flex: '0 0 auto', display: 'grid', placeItems: 'center',
          position: 'relative', zIndex: 1, border: 0, borderRadius: TRANSFER_UI.radiusSm, background: C.soft, color: C.sub,
          cursor: leftDevice && rightDevice ? 'pointer' : 'default', opacity: leftDevice && rightDevice ? 1 : 0.4 }
      }, h('span', {
        className: 'tether-swap-icon', style: { display: 'grid', placeItems: 'center', transform: 'rotate(' + swapAnim * 180 + 'deg)' }
      }, h(Glyph, { name: 'swap', size: TRANSFER_UI.iconControl }))),
      renderPane('right', panesSwapped ? firstPane : secondPane)),
    (job || (sourceCount && target.path)) ? h('div', {
      'data-transfer-float': 'true',
      className: 'tether-glass tether-transfer-float' + (jobClosing ? ' is-closing' : ''),
      style: {
        position: 'absolute',
        left: '50%',
        bottom: TRANSFER_UI.space4,
        transform: jobClosing ? 'translate3d(-50%, 10px, 0) scale(0.98)' : 'translate3d(-50%, 0, 0) scale(1)',
        opacity: jobClosing ? 0 : 1,
        transition: 'transform 200ms ' + TRANSFER_UI.ease + ', opacity 200ms ' + TRANSFER_UI.ease,
        zIndex: 20,
        width: job ? 'min(360px, calc(100% - 32px))' : 'auto',
        display: 'flex',
        alignItems: 'center',
        gap: TRANSFER_UI.space3,
        padding: '8px 12px',
        borderRadius: TRANSFER_UI.radiusMd,
        boxShadow: 'var(--tether-glass-shadow, 0 12px 32px rgba(16, 24, 40, 0.18), 0 2px 6px rgba(16, 24, 40, 0.08))'
      }
    },
      job ? h(React.Fragment, null,
        h('span', { style: { display: 'inline-flex', color: job.state === 'error' ? C.red : C.blue, flex: '0 0 auto' } },
          h(Glyph, { name: 'transfer', size: TRANSFER_UI.iconControl })),
        h('div', { style: { flex: '1 1 auto', minWidth: 120, display: 'flex', alignItems: 'center', gap: TRANSFER_UI.space2 } },
          h('div', { style: { flex: '1 1 auto', height: 5, borderRadius: TRANSFER_UI.radiusPill, background: C.soft, overflow: 'hidden' } },
            h('div', { style: { width: progress + '%', height: '100%', background: job.state === 'error' ? C.red : C.blue, transition: 'width 150ms ease' } })),
          h('span', { className: 'tether-num', style: { fontSize: TRANSFER_UI.fontXs, color: C.ink, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }, metricText)),
        job.state === 'running'
          ? h('button', { type: 'button', onClick: cancel, title: '取消', 'aria-label': '取消', className: 'tether-hover', style: { width: 24, height: 24, flex: '0 0 auto', display: 'grid', placeItems: 'center', border: 0, borderRadius: TRANSFER_UI.radiusSm, background: 'transparent', color: C.sub, cursor: 'pointer' } }, h(Glyph, { name: 'stop', size: 13 }))
          : job.state === 'unconfirmed'
            ? h('button', { type: 'button', onClick: resumeNativeJob, title: '继续查询', 'aria-label': '继续查询', className: 'tether-hover', style: { width: 24, height: 24, flex: '0 0 auto', display: 'grid', placeItems: 'center', border: 0, borderRadius: TRANSFER_UI.radiusSm, background: 'transparent', color: C.blue, cursor: 'pointer' } }, h(Glyph, { name: 'refresh', size: 14 }))
            : null)
        : h(React.Fragment, null,
          h('span', { className: 'tether-num', style: { fontSize: TRANSFER_UI.fontSm, color: C.ink, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }, String(sourceCount)),
          h('button', {
            type: 'button', onClick: start, title: '转移到另一侧', 'aria-label': '转移到另一侧',
            className: 'tether-press',
            style: { width: 28, height: 28, flex: '0 0 auto', display: 'grid', placeItems: 'center', border: 0, borderRadius: TRANSFER_UI.radiusSm,
              background: C.blue, color: '#fff', cursor: 'pointer' }
          }, h(Glyph, { name: 'transfer', size: TRANSFER_UI.iconControl })))) : null,
    h(TetherMenu, {
      menu,
      onClose: () => setMenu(null),
      label: '文件转移操作'
    }, (activeMenu) => {
      const { side: name, item, tree, parentPath, device, isCurrent } = activeMenu
      const context = { tree, parentPath, device }
      const canCopy = !tree || !item.dir
      const canModify = !tree || !!parentPath
      const copyItems = (cut) => copySelection(name, cut, tree ? [item] : undefined)
      const actions = item ? [
        canCopy && ['复制', () => copyItems(false)],
        canCopy && ['剪切', () => copyItems(true)],
        ['复制路径', () => { void copyText(item.path).then((ok) => { if (onNotice) onNotice(ok ? '已复制路径' : '复制路径失败') }) }],
        canModify && ['重命名', () => {
          const current = side(name)
          const entry = tree ? item : current.entries.find((entry) => entry.path === current.selection[0])
          if (entry) openDialog('rename', entry.name, { side: name, item: entry, ...context })
        }],
        canModify && ['删除', () => deleteSelected(name, tree ? [item] : undefined, context)],
        ['刷新', () => tree ? refreshDirectory(device, item.dir ? item.path : parentPath) : refresh()]
      ] : [
        ['新建文件夹', () => openDialog('newFolder', '', { side: name })],
        ['新建文件', () => openDialog('newFile', '', { side: name })],
        clipboardRef.current ? ['粘贴到此处', () => pasteInto(name)] : null,
        ['复制当前路径', () => { void copyText(side(name).path).then((ok) => { if (onNotice) onNotice(ok ? '已复制当前路径' : '复制路径失败') }) }],
        ['刷新', refresh]
      ]
      return h('div', { style: { width: 160, userSelect: 'none' } }, actions.filter(Boolean).map(([label, action]) => h('button', {
        key: label, type: 'button', role: 'menuitem',
        title: tree ? undefined : (label === '复制' ? 'Ctrl+C' : (label === '剪切' ? 'Ctrl+X' : (label === '粘贴到此处' ? 'Ctrl+V' : undefined))),
        onClick: () => {
          setMenu(null)
          const current = side(name)
          if (current.device === device && (tree ? isCurrent() : current.path === parentPath)) action()
        },
        className: 'tether-hover',
        style: { display: 'block', width: '100%', padding: '6px 10px', border: 0, borderRadius: 6, background: 'transparent',
          color: C.ink, fontSize: 12, textAlign: 'left', cursor: 'pointer' }
      }, label)))
    }),
    drag ? h('div', {
      style: { position: 'fixed', left: drag.x + 12, top: drag.y + 12, zIndex: 2147483000, padding: '6px 10px',
        borderRadius: 6, background: C.primary, color: C.onPrimary, fontSize: 12, pointerEvents: 'none',
        boxShadow: '0 8px 24px rgba(16,24,40,.24)' }
    }, drag.items.length + ' 个文件') : null,
    (() => {
      if (dialog) dialogSnapshotRef.current = dialog
      const activeDialog = dialog || dialogSnapshotRef.current
      const title = !activeDialog ? '' : (
        activeDialog.kind === 'delete' ? '删除'
          : activeDialog.kind === 'conflict' ? '目标位置已有同名文件'
            : activeDialog.kind === 'rename' ? '重命名'
              : activeDialog.kind === 'newFolder' ? '新建文件夹' : '新建文件'
      )
      return h(ModalDialog, {
        open: !!dialog,
        onClose: closeDialog,
        onExited: () => { dialogSnapshotRef.current = null },
        label: title || '确认操作',
        width: 'min(380px, calc(100vw - 48px))',
        panelStyle: { display: 'grid', gap: 12, padding: 16, borderRadius: 16 }
      }, activeDialog ? h(React.Fragment, null,
        h('div', { style: { fontSize: 15, fontWeight: 600, color: 'var(--tether-dialog-ink, ' + C.ink + ')', textAlign: 'left' } }, title),
        activeDialog.kind === 'conflict'
          ? h('div', { style: { color: 'var(--tether-dialog-sub, ' + C.sub + ')', fontSize: 12.5, lineHeight: '19px', overflowWrap: 'anywhere' } },
            activeDialog.destination + ' 已存在。要覆盖它，还是保留两者？')
          : activeDialog.kind === 'delete'
            ? h('div', { style: { color: 'var(--tether-dialog-sub, ' + C.sub + ')', fontSize: 12.5, lineHeight: '19px', overflowWrap: 'anywhere' } },
              '将 ' + ((devices.find((entry) => entry.device_id === activeDialog.device) || {}).name || activeDialog.device)
                + ' 上的 ' + activeDialog.items.length + ' 个项目移到 .tether-trash？',
              h('div', { style: { marginTop: 4, color: 'var(--tether-dialog-mute, ' + C.mute + ')', fontSize: 11.5 } },
                activeDialog.items.length === 1 ? activeDialog.items[0].path : activeDialog.parentPath))
            : h('input', {
              id: 'tether-explorer-name', value: dialogText, autoFocus: true,
              onChange: (event) => setDialogText(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') void submitName() },
              style: { ...field, height: 32, width: '100%', borderRadius: 6, border: '1px solid var(--tether-dialog-border, ' + C.line + ')', background: C.input || C.bg, color: 'var(--tether-dialog-ink, ' + C.ink + ')' }
            }),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
          h('button', { type: 'button', onClick: closeDialog, className: 'tether-dialog-btn-cancel', style: { height: 30, padding: '0 12px', borderRadius: 6, cursor: 'pointer' } }, '取消'),
          activeDialog.kind === 'conflict'
            ? h(React.Fragment, null,
              h('button', { type: 'button', onClick: () => { const resolve = activeDialog.resolve; setDialog(null); resolve('keep') }, className: 'tether-dialog-btn-cancel', style: { height: 30, padding: '0 12px', borderRadius: 6, cursor: 'pointer' } }, '保留两者'),
              h('button', { type: 'button', onClick: () => { const resolve = activeDialog.resolve; setDialog(null); resolve('overwrite') }, className: 'tether-dialog-btn-primary', style: { height: 30, padding: '0 14px', borderRadius: 6, cursor: 'pointer' } }, '覆盖'))
            : h('button', {
              type: 'button',
              onClick: activeDialog.kind === 'delete' ? confirmDelete : submitName,
              'data-variant': activeDialog.kind === 'delete' ? 'destructive' : 'primary',
              className: activeDialog.kind === 'delete' ? 'tether-dialog-btn-danger' : 'tether-dialog-btn-primary',
              style: { height: 30, padding: '0 14px', borderRadius: 6, cursor: 'pointer' }
            }, activeDialog.kind === 'delete' ? '删除' : '确定'))) : null)
    })())
}
