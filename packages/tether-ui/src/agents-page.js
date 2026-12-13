import { createTerminalDock } from './terminal-dock.js'
import { TargetFileExplorer } from './target-file-explorer.js'
import { TetherFolderPickDialog } from './tether-folder-pick-dialog.js'
import { AgentHome } from './agents-home.js'
import { AgentCatalogView } from './agent-catalog.js'
import { readCatalog, writeCatalog, readHarnesses, writeHarnesses } from './agent-cache.js'
import { writeAccount } from './agent-account-cache.js'
import { readCodegPreferenceOverrides } from './settings-panel.js'

export const CODEG_EDITOR_PREFERENCES_KEY = 'tether.codegEditorPreferences'
const CODEG_EDITOR_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20]
const HERDR_TERMINAL_REQUEST = 'tether:herdr-terminal'
const HERDR_TERMINAL_REPLY = 'tether:herdr-terminal-reply'
const HERDR_TERMINAL_FIELDS = {
  start: ['cwd', 'cols', 'rows', 'herdr_agent_type', 'herdr_session_id', 'pending_pane_id', 'herdr_theme', 'herdr_work_mode'],
  poll: ['session_id', 'since'],
  write: ['session_id', 'data'],
  resize: ['session_id', 'cols', 'rows'],
  theme: ['session_id', 'herdr_theme'],
  stop: ['session_id', 'pane_id', 'cancel_pending'],
  project_index: ['action', 'terminal_id', 'folder_id', 'title', 'kind']
}
// The guest may only name one of these native DeepSeek commands and the
// arguments below; the host supplies the node token, device and active base.
const NATIVE_DSH_REQUEST = 'tether:native-dsh'
const NATIVE_DSH_REPLY = 'tether:native-dsh-reply'
const NODE_CLI_REQUEST = 'tether:node-cli-catalog'
const NODE_CLI_REPLY = 'tether:node-cli-catalog-reply'
const NODE_CLI_FIELDS = { list: ['fresh'], open: ['agentId', 'cwd', 'folderId'], reopen: ['terminalId', 'folderId'],
  bind_antigravity: ['path'], bind_cli: ['agentId', 'path'], reset_cli: ['agentId'], antigravity_login: [],
  antigravity_login_poll: ['terminalId', 'since'], antigravity_login_write: ['terminalId', 'data'],
  antigravity_login_resize: ['terminalId', 'cols', 'rows'], antigravity_login_stop: ['terminalId'],
  antigravity_login_browser: ['terminalId'] }

const ANTIGRAVITY_LOGIN_PROMPT = 'Open this link in a browser to log in with Google:'
const ANTIGRAVITY_REDIRECT = 'https://antigravity.google/oauth-callback'

export function antigravityLoginLinkReader() {
  const decoder = new TextDecoder()
  let tail = ''
  return (chunk, reset = false) => {
    if (reset) {
      decoder.decode()
      tail = ''
    }
    const lines = (tail + decoder.decode(chunk, { stream: true })).split('\n')
    tail = lines.pop() || ''
    if (tail.length > 8192) tail = ''
    let link = ''
    for (const line of lines) {
      let candidate = line.replace(/\x1b\[[0-9;]*m/g, '').trim()
      if (candidate.startsWith(ANTIGRAVITY_LOGIN_PROMPT)) {
        candidate = candidate.slice(ANTIGRAVITY_LOGIN_PROMPT.length).trim()
      }
      if (candidate.length > 8192 || !/^https:\/\/accounts\.google\.com\/[^\s\x00-\x1f\x7f]+$/.test(candidate)) continue
      try {
        const url = new URL(candidate)
        if (url.origin === 'https://accounts.google.com'
            && ['/o/oauth2/auth', '/o/oauth2/v2/auth'].includes(url.pathname)
            && !url.username && !url.password && !url.hash
            && url.searchParams.getAll('redirect_uri').length === 1
            && url.searchParams.get('redirect_uri') === ANTIGRAVITY_REDIRECT
            && url.searchParams.getAll('state').length === 1 && url.searchParams.get('state')
            && url.searchParams.getAll('scope').length === 1 && url.searchParams.get('scope')
            && url.searchParams.getAll('response_type').length === 1 && url.searchParams.get('response_type') === 'code'
            && url.searchParams.getAll('client_id').length === 1
            && /^[\w-]+\.apps\.googleusercontent\.com$/.test(url.searchParams.get('client_id') || '')) link = url.href
      } catch (_) { /* Incomplete or invalid authorization URL. */ }
    }
    return link
  }
}
function cliFileNames(names) {
  return Array.isArray(names)
    ? [...new Set(names.slice(0, 12).filter((name) => typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)))]
    : []
}
function isTargetExecutablePath(path) {
  return typeof path === 'string' && path.length <= 4096 && !path.includes('\0')
    && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path)
}
function isAntigravityCliPath(path) {
  return isTargetExecutablePath(path) && /[\\/]agy(?:\.exe)?$/i.test(path)
}
const NODE_CLI_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const NATIVE_DSH_FIELDS = {
  native_work_mode_connect: ["agentType", "workingDir", "sessionId", "preferredModeId", "preferredConfigValues", "instructions", "superWorkers"],
  native_dsh_capabilities: [],
  native_dsh_create: ['folderId'],
  native_dsh_prepare: ['folderId'],
  native_dsh_history: ['conversationId', 'afterSeq', 'recheckArchive'],
  native_dsh_prompt: ['conversationId', 'text', 'requestId'],
  native_dsh_fork: ['conversationId', 'folderId', 'turnId'],
  native_dsh_archive: ['conversationId'],
  native_dsh_settings: ['folderId', 'conversationId', 'selection', 'planActive']
}
const SESSION_RESTORE_RESULT = 'tether:session-restore-result'
const SESSION_RESTORE_MAX_IDS = 500
const SESSION_RESTORE_ID_MAX = 512

// The guest may only name sessions, never folders or paths: the Node decides
// which sessions exist, which folders they belong to, and which are restorable.
function normalizeSessionRestoreIds(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SESSION_RESTORE_MAX_IDS) return null
  const seen = new Set()
  const ids = []
  for (const value of raw) {
    if (typeof value !== 'string') return null
    const id = value.trim()
    if (!id || id.length > SESSION_RESTORE_ID_MAX || id.includes('\0')) return null
    if (!seen.has(id)) { seen.add(id); ids.push(id) }
  }
  return ids.length ? ids : null
}

function normalizeRestoredSessions(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const restored = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const externalId = typeof item.externalId === 'string' ? item.externalId.trim() : ''
    const path = typeof item.path === 'string' ? item.path.trim() : ''
    if (!externalId || externalId.length > SESSION_RESTORE_ID_MAX || !path || seen.has(externalId)) continue
    const folderId = Number(item.folderId)
    seen.add(externalId)
    restored.push({ externalId, folderId: Number.isFinite(folderId) ? folderId : 0, path })
  }
  return restored
}

function parseCodegEditorPreferences(raw) {
  if (!raw || typeof raw !== 'object') return null
  const { fontId, customFont, fontSize, ligatures, wordWrap } = raw
  if (typeof fontId !== 'string' || !/^[a-z0-9-]{1,48}$/.test(fontId)
      || typeof customFont !== 'string' || customFont.length > 64
      || !CODEG_EDITOR_FONT_SIZES.includes(fontSize)
      || typeof ligatures !== 'boolean' || typeof wordWrap !== 'boolean') return null
  return { fontId, customFont, fontSize, ligatures, wordWrap }
}

export function readCodegEditorPreferences() {
  try {
    return parseCodegEditorPreferences(JSON.parse(window.localStorage.getItem(CODEG_EDITOR_PREFERENCES_KEY)))
  } catch (_) { return null }
}

export function receiveCodegEditorPreferences(raw, initial, source) {
  const editorPreferences = parseCodegEditorPreferences(raw)
  if (!editorPreferences) return
  const current = readCodegEditorPreferences()
  if (initial && current) return
  const serialized = JSON.stringify(editorPreferences)
  if (serialized === JSON.stringify(current)) return
  try { window.localStorage.setItem(CODEG_EDITOR_PREFERENCES_KEY, serialized) } catch (_) {}
  window.dispatchEvent(new CustomEvent('tether-editor-preferences', { detail: { editorPreferences, source } }))
}

function readCodegAppearance() {
  let theme = 'system'
  let themeColor = 'neutral'
  let zoomLevel = 100
  let fontScale = 100
  let herdrTheme = null
  try { theme = window.localStorage.getItem('tether.theme') || 'system' } catch (_) {}
  try { themeColor = window.localStorage.getItem('tether.accent') || 'neutral' } catch (_) {}
  try { const z = Number(window.localStorage.getItem('tether.zoom')); if (Number.isFinite(z) && z >= 80) zoomLevel = z } catch (_) {}
  try { const fs = Number(window.localStorage.getItem('tether.fontScale')); if (Number.isFinite(fs) && fs >= 80) fontScale = fs } catch (_) {}
  try { herdrTheme = window.localStorage.getItem('tether.herdrTheme') } catch (_) {}
  return { type: 'tether:sync-settings', theme, themeColor, zoomLevel, fontScale, herdrTheme,
    ...readCodegPreferenceOverrides() }
}

// Keep browser geometry changes out of the workbench render loop. Hiding a
// tab keeps its web contents (including forms and history) alive until close.
export function CodegBrowserTabs({ React, controller, visible }) {
  const [tabs, setTabs] = React.useState([])
  React.useEffect(() => {
    controller.current = (update) => setTabs((previous) => {
      if (!update) return previous.length ? [] : previous
      const index = previous.findIndex((tab) => tab.id === update.id)
      if (update.closed) return index === -1 ? previous : previous.filter((_, i) => i !== index)
      if (index === -1) return update.hidden ? previous : [...previous, update]
      const tab = previous[index]
      if (Object.keys(update).every((field) => tab[field] === update[field])) return previous
      const next = previous.slice()
      next[index] = { ...tab, ...update }
      // A view remounted after a layout change starts its retry counter at 0.
      if (update.revision === 0 && tab.url === update.url) next[index].revision = tab.revision
      return next
    })
    return () => { controller.current = null }
  }, [controller])
  return tabs.map((tab) => React.createElement('webview', {
    key: 'browser:' + tab.id + ':' + tab.revision, title: '浏览器',
    partition: 'persist:tether-browser', src: tab.url,
    style: { position: 'absolute', left: tab.left, top: tab.top, width: tab.width, height: tab.height,
      visibility: visible && !tab.hidden ? 'visible' : 'hidden', border: 0, background: '#fff' }
  }))
}

export function createAgentsPage(props) {
  const { React, devices = [], localDevice = '', activeDevice = '', isActive = true } = props
  const online = devices.filter((item) => item && item.online)
  const initial = activeDevice
    || (localDevice && online.some((item) => item.device_id === localDevice) ? localDevice : '')
    || (online[0] && online[0].device_id) || ''
  const [targets, setTargets] = React.useState(() => initial ? [initial] : [])
  React.useEffect(() => {
    if (activeDevice) setTargets((current) => current.includes(activeDevice) ? current : [...current, activeDevice])
  }, [activeDevice])
  const h = React.createElement
  const onTargetChange = (target) => {
    if (target) setTargets((current) => current.includes(target) ? current : [...current, target])
    if (props.onDeviceChange) props.onDeviceChange(target)
  }
  return h('div', { style: { flex: '1 1 auto', minWidth: 0, minHeight: 0, position: 'relative', overflow: 'hidden' } },
    ...targets.map((target) => {
      const targetActive = target === activeDevice || (!activeDevice && target === initial)
      return h('div', {
        key: target,
        'aria-hidden': !targetActive ? 'true' : undefined,
        style: {
          position: 'absolute', inset: 0, display: 'flex', minWidth: 0, minHeight: 0,
          visibility: targetActive ? 'visible' : 'hidden',
          opacity: targetActive ? 1 : 0,
          pointerEvents: targetActive ? 'auto' : 'none',
          zIndex: targetActive ? 2 : -1
        }
      },
      h(AgentTargetPage, { ...props, isActive: isActive && targetActive, isCurrentTarget: targetActive,
        initialDevice: target, activeDevice: target, onDeviceChange: onTargetChange }))
    }))
}

// A pane can become visible before the Node's next background scan.
export function syncDeviceSessionIndex(post, device) {
  return post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_native_dsh',
    { command: 'native_dsh_sync', args: {} })
}

function AgentTargetPage({ React, Glyph, post, api, C, host, isActive = true, isCurrentTarget = true, devices = [], localDevice = '', activeDevice = '', initialDevice = '', onDeviceChange, onOpenWorkbench, onOpenSystemSettings, onError, codegSettingsRequest, onCodegSettingsSettled }) {
  const h = React.createElement
  const online = devices.filter((item) => item && item.online)
  const initial = initialDevice || activeDevice
    || (localDevice && online.some((item) => item.device_id === localDevice) ? localDevice : '')
    || (online[0] && online[0].device_id) || ''
  const device = initial
  const [harnesses, setHarnesses] = React.useState(() => readHarnesses(initial) || [])
  const [detecting, setDetecting] = React.useState(false)
  const [session, setSession] = React.useState('')
  const [items, setItems] = React.useState([])
  const [input, setInput] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [ready, setReady] = React.useState(false)
  const [agent, setAgent] = React.useState(null)
  const [models, setModels] = React.useState([])
  const [model, setModel] = React.useState('')
  const [commands, setCommands] = React.useState([])
  const [pending, setPending] = React.useState([])
  const [tabs, setTabs] = React.useState([])
  const [picking, setPicking] = React.useState(false)
  const [modelOpen, setModelOpen] = React.useState(false)
  const [catalogOpen, setCatalogOpen] = React.useState(false)
  const [catalog, setCatalog] = React.useState(() => readCatalog(initial))
  const [catalogBusy, setCatalogBusy] = React.useState(false)
  const [catalogError, setCatalogError] = React.useState('')
  const [catalogRefreshing, setCatalogRefreshing] = React.useState(false)
  const catalogRequestRef = React.useRef(null)
  const refreshCodegRef = React.useRef(false)
  const [installing, setInstalling] = React.useState('')
  const [herdrCapability, setHerdrCapability] = React.useState(null)
  const herdrAvailable = herdrCapability?.device === device && herdrCapability?.supported
  const herdrInstalled = herdrCapability?.device === device && herdrCapability?.installed
  const [magpieStatus, setMagpieStatus] = React.useState(null)
  const [extensionsOverview, setExtensionsOverview] = React.useState(null)
  const [panes, setPanes] = React.useState([])
  const [activePane, setActivePane] = React.useState('')
  const browserTabs = React.useRef(null)
  const [workspaceOpen, setWorkspaceOpen] = React.useState(false)
  const [homeOpen, setHomeOpen] = React.useState(false)
  const [homeError, setHomeError] = React.useState('')
  const [homeRetry, setHomeRetry] = React.useState(0)
  const [serviceCatalog, setServiceCatalog] = React.useState(null)
  const [serviceCatalogBusy, setServiceCatalogBusy] = React.useState(false)
  const [serviceOpening, setServiceOpening] = React.useState(false)
  const [serviceView, setServiceView] = React.useState(null)
  const [serviceFrameState, setServiceFrameState] = React.useState('loading')
  // { targetId, origin, token } for the embedded Codeg guest; the token rides
  // the runtime's own token.html entry URL and is injected before the login
  // route can ask for it again.
  const [codegGuestAuth, setCodegGuestAuth] = React.useState(null)
  const desktopWebviewRef = React.useRef(null)
  const codegWebviewRef = React.useRef(null)
  const codegBridgeRef = React.useRef(null)
  const codegScopeRef = React.useRef(null)
  const codegPane = panes.find((pane) => pane.key === 'codeg:home' && pane.targetId === device
    && (pane.kind === 'web' || (pane.service?.serviceId === 'codeg' && pane.service.targetId === device)))
  const codegServiceView = codegPane?.service
  const codegOpenRevisionValue = codegServiceView?.openRevision ?? 0
  const codegEndpoint = codegPane?.service?.endpoint || codegPane?.url
  const settingsRequestId = isActive && codegSettingsRequest?.targetId === device ? codegSettingsRequest.id : ''
  const settingsMessageType = codegSettingsRequest?.kind === 'editor'
    ? 'tether:open-editor-settings' : codegSettingsRequest?.kind === 'preferences'
      ? 'tether:open-preferences-settings' : 'tether:open-delegation-settings'
  const accountPaneVisible = !!(isActive && isCurrentTarget && workspaceOpen && codegPane && activePane === codegPane.key)
  codegScopeRef.current = { pane: codegPane, isCurrentTarget, accountPaneVisible, settingsRequestId, settingsMessageType, post,
    openSystemSettings: isActive && isCurrentTarget ? onOpenSystemSettings : null }

  const matchesCodegGuest = (binding) => {
    if (!binding?.element || codegScopeRef.current.pane !== binding.pane) return false
    const element = binding.pane.kind === 'web' ? runtimeFrame.current : codegWebviewRef.current
    return element === binding.element
  }
  const bindCodegGuest = (element, pane, origin) => {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    const binding = { element, pane, origin, token, seedOffered: false }
    if (!matchesCodegGuest(binding)) return null
    codegBridgeRef.current = binding
    return binding
  }
  const editorSettingsFor = (binding) => {
    const saved = readCodegEditorPreferences()
    binding.seedOffered = !saved && codegScopeRef.current.isCurrentTarget
    return {
      editorBinding: binding.token,
      ...(saved || binding.seedOffered ? { editorPreferences: saved } : {})
    }
  }
  const acceptEditorPreferences = (element, token, raw, initial) => {
    const binding = codegBridgeRef.current
    if (!codegScopeRef.current.isCurrentTarget || !matchesCodegGuest(binding)
        || binding.element !== element || binding.token !== token
        || (initial ? !binding.seedOffered : !readCodegEditorPreferences())) return
    receiveCodegEditorPreferences(raw, initial, element)
  }
  const sendEditorSettings = (binding, settings) => {
    const payload = { type: 'tether:sync-settings', ...settings }
    if (binding.pane.kind === 'web') {
      binding.element.contentWindow?.postMessage(payload, binding.origin)
    } else {
      const script = 'location.origin === ' + JSON.stringify(binding.origin)
        + ' && window.postMessage(' + JSON.stringify(payload) + ', location.origin)'
      void binding.element.executeJavaScript(script).catch(() => {})
    }
  }
  React.useEffect(() => {
    const onChange = (event) => {
      const binding = codegBridgeRef.current
      if (!matchesCodegGuest(binding) || event.detail.source === binding.element) return
      sendEditorSettings(binding, { editorBinding: binding.token, editorPreferences: event.detail.editorPreferences })
    }
    window.addEventListener('tether-editor-preferences', onChange)
    return () => window.removeEventListener('tether-editor-preferences', onChange)
  }, [])
  React.useEffect(() => {
    const binding = codegBridgeRef.current
    if (isCurrentTarget && matchesCodegGuest(binding)) sendEditorSettings(binding, editorSettingsFor(binding))
  }, [isCurrentTarget])
  const codegOpenRevision = React.useRef(0)
  const codegRedirected = React.useRef('')
  const handledAgentLaunchRequests = React.useRef(new Set())
  const handledAgentAccountRequests = React.useRef(new Set())
  const accountChallenge = React.useRef(null)
  const qoderChallenge = React.useRef(null)
  const cancelAccountChallenge = (challenge) => {
    if (!challenge) return
    if (accountChallenge.current === challenge) accountChallenge.current = null
    void window.tetherApp?.cancelCodexAccountLogin?.(challenge.device, challenge.requestId)?.catch(() => {})
  }
  const cancelQoderChallenge = (challenge) => {
    if (!challenge) return
    if (qoderChallenge.current === challenge) qoderChallenge.current = null
    return window.tetherApp?.cancelQoderAccountLogin?.(challenge.device, challenge.requestId)?.catch(() => {})
  }
  React.useEffect(() => () => {
    cancelAccountChallenge(accountChallenge.current)
    void cancelQoderChallenge(qoderChallenge.current)
  }, [device, accountPaneVisible, codegPane])
  const AGENT_ACCOUNT_BRIDGE_OPS = {
    list: 'agents_accounts',
    save: 'agents_account_save',
    switch: 'agents_account_switch',
    delete: 'agents_account_delete',
    login_start: 'agents_account_login_start',
    login_status: 'agents_account_login_status',
    login_cancel: 'agents_account_login_cancel',
    logout: 'agents_account_logout',
    probe: 'agents_account_probe',
    target_status: 'agents_account_status',
    qoder_auth_start: 'agents_qoder_auth',
    qoder_auth_probe: 'agents_qoder_auth',
    qoder_auth_status: 'agents_qoder_auth',
    qoder_auth_cancel: 'agents_qoder_auth'
  }
  const runAgentAccountsBridge = async ({ id, op, agent: agentName = '', args = {}, mode, source, guest }) => {
    const fsOp = AGENT_ACCOUNT_BRIDGE_OPS[String(op || '')]
    const pane = codegScopeRef.current.pane
    const element = mode === 'iframe' ? runtimeFrame.current : guest
    const sameGuest = () => codegScopeRef.current.accountPaneVisible && codegScopeRef.current.pane === pane &&
      (mode === 'iframe' ? runtimeFrame.current === element && source === element?.contentWindow
        : guest && guest === codegWebviewRef.current)
    const sendReply = (reply) => {
      if (!sameGuest()) return
      if (mode === 'iframe') {
        try {
          const frame = runtimeFrame.current
          if (source && (!frame || source === frame.contentWindow) && typeof source.postMessage === 'function') {
            source.postMessage(reply, '*')
          }
        } catch (_) {}
      } else if (guest && guest === codegWebviewRef.current && typeof guest.executeJavaScript === 'function') {
        try { void guest.executeJavaScript('window.postMessage(' + JSON.stringify(reply) + ", '*')").catch(() => {}) } catch (_) {}
      }
    }
    if (!fsOp || !device || !sameGuest()) {
      sendReply({ type: 'tether:agent-accounts-result', id, ok: false, error: fsOp ? '目标设备未就绪' : '不支持的账号操作' })
      return
    }
    try {
      const body = { ...(args && typeof args === 'object' ? args : {}) }
      if (agentName && body.id == null) body.id = String(agentName)
      const fsBase = '/api/devices/' + encodeURIComponent(device) + '/fs/'
      if (body.login_id == null && typeof body.loginId === 'string') body.login_id = body.loginId
      delete body.loginId
      if (op === 'target_status') {
        if (typeof body.id !== 'string' || body.id !== agentName) throw new Error('目标 Agent 无效')
        const data = await post(fsBase + fsOp, { id: body.id })
        if (data?.device_id !== device || data?.agent_id !== body.id) throw new Error('目标 Agent 已切换')
        const { state, installed, login_mode, codeg_agent_type } = data
        sendReply({ type: 'tether:agent-accounts-result', id, ok: true,
          data: { state, installed, login_mode, codeg_agent_type } })
        return
      }
      if (op.startsWith('qoder_auth_')) {
        const action = op.slice('qoder_auth_'.length)
        const challenge = qoderChallenge.current
        let data
        if (action === 'start') {
          const start = window.tetherApp?.startQoderAccountLogin
          if (!start) throw new Error('请在 Tether APP 内登录 Qoder')
          await cancelQoderChallenge(challenge)
          if (!sameGuest()) return
          const binding = { element, device, requestId: id }
          qoderChallenge.current = binding
          try {
            data = await start(device, id)
          } catch (error) {
            await cancelQoderChallenge(binding)
            throw error
          }
          if (!sameGuest() || qoderChallenge.current !== binding) {
            await cancelQoderChallenge(binding)
            return
          }
          binding.loginId = data?.loginId
          if (data?.status !== 'pending') await cancelQoderChallenge(binding)
        } else if (action === 'probe') {
          data = await post(fsBase + fsOp, { action })
        } else {
          const matches = challenge && challenge.element === element && (
            (body.login_id && body.login_id === challenge.loginId) ||
            (action === 'cancel' && body.startRequestId === challenge.requestId)
          )
          if (!matches) throw new Error('该 Qoder 登录请求已结束')
          if (action === 'cancel') {
            await cancelQoderChallenge(challenge)
            data = { device_id: device, loginId: challenge.loginId || challenge.requestId, status: 'cancelled' }
          } else {
            data = await post(fsBase + fsOp, { action, login_id: challenge.loginId })
            if (qoderChallenge.current !== challenge) return
            if (data?.status !== 'pending') await cancelQoderChallenge(challenge)
          }
        }
        if ((data?.device_id || data?.deviceId) !== device) throw new Error('Qoder 登录设备已切换')
        const { loginId, status, region, installed, logged_in, version, error } = data
        sendReply({ type: 'tether:agent-accounts-result', id, ok: true,
          data: { loginId, status, region, installed, logged_in,
            version: typeof version === 'string' && /^v?\d+\.\d+\.\d+([\w.+-]+)?$/.test(version) ? version : undefined,
            error: error ? 'probe_failed' : undefined } })
        return
      }
      const challenge = accountChallenge.current
      const existingChallenge = op === 'login_status' || op === 'login_cancel'
      const matchesChallenge = !!challenge && challenge.element === element && (
        (!!body.login_id && challenge.loginId === body.login_id) ||
        (op === 'login_cancel' && body.startRequestId === challenge.requestId))
      if (existingChallenge && !matchesChallenge) {
        throw new Error('该登录请求已结束，请重新发起')
      }
      let data
      if (op === 'login_start' && body.id === 'codex') {
        cancelAccountChallenge(challenge)
        const binding = { element, device, requestId: id }
        accountChallenge.current = binding
        try {
          const start = window.tetherApp?.startCodexAccountLogin
          if (!start) throw new Error('请在 Tether APP 或目标设备的 Codex 官方入口登录')
          data = await start(device, body.profile || '', body.mode === 'loopback' ? 'loopback' : 'device', id)
          binding.loginId = data?.loginId
          if (!sameGuest() || accountChallenge.current !== binding) {
            cancelAccountChallenge(binding)
            return
          }
          if (!binding.loginId) accountChallenge.current = null
        } catch (error) {
          if (accountChallenge.current === binding) accountChallenge.current = null
          throw error
        }
      } else {
        if (op === 'login_cancel') {
          await window.tetherApp.cancelCodexAccountLogin(device, challenge.requestId)
          data = { status: 'cancelled' }
        } else {
          data = await post(fsBase + fsOp, body)
        }
        if (existingChallenge) {
          if (accountChallenge.current !== challenge) return
          if (data?.status !== 'pending') cancelAccountChallenge(challenge)
        }
      }
      sendReply({ type: 'tether:agent-accounts-result', id, ok: true, data })
    } catch (error) {
      const message = String(op).startsWith('qoder_auth_')
        ? '目标 Qoder 登录操作未完成'
        : String((error && error.message) || error || '操作失败')
      sendReply({ type: 'tether:agent-accounts-result', id, ok: false, error: message })
    }
  }
  const MAGPIE_CONTROL_OPS = {
    status: 'magpie_status',
    start: 'magpie_start',
    stop: 'magpie_stop'
  }
  const runMagpieControlBridge = async ({ id, op = 'status', mode, source, guest }) => {
    const fsOp = MAGPIE_CONTROL_OPS[String(op || 'status')]
    const sendReply = (reply) => {
      if (mode === 'iframe') {
        try {
          const frame = runtimeFrame.current
          if (source && (!frame || source === frame.contentWindow) && typeof source.postMessage === 'function') {
            source.postMessage(reply, '*')
          }
        } catch (_) {}
      } else if (guest && guest === codegWebviewRef.current && typeof guest.executeJavaScript === 'function') {
        try { void guest.executeJavaScript('window.postMessage(' + JSON.stringify(reply) + ", '*')").catch(() => {}) } catch (_) {}
      }
    }
    if (!fsOp || !device) {
      sendReply({ type: 'tether:magpie-control', id, ok: false, error: fsOp ? '目标设备未就绪' : '不支持的 Magpie 操作' })
      return
    }
    try {
      const data = await post('/api/devices/' + encodeURIComponent(device) + '/fs/' + fsOp, {})
      const nextStatus = (data && typeof data === 'object' && data.magpie && typeof data.magpie === 'object')
        ? data.magpie
        : (data && typeof data === 'object' ? data : null)
      if (nextStatus) setMagpieStatus(nextStatus)
      sendReply({ type: 'tether:magpie-control', id, ok: true, status: nextStatus })
    } catch (error) {
      sendReply({ type: 'tether:magpie-control', id, ok: false, error: String((error && error.message) || error || 'Magpie 操作失败') })
    }
  }
  // Relink a batch of DeepSeek sessions to their original Tether project before
  // the upstream importer runs. The guest only supplies session ids; the device,
  // pane and guest element are re-checked here, and the Node is the authority on
  // which folders exist. Only an unknown fs operation (older Node) reports
  // `unsupported` so the guest may fall back to the plain import; every other
  // failure is a hard failure, because the restore may already have landed.
  const runSessionRestoreBridge = async ({ id, sessionIds, mode, source, guest }) => {
    const pane = codegScopeRef.current.pane
    const element = mode === 'iframe' ? runtimeFrame.current : guest
    const sameGuest = () => codegScopeRef.current.isCurrentTarget && codegScopeRef.current.pane === pane &&
      (mode === 'iframe'
        ? runtimeFrame.current === element && source === element?.contentWindow
        : guest && guest === codegWebviewRef.current)
    const sendReply = (reply) => {
      if (!sameGuest()) return
      if (mode === 'iframe') {
        try {
          const frame = runtimeFrame.current
          if (source && (!frame || source === frame.contentWindow) && typeof source.postMessage === 'function') {
            source.postMessage({ type: SESSION_RESTORE_RESULT, id, ...reply }, '*')
          }
        } catch (_) {}
      } else if (guest && guest === codegWebviewRef.current && typeof guest.executeJavaScript === 'function') {
        try { void guest.executeJavaScript('window.postMessage(' + JSON.stringify({ type: SESSION_RESTORE_RESULT, id, ...reply }) + ", '*')").catch(() => {}) } catch (_) {}
      }
    }
    const ids = normalizeSessionRestoreIds(sessionIds)
    if (!sameGuest()) return
    if (!device) {
      sendReply({ ok: false, error: { code: 'failed', message: '目标设备未就绪' } })
      return
    }
    if (!ids) {
      sendReply({ ok: false, error: { code: 'failed', message: '会话列表无效' } })
      return
    }
    try {
      const data = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_restore_linked_sessions', { sessionIds: ids })
      sendReply({ ok: true, restored: normalizeRestoredSessions(data && data.restored) })
    } catch (error) {
      const status = Number(error && error.status) || 0
      const code = error && error.code
      const unsupported = code === 'bad_op' || status === 404 || status === 405 || status === 501
      sendReply({ ok: false, error: {
        code: unsupported ? 'unsupported' : 'failed',
        message: String((error && error.message) || error || '恢复会话失败')
      } })
    }
  }
  // An open tether:pick-folder request from the embedded Codeg page:
  // { id, mode: 'iframe' | 'webview', source, kind: 'folder' | 'file', multiple, cliPathInput }.
  // The reply goes back over the same channel the request came from — a frame's
  // postMessage, or a window message dispatched inside the webview guest.
  const [folderPick, setFolderPick] = React.useState(null)
  React.useEffect(() => {
    setFolderPick((current) => {
      if (!current) return null
      if (current.deviceId === device && current.openRevision === codegOpenRevisionValue) return current
      const payload = { type: 'tether:pick-folder-result', id: current.id, cancelled: true }
      if (current.mode === 'iframe') {
        try { if (current.source && typeof current.source.postMessage === 'function') current.source.postMessage(payload, '*') } catch (_) {}
      } else if (current.guest && typeof current.guest.executeJavaScript === 'function') {
        try { void current.guest.executeJavaScript("window.postMessage(" + JSON.stringify(payload) + ", '*')").catch(() => {}) } catch (_) {}
      }
      return null
    })
  }, [device, codegOpenRevisionValue])
  // Answer an open pick request. `value` is the chosen path, or an array of
  // paths for a multi-selection; an empty answer is a cancel, and the guest
  // treats both the same way. `paths` carries the whole answer so a file
  // multi-pick arrives intact, while `path` keeps the single-folder answer
  // readable by the first version of the bridge.
  const closeFolderPick = (value) => {
    const request = folderPick
    if (!request) return
    setFolderPick(null)
    const chosen = (Array.isArray(value) ? value : [value])
      .map((item) => typeof item === 'string' ? item.trim() : '')
      .filter(Boolean)
    const stillCurrent = request.deviceId === device
      && request.openRevision === codegOpenRevisionValue
    const payload = (chosen.length && stillCurrent)
      ? { type: 'tether:pick-folder-result', id: request.id, path: chosen[0], paths: chosen }
      : { type: 'tether:pick-folder-result', id: request.id, cancelled: true }
    if (request.mode === 'iframe') {
      try {
        const frame = runtimeFrame.current
        if (request.source && (!frame || request.source === frame.contentWindow)
            && typeof request.source.postMessage === 'function') {
          request.source.postMessage(payload, '*')
        }
      } catch (_) { /* the frame is gone */ }
      return
    }
    const guest = request.guest
    if (!guest || guest !== codegWebviewRef.current || typeof guest.executeJavaScript !== 'function') return
    // The guest cannot postMessage across the webview boundary, so the answer is
    // dispatched inside it. JSON.stringify is the only value inserted here; the
    // rest of the script is fixed.
    try {
      void guest.executeJavaScript("window.postMessage(" + JSON.stringify(payload) + ", '*')").catch(() => {})
    } catch (_) { /* the guest is gone */ }
  }
  const [workbenchLoginRequired, setWorkbenchLoginRequired] = React.useState(false)
  const [workbenchLoginBusy, setWorkbenchLoginBusy] = React.useState(false)
  const [cwd, setCwd] = React.useState('')
  const since = React.useRef(0)
  const sessionRef = React.useRef('')
  const tabCache = React.useRef({})
  const transcriptRef = React.useRef(null)
  const modelRef = React.useRef(null)
  const prefetchedAccounts = React.useRef('')

  const updateTab = (id, patch) => setTabs((current) => current.map((tab) => tab.id === id ? { ...tab, ...patch } : tab))
  const saveTab = () => {
    const id = sessionRef.current
    if (!id) return
    tabCache.current[id] = { items, ready, agent, models, model, commands, pending, cwd, since: since.current }
  }
  const loadTab = (id) => {
    const cached = tabCache.current[id] || {}
    sessionRef.current = id
    setSession(id)
    setItems(cached.items || [])
    setReady(!!cached.ready)
    setAgent(cached.agent || null)
    setModels(cached.models || [])
    setModel(cached.model || '')
    setCommands(cached.commands || [])
    setPending(cached.pending || [])
    setCwd(cached.cwd || '')
    setInput('')
    setModelOpen(false)
    since.current = Number(cached.since) || 0
    setPicking(false)
  }
  const clearSession = () => {
    sessionRef.current = ''
    setSession('')
    setReady(false)
    setAgent(null)
    setModels([])
    setModel('')
    setCommands([])
    setPending([])
    setItems([])
    setCwd('')
    setInput('')
    setModelOpen(false)
    since.current = 0
  }
  const addItem = (item) => setItems((current) => [...current, { at: Date.now(), ...item }])
  const appendAssistant = (text) => setItems((current) => {
    const last = current[current.length - 1]
    if (last && last.kind === 'assistant' && last.streaming) {
      return [...current.slice(0, -1), { ...last, text: last.text + text }]
    }
    return [...current, { kind: 'assistant', text, streaming: true, at: Date.now() }]
  })
  const appendThought = (text) => setItems((current) => {
    const last = current[current.length - 1]
    if (last && last.kind === 'thought' && last.streaming) {
      return [...current.slice(0, -1), { ...last, text: last.text + text }]
    }
    return [...current, { kind: 'thought', text, streaming: true, at: Date.now() }]
  })
  const finishStreaming = () => setItems((current) => {
    let next = current
    const last = next[next.length - 1]
    if (last && last.kind === 'assistant' && last.streaming) {
      next = [...next.slice(0, -1), { ...last, streaming: false }]
    }
    const tail = next[next.length - 1]
    if (tail && tail.kind === 'thought' && tail.streaming) {
      next = [...next.slice(0, -1), { ...tail, streaming: false }]
    }
    return next
  })

  const fail = (error) => {
    const message = String((error && error.message) || error || 'Agents 操作失败')
    finishStreaming()
    addItem({ kind: 'error', text: message })
    if (onError) onError(error)
  }

  const detect = async (id) => {
    if (!id) return
    const cached = readHarnesses(id)
    if (cached) setHarnesses(cached)
    else setDetecting(true)
    try {
      const result = await post('/api/devices/' + encodeURIComponent(id) + '/fs/acp_detect', {})
      const list = Array.isArray(result && result.harnesses) ? result.harnesses : []
      setHarnesses(list)
      writeHarnesses(id, list)
    } catch (_) {
      if (!cached) setHarnesses([])
    } finally {
      setDetecting(false)
    }
  }

  const loadCatalog = async (force = false) => {
    if (!device) return
    const cached = readCatalog(device)
    if (force) {
      setCatalogRefreshing(true)
      setCatalogError('')
    }
    if (!catalogRequestRef.current) {
      if (cached) setCatalog(cached)
      else setCatalogBusy(true)
      const path = '/api/devices/' + encodeURIComponent(device) + '/fs/agents_catalog'
      catalogRequestRef.current = (async () => {
        let result
        try {
          result = await post(path, { fresh: true })
        } catch (_) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          result = await post(path, { fresh: false })
        }
        if (result && readCatalog(device) === cached && JSON.stringify(result) !== JSON.stringify(cached)) {
          writeCatalog(device, result)
          setCatalog(result)
        }
        setCatalogError('')
      })().finally(() => {
        catalogRequestRef.current = null
        setCatalogBusy(false)
      })
    }
    try {
      await catalogRequestRef.current
    } catch (error) {
      if (force && !cached) setCatalogError(String((error && (error.message || error.code)) || '读取失败'))
    } finally {
      if (force) setCatalogRefreshing(false)
    }
  }

  const notifyCodegCatalogRefresh = () => {
    if (!codegPane || !codegEndpoint) return
    const origin = (typeof window !== 'undefined' && window.location?.href ? new URL(codegEndpoint, window.location.href) : new URL(codegEndpoint)).origin
    if (codegPane.kind === 'web') {
      const frame = runtimeFrame.current
      if (!frame?.contentWindow || !workspaceOpen) return
      try {
        if (frame.contentWindow.location.origin !== origin) return
        frame.contentWindow.dispatchEvent(new Event('focus'))
      } catch (_) {
        frame.contentWindow.focus()
      }
    } else {
      const guest = codegWebviewRef.current
      if (!guest) return
      // Reuse Codeg's focus listener without moving focus out of the shell.
      const script = 'location.origin === ' + JSON.stringify(origin) + " && window.dispatchEvent(new Event('focus'))"
      try {
        void guest.executeJavaScript(script).then((notified) => {
          if (notified) refreshCodegRef.current = false
        }).catch(() => {})
      } catch (_) { /* guest is attaching */ }
      return
    }
    refreshCodegRef.current = false
  }

  React.useEffect(() => { void detect(device) }, [device])
  React.useEffect(() => {
    if (!isActive || !device) return undefined
    const doc = typeof document === 'undefined' ? null : document
    const refresh = () => {
      if (!doc || doc.visibilityState !== 'hidden') void loadCatalog()
    }
    refresh()
    window.addEventListener('focus', refresh)
    if (doc) doc.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      if (doc) doc.removeEventListener('visibilitychange', refresh)
    }
  }, [isActive, device, homeOpen])
  React.useEffect(() => {
    let cancelled = false
    if (!device) return undefined
    void post('/api/devices/' + encodeURIComponent(device) + '/fs/terminal_shells', {})
      .then((result) => {
        if (cancelled) return
        const list = (result && Array.isArray(result.shells) ? result.shells : [])
        setHerdrCapability({
          device,
          installed: result?.herdr_installed === true || list.some((item) => item.id === 'herdr' && item.available),
          supported: result?.herdr_pending_panes === 1,
        })
      })
      .catch(() => { if (!cancelled) setHerdrCapability(null) })
    return () => { cancelled = true }
  }, [device])

  React.useEffect(() => {
    if (!modelOpen) return undefined
    if (typeof document === 'undefined') return undefined
    const close = (event) => {
      if (modelRef.current && !modelRef.current.contains(event.target)) setModelOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [modelOpen])

  React.useEffect(() => {
    if (!device || !catalog) return
    const agents = (catalog.agents || []).filter((item) => item && item.available && item.accounts)
    if (!agents.length) return
    const key = device + ':' + agents.map((item) => item.id).join(',')
    if (prefetchedAccounts.current === key) return
    prefetchedAccounts.current = key
    for (const item of agents.slice(0, 8)) {
      void post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_accounts', { id: item.id, fresh: false })
        .then((result) => { if (result) writeAccount(device, item.id, result) })
        .catch(() => {})
    }
  }, [device, catalog])

  const closeTab = async (id) => {
    if (!id) return
    const remaining = tabs.filter((tab) => tab.id !== id)
    delete tabCache.current[id]
    setTabs(remaining)
    if (sessionRef.current === id) {
      if (remaining.length) loadTab(remaining[remaining.length - 1].id)
      else { clearSession(); setHomeOpen(true) }
    }
    try {
      await post('/api/devices/' + encodeURIComponent(device) + '/fs/acp_stop', { session_id: id })
    } catch (_) { /* node may have already closed the session */ }
  }

  const stop = async () => { await closeTab(sessionRef.current) }

  const selectTab = (id) => {
    if (!id) return
    setHomeOpen(false)
    if (id === sessionRef.current) return
    saveTab()
    loadTab(id)
  }

  const start = async (item) => {
    if (!item || busy) return
    saveTab()
    setBusy(true)
    try {
      const result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/acp_start',
        { harness: item.id })
      if (!result || typeof result.session_id !== 'string') throw new Error('Agent 没有返回会话标识')
      const name = item.name || item.id
      sessionRef.current = result.session_id
      since.current = 0
      setPending([])
      setReady(false)
      setAgent(null)
      setModels([])
      setModel('')
      setCommands([])
      setSession(result.session_id)
      setCwd(result.cwd || '')
      setHomeOpen(false)
      setInput('')
      setPicking(false)
      setModelOpen(false)
      setItems([
        { kind: 'system', text: '正在启动 ' + name + '…' },
        ...(result.cwd ? [{ kind: 'system', text: result.cwd }] : [])
      ])
      setTabs((current) => [...current, { id: result.session_id, name, harness: item.id, status: 'starting' }])
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  const send = async (event) => {
    if (event) event.preventDefault()
    const text = input
    if (!session || !text.trim()) return
    setInput('')
    finishStreaming()
    addItem({ kind: 'user', text })
    try {
      await post('/api/devices/' + encodeURIComponent(device) + '/fs/acp_prompt', {
        session_id: session, text
      })
    } catch (error) {
      fail(error)
    }
  }

  const reply = async (requestId, optionId) => {
    if (!session) return
    setPending((current) => current.filter((item) => item.requestId !== requestId))
    try {
      await post('/api/devices/' + encodeURIComponent(device) + '/fs/acp_reply', {
        session_id: session, request_id: requestId,
        outcome: { outcome: 'selected', optionId }
      })
    } catch (error) {
      fail(error)
    }
  }

  const changeModel = async (modelId) => {
    if (!session || !modelId) return
    setModel(modelId)
    setModelOpen(false)
    finishStreaming()
    const label = (models.find((item) => item.modelId === modelId) || {}).name || modelId
    addItem({ kind: 'system', text: '模型切换为 ' + label })
    try {
      await post('/api/devices/' + encodeURIComponent(device) + '/fs/acp_set_model', {
        session_id: session, model: modelId
      })
    } catch (error) {
      fail(error)
    }
  }

  React.useEffect(() => {
    if (!session || !isActive) return undefined
    let disposed = false
    let inFlight = false
    const tick = async () => {
      if (disposed || inFlight) return
      inFlight = true
      try {
        const result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/acp_poll',
          { session_id: session, since: since.current })
        if (disposed || !result) return
        since.current = Number(result.next) || since.current
        for (const item of result.events || []) {
          const event = item.event || {}
          if (event.type === 'notification' && event.method === 'session/update') {
            const update = (event.params && event.params.update) || {}
            const content = update.content || {}
            if (update.sessionUpdate === 'agent_message_chunk' && content.type === 'text') {
              appendAssistant(content.text)
            } else if (update.sessionUpdate === 'agent_thought_chunk' && content.type === 'text') {
              appendThought(content.text)
            } else if (update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
              setCommands(update.availableCommands.filter((entry) => entry && entry.name).slice(0, 12))
            } else if (update.sessionUpdate === 'tool_call') {
              finishStreaming()
              addItem({ kind: 'tool', id: update.toolCallId, title: update.title || '工具调用',
                status: update.status || 'running', detail: toolDetail(update) })
            } else if (update.sessionUpdate === 'tool_call_update') {
              setItems((current) => current.map((item) => item.kind === 'tool' && item.id === update.toolCallId
                ? { ...item, status: update.status || item.status, title: update.title || item.title,
                    detail: toolDetail(update) || item.detail }
                : item))
            } else if (update.sessionUpdate === 'plan' && Array.isArray(update.entries)) {
              finishStreaming()
              addItem({ kind: 'plan', entries: update.entries.map((entry) => entry.content || entry.title || '').filter(Boolean) })
            }
          } else if (event.type === 'request' && event.method === 'session/request_permission') {
            finishStreaming()
            const params = event.params || {}
            const title = (params.toolCall && params.toolCall.title) || '工具调用'
            const options = Array.isArray(params.options) ? params.options : []
            setPending((current) => current.some((entry) => entry.requestId === event.id) ? current
              : [...current, { requestId: event.id, title, options }])
          } else if (event.type === 'ready') {
            finishStreaming()
            setReady(true)
            setAgent(event.agent || null)
            const available = (event.models && event.models.availableModels) || []
            setModels(available)
            setModel((event.models && (event.models.currentModelId || event.models.currentModel)) || (available[0] && available[0].modelId) || '')
            const label = event.agent && (event.agent.title || event.agent.name)
            updateTab(session, label ? { status: 'ready', name: label } : { status: 'ready' })
            const readyText = '已连接' + (label ? ' · ' + label : '')
            setItems((current) => {
              const index = current.findIndex((item) => item.kind === 'system' && String(item.text || '').startsWith('正在启动'))
              if (index < 0) return [...current, { kind: 'system', text: readyText }]
              const next = current.slice()
              next[index] = { ...next[index], text: readyText }
              return next
            })
          } else if (event.type === 'result') {
            finishStreaming()
            addItem({ kind: 'system', text: '本轮完成 · ' + ((event.result && event.result.stopReason) || 'done') })
          } else if (event.type === 'error') {
            finishStreaming()
            setReady(false)
            updateTab(session, { status: 'error' })
            addItem({ kind: 'error', text: String(event.error || 'ACP error') })
          } else if (event.type === 'closed') {
            finishStreaming()
            updateTab(session, { status: 'ended' })
            setReady(false)
            addItem({ kind: 'system', text: '会话结束' })
          }
        }
        if (result.closed && sessionRef.current === session) {
          setReady(false)
          updateTab(session, { status: 'ended' })
        }
      } catch (error) {
        if (!disposed) fail(error)
      } finally {
        inFlight = false
      }
    }
    const timer = setInterval(tick, 250)
    void tick()
    return () => { disposed = true; clearInterval(timer) }
  }, [session, device, isActive])

  React.useEffect(() => {
    if (session) tabCache.current[session] = { items, ready, agent, models, model, commands, pending, since: since.current }
  }, [session, items, ready, agent, models, model, commands, pending])

  React.useEffect(() => {
    const node = transcriptRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [items])

  const selectDevice = async (value) => {
    if (onDeviceChange) onDeviceChange(value)
  }

  const addPane = (pane) => {
    setPanes((current) => current.some((item) => item.key === pane.key) ? current : [...current, pane])
    setActivePane(pane.key)
    setWorkspaceOpen(true)
  }

  const closePane = (key) => {
    if (key === 'codeg:home') return
    setPanes((current) => {
      const next = current.filter((item) => item.key !== key)
      setActivePane((active) => active === key ? ((next[next.length - 1] || {}).key || '') : active)
      if (!next.length) setWorkspaceOpen(false)
      return next
    })
  }

  const openTerminal = (agent, cwd, terminalId) => {
    const project = (cwd || '').replace(/\\/g, '/').replace(/\/+$/, '')
    addPane({ key: terminalId ? 'node-pty:' + device + ':' + terminalId : 'term:' + device + ':' + agent.id + ':' + project,
      kind: 'terminal', agentId: terminalId ? '' : agent.id, targetId: device, cwd, terminalId,
      title: agent.name, icon: agent.icon, color: agent.color, dark: true })
  }

  const openHerdr = () => {
    const message = '请刷新多智能体页面，再从 Herdr 按钮打开终端标签。'
    setHomeError(message)
    if (typeof onError === 'function') onError(message)
  }

  const openRuntimeCli = (projectCwd = '', codegAgentType = '') => {
    const cwd = typeof projectCwd === 'string' && projectCwd.length <= 4096 && !projectCwd.includes('\0')
      ? projectCwd.trim() : ''
    if (!cwd || !codegAgentType) { setHomeError('打开终端前请先选择项目和 Agent'); return }
    const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    const key = 'cli:' + device + ':' + normalizedCwd + ':' + codegAgentType
    setHomeError('')
    addPane({ key, kind: 'terminal', cwd, runtimeAgentType: codegAgentType,
      targetId: device, title: codegAgentType + ' CLI', icon: 'bot', dark: true })
  }

  const refreshHostExtensionsOverview = async () => {
    if (!device) return
    try {
      const data = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_runtime_status', {})
      if (data && data.extensions_overview && typeof data.extensions_overview === 'object') {
        setExtensionsOverview(data.extensions_overview)
      }
      if (data && data.magpie && typeof data.magpie === 'object') {
        setMagpieStatus(data.magpie)
      }
    } catch (_) { /* node may be unreachable; keep the last overview */ }
  }

  React.useEffect(() => {
    const onMessage = (event) => {
      const data = event && event.data
      const frame = runtimeFrame.current
      const pane = codegScopeRef.current.pane
      let origin = ''
      try { origin = new URL(pane && pane.url).origin } catch (_) { /* no active Codeg frame */ }
      if (!event || !frame || event.source !== frame.contentWindow || !origin || event.origin !== origin) return
      if (data?.type === 'tether:open-system-settings' && matchesCodegGuest({ pane, element: frame })) {
        codegScopeRef.current.openSystemSettings?.()
        return
      }
      if (data?.type === 'tether:settings-ready') {
        const binding = data.editorBindingVersion === 1 ? bindCodegGuest(frame, pane, origin) : null
        frame.contentWindow.postMessage({
          ...readCodegAppearance(), ...(binding ? editorSettingsFor(binding) : {})
        }, origin)
      }
      if (data?.type === 'tether:editor-preferences') {
        acceptEditorPreferences(frame, data.editorBinding, data.editorPreferences, data.initial === true)
      }
      if (data && data.type === 'tether:open-herdr') openHerdr(data.cwd, data.agent_type)
      if (data && data.type === 'tether:pick-folder') {
        const id = String((data && data.id) || '')
        const cliPathInput = data.purpose === 'agent-cli' && data.kind === 'file' && data.multiple !== true
        if (/^[0-9a-f-]{36}$/i.test(id) && (data.purpose === undefined || cliPathInput)) {
          setFolderPick({
            id, mode: 'iframe', source: event.source || null, guest: null,
            deviceId: device, openRevision: codegOpenRevisionValue,
            kind: data.kind === 'file' ? 'file' : 'folder',
            multiple: data.multiple === true, cliPathInput,
            cliNames: cliPathInput ? cliFileNames(data.cliNames) : []
          })
        }
      }
      if (data && data.type === 'tether:agent-accounts') {
        const id = String((data && data.id) || '')
        if (id && id.length <= 128) {
          void runAgentAccountsBridge({
            id, op: data.op, agent: data.agent || '',
            args: data.args || data.payload || {},
            mode: 'iframe', source: event.source || null, guest: null
          })
        }
      }
      if (data && data.type === 'tether:magpie-control') {
        const id = String((data && data.id) || '')
        if (id && id.length <= 128) {
          void runMagpieControlBridge({
            id, op: data.op || 'status',
            mode: 'iframe', source: event.source || null, guest: null
          })
        }
      }
      if (data && data.type === 'tether:session-restore') {
        const id = String((data && data.id) || '')
        if (id && id.length <= 128) {
          void runSessionRestoreBridge({
            id, sessionIds: data.sessionIds,
            mode: 'iframe', source: event.source || null, guest: null
          })
        }
      }
      if (data && data.type === 'tether:host-capabilities-request') {
        // The guest asked again: its first capability push may have arrived
        // before its code was loaded. Source and origin are already verified.
        try {
          frame.contentWindow.postMessage({
            type: 'tether:host-capabilities',
            sessionRestoreBridge: true,
            agentCliPathPicker: true,
            agentCliPickerNames: true,
          }, origin)
        } catch (_) {}
      }
      if (data && data.type === 'tether:refresh-extensions-overview') {
        void refreshHostExtensionsOverview()
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
    }
  }, [herdrAvailable, device, localDevice, panes])

  const openWeb = async (agent) => {
    const key = 'web:' + agent.id
    addPane({ key, kind: 'web', url: '', title: agent.name + ' Web', icon: agent.icon, color: agent.color })
    const base = '/api/devices/' + encodeURIComponent(device) + '/fs/'
    try {
      let result = null
      try { result = await post(base + 'opencode_status', {}) } catch (_) { /* node without the op */ }
      if (!result || !result.running || !result.url) result = await post(base + 'opencode_start', {})
      if (!result || !result.running || !result.url) throw new Error('OpenCode 没有返回可嵌入地址')
      const url = String(result.url)
      setPanes((current) => current.map((pane) => pane.key === key ? { ...pane, url } : pane))
    } catch (error) {
      setPanes((current) => current.filter((pane) => pane.key !== key))
      setActivePane((current) => current === key ? '' : current)
      fail(error)
    }
  }

  const homeOpenedRef = React.useRef('')
  const runtimeRequests = React.useRef(new Map())
  const runtimeFrame = React.useRef(null)
  React.useEffect(() => {
    if (!isCurrentTarget || !codegPane || !codegEndpoint) return undefined
    const iframe = codegPane.kind === 'web'
    const element = iframe ? runtimeFrame.current : codegWebviewRef.current
    if (!element) return undefined
    let endpoint
    try { endpoint = new URL(codegEndpoint) } catch (_) { return undefined }
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') return undefined
    const { origin } = endpoint
    const activeBase = () => host?.activeApiBase?.() ?? ''
    const fsPath = '/api/devices/' + encodeURIComponent(device) + '/fs/terminal_'
    let active = true
    let navigationRevision = 0
    let verified
    let capabilitiesRequest
    // Login terminals belong to this guest document, never to the project index.
    const logins = new Map()
    const closeLogins = () => {
      for (const session of logins.values()) void session.stop()
      logins.clear()
    }

    const onNavigation = (event) => {
      if (iframe || (event.isMainFrame && !event.isInPlace)) {
        navigationRevision += 1
        closeLogins()
        browserTabs.current?.(null)
      }
    }
    const guestHasOrigin = () => {
      try { return new URL(element.getURL()).origin === origin } catch (_) { return false }
    }
    const capabilities = (pinnedBase) => {
      if (capabilitiesRequest?.base === pinnedBase) return capabilitiesRequest.promise
      if (verified?.base === pinnedBase && verified.data?.herdr_installed === true &&
          Date.now() < verified.expires) return Promise.resolve(verified.data)
      const request = { base: pinnedBase }
      request.promise = codegScopeRef.current.post(fsPath + 'shells', {}, pinnedBase).then((data) => {
        // Older Nodes may ignore herdr_only. Require the companion protocol's
        // capability before forwarding terminal operations to Device FS.
        if (capabilitiesRequest === request) {
          const nativeAgentStart = data?.herdr_native_agent_start
          verified = nativeAgentStart === 1 || nativeAgentStart === 0
            ? { base: pinnedBase, nativeAgentStart, hasWorkModes: Array.isArray(data?.herdr_work_mode_agents),
                projectIndex: data?.project_terminal_index === 1,
                data, expires: Date.now() + 5000 } : undefined
        }
        return data
      }).finally(() => {
        if (capabilitiesRequest === request) capabilitiesRequest = undefined
      })
      capabilitiesRequest = request
      return request.promise
    }
    const dispatch = async (payload, source) => {
      const { id, action, args } = payload || {}
      if (typeof id !== 'string' || !id || id.length > 128
          || typeof action !== 'string' || !Object.hasOwn(HERDR_TERMINAL_FIELDS, action)) return
      const pinnedBase = activeBase()
      const revision = navigationRevision
      const { key: paneKey } = codegPane
      const current = () => {
        const scope = codegScopeRef.current
        return active && revision === navigationRevision && scope.isCurrentTarget
          && scope.pane?.targetId === device && scope.pane.key === paneKey
          && (scope.pane.service?.openRevision ?? 0) === codegOpenRevisionValue
          && activeBase() === pinnedBase && matchesCodegGuest({ pane: codegPane, element })
          && (iframe ? source === element.contentWindow : guestHasOrigin())
      }
      if (!current()) return
      let reply
      try {
        if (action === 'poll' && args?.capabilities === true) {
          const data = await capabilities(pinnedBase)
          reply = { ok: true, data: args.project_terminal_index === true
            ? { project_terminal_index_bridge: data?.project_terminal_index === 1 ? 1 : 0 }
            : data }
        } else {
          if (verified?.base !== pinnedBase) await capabilities(pinnedBase)
          if (!current()) return
          if (verified?.base !== pinnedBase
              || (action === 'project_index' && !verified.projectIndex)
              || (action === 'start' && args && (
                (Object.hasOwn(args, 'herdr_agent_type') && verified.nativeAgentStart !== 1)
                || (Object.hasOwn(args, 'herdr_work_mode') && !verified.hasWorkModes)))) {
            throw Object.assign(new Error('Update the target Node to use Herdr.'), { code: 'upgrade_required' })
          }
          const body = action === 'project_index' ? {}
            : action === 'start' ? { herdr_codeg: 1 } : { herdr_only: 1 }
          for (const field of HERDR_TERMINAL_FIELDS[action]) {
            if (args && Object.hasOwn(args, field)) body[field] = args[field]
          }
          reply = { ok: true, data: await codegScopeRef.current.post(fsPath + action, body, pinnedBase) }
        }
      } catch (error) {
        if (error?.code === 'authority_changed') return
        const status = error?.status || 0
        reply = { ok: false, error: {
          code: error?.code || (status && status < 500 ? 'request_failed' : 'network_error'),
          message: String(error?.message || error || 'Herdr request failed'),
          status
        } }
      }
      if (!current()) return
      try {
        if (iframe) source.postMessage({ type: HERDR_TERMINAL_REPLY, id, ...reply }, origin)
        else await element.send(HERDR_TERMINAL_REPLY, { id, ...reply })
      } catch (_) { /* the guest may have detached */ }
    }
    // Node-side sessions and the CLI projection share the guest binding.
    // Only per-command arguments cross; the target and credentials stay here.
    let cliProjection = new Map()
    let cliProjectionRevision = -1
    let cliProjectionBase
    const dispatchNativeBridge = async (payload, source, nodeCli = false) => {
      const { id, command, args } = payload || {}
      const fields = nodeCli ? NODE_CLI_FIELDS : NATIVE_DSH_FIELDS
      const replyChannel = nodeCli ? NODE_CLI_REPLY : NATIVE_DSH_REPLY
      if (typeof id !== 'string' || !id || id.length > 128
          || typeof command !== 'string' || !Object.hasOwn(fields, command)) return
      const safeArgs = {}
      if (args && typeof args === 'object' && !Array.isArray(args)) {
        for (const field of fields[command]) {
          if (Object.hasOwn(args, field)) safeArgs[field] = args[field]
        }
      }
      const pinnedBase = activeBase()
      const revision = navigationRevision
      const { key: paneKey } = codegPane
      const current = () => {
        const scope = codegScopeRef.current
        return active && revision === navigationRevision && scope.isCurrentTarget
          && scope.pane?.targetId === device && scope.pane.key === paneKey
          && (scope.pane.service?.openRevision ?? 0) === codegOpenRevisionValue
          && activeBase() === pinnedBase && matchesCodegGuest({ pane: codegPane, element })
          && (iframe ? source === element.contentWindow : guestHasOrigin())
      }
      if (!current()) return
      let reply
      try {
        const base = '/api/devices/' + encodeURIComponent(device) + '/fs/'
        const postToTarget = codegScopeRef.current.post
        let data
        if (nodeCli && command === 'list') {
          const catalog = await postToTarget(base + 'agents_catalog', { fresh: safeArgs.fresh === true, sync_runtime: true }, pinnedBase)
          if (!current()) return
          cliProjection = new Map()
          const platform = ['win32', 'darwin', 'linux'].includes(catalog?.platform) ? catalog.platform : undefined
          if (Array.isArray(catalog?.agents)) {
            for (const row of catalog.agents) {
              if (!row || typeof row.id !== 'string' || !NODE_CLI_ID.test(row.id)
                  || typeof row.name !== 'string' || !row.name.trim()) continue
              const installation = row.id === 'antigravity' && row.antigravity
              const details = installation ? Object.fromEntries(
                ['cli_path', 'ide_path', 'legacy_acp_path', 'install_dir'].map((key) => [
                  key, typeof installation[key] === 'string' ? installation[key].slice(0, 4096) : ''
                ])
              ) : row.id === 'antigravity' && row.kind === 'cli' && row.source === 'overridden'
                && isAntigravityCliPath(row.command) && Array.isArray(row.args) && row.args.length === 0
                ? { cli_path: row.command, ide_path: '', legacy_acp_path: '', install_dir: '', read_only: true }
                : null
              const discovered = row.installation && typeof row.installation === 'object'
                ? {
                    ...Object.fromEntries(['cli_path', 'ide_path', 'adapter_path'].map((key) => [
                      key, isTargetExecutablePath(row.installation[key]) ? row.installation[key] : ''
                    ])),
                    ...(isTargetExecutablePath(row.installation.selected_path) ? { selected_path: row.installation.selected_path } : {}),
                    ...(Array.isArray(row.installation.cli_names) ? { cli_names: cliFileNames(row.installation.cli_names) } : {}),
                    configurable: row.installation.configurable === true,
                    selected: row.installation.selected === true,
                    on_path: row.installation.on_path === true
                  }
                : null
              cliProjection.set(row.id, {
                id: row.id, name: row.name.slice(0, 128),
                available: row.available === true && row.enabled !== false
                  && (!details || !!details.cli_path) && (!discovered || !!discovered.cli_path),
                ...(details ? { antigravity: details } : {}),
                ...(row.id === 'dsh' && row.source === 'service' ? { nativeWorkbench: true } : {}),
                ...(discovered ? { installation: discovered } : {}),
                ...(['copilot_cli', 'zcode_vendor'].includes(row.login_hint) ? { login_hint: row.login_hint } : {}),
                ...(platform ? { platform } : {})
              })
            }
          }
          cliProjectionRevision = revision
          cliProjectionBase = pinnedBase
          data = [...cliProjection.values()]
        } else if (nodeCli && (command === 'bind_cli' || command === 'reset_cli')) {
          const { agentId, path } = safeArgs
          const agent = cliProjectionRevision === revision && cliProjectionBase === pinnedBase
            ? cliProjection.get(agentId) : undefined
          const reset = command === 'reset_cli'
          if (!agent?.installation?.configurable || (reset ? !agent.installation.selected_path : !isTargetExecutablePath(path))) {
            throw new Error('请选择当前目标设备上的 Agent 可执行文件。')
          }
          await postToTarget(base + 'agents_cli_path', { id: agent.id, ...(reset ? { reset: true } : { path }) }, pinnedBase)
          if (!current()) return
          data = { saved: true }
        } else if (nodeCli && command === 'bind_antigravity') {
          const { path } = safeArgs
          if (!isAntigravityCliPath(path)) {
            throw new Error('请选择目标设备上的 agy 或 agy.exe。')
          }
          await postToTarget(base + 'agents_antigravity_cli_path', { path }, pinnedBase)
          if (!current()) return
          data = { saved: true }
        } else if (nodeCli && (command === 'open' || command === 'antigravity_login')) {
          const login = command === 'antigravity_login'
          const agentId = login ? 'antigravity' : safeArgs.agentId
          const agent = cliProjectionRevision === revision && cliProjectionBase === pinnedBase
            ? cliProjection.get(agentId) : undefined
          const { cwd, folderId } = safeArgs
          if (!agent?.available || (login && !agent.antigravity?.cli_path)) {
            throw new Error('目标 CLI 不可用。')
          }
          if (!login && (!isTargetExecutablePath(cwd) || !Number.isSafeInteger(folderId) || folderId <= 0)) {
            throw new Error('请先选择目标项目。')
          }
          const capabilities = await postToTarget(base + 'terminal_shells', {}, pinnedBase)
          if (!current()) return
          if (login ? capabilities?.antigravity_terminal_login !== 1 : capabilities?.project_terminal_node_pty !== 1) {
            throw new Error(login ? '请更新目标 Node 后重新打开登录。' : '请更新目标 Node，或从原生 CLI 目录打开。')
          }
          const desktopLocal = host?.kind === 'app' && device === localDevice
          const session = await postToTarget(base + 'terminal_start', {
            agent: agent.id, cols: 100, rows: 30,
            ...(login ? { agent_login: desktopLocal ? 'google-local' : 'google' } : { cwd })
          }, pinnedBase)
          const terminalId = session?.session_id
          if (typeof terminalId !== 'string' || !/^[0-9a-f]{24}$/.test(terminalId)) {
            throw new Error('目标 Node 未返回有效的 CLI 会话。')
          }
          const stop = () => postToTarget(base + 'terminal_stop', { session_id: terminalId }, pinnedBase).catch(() => {})
          try {
            if (!current() || session.pty !== true) throw new Error('目标 CLI 未提供交互终端。')
            if (!login) {
              await postToTarget(base + 'terminal_project_index', {
                action: 'put', terminal_id: terminalId, folder_id: folderId, title: agent.name, kind: 'node-pty'
              }, pinnedBase)
            }
          } catch (error) {
            await stop()
            throw error
          }
          if (!current()) return
          if (login) {
            logins.set(terminalId, { stop, pinnedBase, link: '', readLink: antigravityLoginLinkReader() })
            data = { terminalId, browserMode: session.browser_mode }
          } else {
            openTerminal(agent, cwd, terminalId)
            data = { terminalId }
          }
        } else if (nodeCli && command.startsWith('antigravity_login_')) {
          const { terminalId, ...params } = safeArgs
          const login = logins.get(terminalId)
          if (!login || login.pinnedBase !== pinnedBase) throw new Error('登录已结束，请重新打开登录标签。')
          const action = command.slice('antigravity_login_'.length)
          if (action === 'stop') {
            logins.delete(terminalId)
            await login.stop()
            data = { stopped: true }
          } else if (action === 'browser') {
            if (!login.link) throw new Error('验证链接尚未就绪。')
            if (window.tetherApp?.openExternal) await window.tetherApp.openExternal(login.link)
            else window.open(login.link, '_blank', 'noopener,noreferrer')
            data = { opened: true }
          } else {
            const frame = await postToTarget(fsPath + action, { session_id: terminalId, ...params }, pinnedBase)
            if (action === 'poll') {
              const link = login.readLink(Uint8Array.from(atob(frame.data || ''), c => c.charCodeAt(0)), frame.reset)
              if (link || frame.reset) login.link = link
              if (frame.closed) login.link = ''
              if (login.link && !login.openAttempted && window.tetherApp?.openExternal
                  && current() && logins.get(terminalId) === login) {
                login.openAttempted = true
                // Only the operator's desktop opens the verified URL. Keep the retry button if the OS declines.
                void window.tetherApp.openExternal(login.link).catch(() => {})
              }
              data = { ...frame, browserReady: !!login.link }
            } else data = frame
          }
        } else if (nodeCli) {
          const { terminalId, folderId } = safeArgs
          if (typeof terminalId !== 'string' || !/^[0-9a-f]{24}$/.test(terminalId)
              || !Number.isSafeInteger(folderId) || folderId <= 0) throw new Error('无效的项目 CLI 会话。')
          const index = await postToTarget(base + 'terminal_project_index', { action: 'list' }, pinnedBase)
          if (!current()) return
          const entry = Array.isArray(index?.terminals) && index.terminals.find((row) =>
            row.terminal_id === terminalId && row.folder_id === folderId && row.kind === 'node-pty')
          if (!entry) throw new Error('此项目没有该 CLI 会话。')
          openTerminal({ name: entry.title }, '', terminalId)
          data = { terminalId }
        } else {
          data = await codegScopeRef.current.post(base + 'agents_native_dsh', { command, args: safeArgs }, pinnedBase)
        }
        reply = { ok: true, data }
      } catch (error) {
        if (error?.code === 'authority_changed') return
        const status = error?.status || 0
        reply = { ok: false, error: {
          code: error?.code || (status && status < 500 ? 'request_failed' : 'network_error'),
          message: command.startsWith('antigravity_login_') ? '登录终端连接失败，请重新打开登录。'
            : String(error?.message || error || (nodeCli ? 'Target CLI request failed' : 'Native DeepSeek request failed')),
          status
        } }
      }
      if (!current()) return
      try {
        if (iframe) source.postMessage({ type: replyChannel, id, ...reply }, origin)
        else await element.send(replyChannel, { id, ...reply })
      } catch (_) { /* the guest may have detached */ }
    }
    const dispatchGeminiKey = async ({ id, key } = {}) => {
      if (typeof id !== 'string' || !/^[\w-]{1,96}$/.test(id)
          || typeof key !== 'string' || !/^[A-Za-z0-9_-]{20,512}$/.test(key)) return
      const pinnedBase = activeBase()
      const revision = navigationRevision
      const current = () => {
        const scope = codegScopeRef.current
        return active && revision === navigationRevision && scope.isCurrentTarget
          && scope.pane?.targetId === device && scope.pane.key === codegPane.key
          && (scope.pane.service?.openRevision ?? 0) === codegOpenRevisionValue
          && activeBase() === pinnedBase && matchesCodegGuest({ pane: codegPane, element })
          && guestHasOrigin()
      }
      if (!current()) return
      let status = 'gemini_profile_unavailable'
      try {
        const result = await codegScopeRef.current.post(
          '/api/devices/' + encodeURIComponent(device) + '/fs/agents_gemini_key_save', { key }, pinnedBase)
        if (result?.device_id === device && result?.state === 'configured') status = 'configured'
      } catch (error) {
        if (error?.code === 'authority_changed') return
        if (['gemini_select_key_mode', 'gemini_key_exists', 'gemini_key_unverified'].includes(error?.code)) {
          status = error.code
        }
      }
      if (!current()) return
      try { await element.send('tether:gemini-account-save-reply', { id, status }) }
      catch (_) { /* the guest may have detached */ }
    }
    const showBrowserSurface = ({ id, url, rect, closed, revision } = {}) => {
      const scope = codegScopeRef.current
      if (typeof id !== 'string' || !/^[\w:-]{1,160}$/.test(id) || !scope.isCurrentTarget ||
          scope.pane?.targetId !== device || !matchesCodegGuest({ pane: codegPane, element }) ||
          !guestHasOrigin()) return
      if (url === undefined) {
        browserTabs.current?.({ id, hidden: true, closed: closed === true })
        return
      }
      if (typeof url !== 'string' || url.length > 8192 || !rect) return
      let parsed
      try { parsed = new URL(url) } catch (_) { return }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return
      const { x, y, width, height, viewportWidth: vw, viewportHeight: vh } = rect
      if (![x, y, width, height, vw, vh].every(Number.isFinite) || vw <= 0 || vh <= 0) return
      const left = Math.max(0, x), top = Math.max(0, y)
      const right = Math.min(vw, x + width), bottom = Math.min(vh, y + height)
      if (left >= right || top >= bottom) return
      browserTabs.current?.({
        id, url: parsed.href, hidden: false, revision: Number.isSafeInteger(revision) ? revision : 0,
        left: left / vw * 100 + '%', top: top / vh * 100 + '%',
        width: (right - left) / vw * 100 + '%', height: (bottom - top) / vh * 100 + '%'
      })
    }
    const onMessage = (event) => {
      if (iframe) {
        if (event.data?.type === HERDR_TERMINAL_REQUEST && event.origin === origin) {
          void dispatch(event.data, event.source)
        } else if (event.data?.type === NATIVE_DSH_REQUEST && event.origin === origin) {
          void dispatchNativeBridge(event.data, event.source)
        } else if (event.data?.type === NODE_CLI_REQUEST && event.origin === origin) {
          void dispatchNativeBridge(event.data, event.source, true)
        }
      } else if (event.channel === HERDR_TERMINAL_REQUEST) {
        void dispatch(event.args?.[0], null)
      } else if (event.channel === NATIVE_DSH_REQUEST) {
        void dispatchNativeBridge(event.args?.[0], null)
      } else if (event.channel === NODE_CLI_REQUEST) {
        void dispatchNativeBridge(event.args?.[0], null, true)
      } else if (event.channel === 'tether:gemini-account-save' && event.args?.[0]) {
        void dispatchGeminiKey(event.args[0])
      } else if (event.channel === 'tether:browser-open-external') {
        const raw = event.args?.[0]
        if (!guestHasOrigin() || !matchesCodegGuest({ pane: codegPane, element }) ||
            !codegScopeRef.current.isCurrentTarget || typeof raw !== 'string' || raw.length > 8192) return
        try {
          const target = new URL(raw)
          if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password) {
            void window.tetherApp?.openExternal?.(target.href).catch(() => {})
          }
        } catch (_) { /* malformed URL */ }
      } else if (event.channel === 'tether:browser-surface') {
        showBrowserSurface(event.args?.[0])
      }
    }
    const sender = iframe ? window : element
    const messageEvent = iframe ? 'message' : 'ipc-message'
    const navigationEvent = iframe ? 'load' : 'did-start-navigation'
    element.addEventListener(navigationEvent, onNavigation)
    sender.addEventListener(messageEvent, onMessage)
    return () => {
      active = false
      closeLogins()
      browserTabs.current?.(null)
      element.removeEventListener(navigationEvent, onNavigation)
      sender.removeEventListener(messageEvent, onMessage)
    }
  }, [codegEndpoint, codegOpenRevisionValue, codegPane, device, host, isCurrentTarget, localDevice])

  const getAgentsRuntime = (target, allowRetry = false, statusOnly = false) => {
    const requestKey = target + (statusOnly ? ':status' : ':init')
    if (runtimeRequests.current.has(requestKey)) return runtimeRequests.current.get(requestKey)
    const request = (async () => {
      const base = '/api/devices/' + encodeURIComponent(target) + '/fs/'
      let result = null
      try { result = await post(base + 'agents_runtime_status', {}) } catch (_) { /* node may need a start */ }
      if (result && result.running && result.url) return result
      if (result && result.running && !result.url) {
        if (statusOnly) return result
        throw new Error('设备网络或应用连接尚未就绪，请恢复后重试。')
      }
      if (statusOnly) return result
      if (result && result.install_error && !allowRetry) throw new Error('Agents runtime 安装失败：' + result.install_error + '。重新打开 Agents 可重试。')
      if (!result || result.install_error || !result.installing) result = await post(base + 'agents_runtime_start', {})
      const deadline = Date.now() + 5 * 60 * 1000
      while (Date.now() < deadline) {
        if (result && result.running && result.url) return result
        if (result && result.running && !result.url) throw new Error('设备网络或应用连接尚未就绪，请恢复后重试。')
        if (result && result.install_error) throw new Error('Agents runtime 安装失败：' + result.install_error + '。重新打开 Agents 可重试。')
        await new Promise((resolve) => setTimeout(resolve, 2500))
        result = await post(base + 'agents_runtime_status', {})
      }
      throw new Error('Agents runtime 下载或启动超时（5 分钟）。重新打开 Agents 可重试。')
    })()
    runtimeRequests.current.set(requestKey, request)
    request.finally(() => {
      if (runtimeRequests.current.get(requestKey) === request) runtimeRequests.current.delete(requestKey)
    }).catch(() => {})
    return request
  }
  React.useEffect(() => {
    if (!isActive || !device || catalogOpen || host?.kind !== 'app' || !host.workbench) return undefined
    let alive = true
    let pending = false
    let timer
    let delay = 1000
    const read = async () => {
      if (!alive || pending || homeOpenedRef.current === device) return
      clearTimeout(timer)
      pending = true
      try {
        const catalog = await host.workbench.catalog(device)
        if (!alive) return
        setServiceCatalog(catalog)
        setHomeError('')
        setWorkbenchLoginRequired(false)
        if (catalog?.services?.some((item) => item.id === 'codeg' && item.state === 'starting')) {
          timer = setTimeout(read, 2000)
        } else {
          homeOpenedRef.current = device
          autoOpenAttemptedRef.current = ''
        }
      } catch (error) {
        if (!alive) return
        const login = error?.status === 401 || error?.status === 403
          || ['auth_required', 'oidc_identity_unbound'].includes(error?.code)
        const transient = !login && (error?.retryable || /fetch failed|ERR_CONNECTION|ECONNREFUSED|ETIMEDOUT/i.test(error?.message || ''))
        if (login) setWorkbenchLoginRequired(true)
        setHomeError(transient ? '正在重新连接目标节点…' : login ? '请登录后打开工作区。' : '无法读取目标节点的服务目录。')
        if (transient) {
          timer = setTimeout(read, delay)
          delay = Math.min(delay * 2, 15000)
        }
      } finally {
        pending = false
        if (alive) setServiceCatalogBusy(false)
      }
    }
    if (homeOpenedRef.current !== device) setServiceCatalogBusy(true)
    void read()
    const off = host.workbench.onLocalNodeReady?.((target) => { if (target === device) void read() })
    return () => { alive = false; clearTimeout(timer); off?.() }
  }, [isActive, device, catalogOpen, homeRetry])

  React.useEffect(() => {
    if (!device || catalogOpen || (host?.kind === 'app' && host.workbench)) return undefined
    if (homeOpenedRef.current === device) return undefined
    homeOpenedRef.current = device
    let alive = true
    const openHome = async () => {
      try {
        const result = await getAgentsRuntime(device, true)
        if (!result || !result.running || !result.url) throw new Error('设备网络或应用连接尚未就绪，请恢复后重试。')
        if (result.magpie && typeof result.magpie === 'object') setMagpieStatus(result.magpie)
        if (result.extensions_overview && typeof result.extensions_overview === 'object') setExtensionsOverview(result.extensions_overview)
        const url = String(result.url)
        if (!alive) return
        setHomeError('')
        setPanes((current) => current.some((pane) => pane.key === 'codeg:home')
          ? current
          : [...current, { key: 'codeg:home', kind: 'web', targetId: device, title: '主页', url: url + (url.includes('?') ? '&' : '?') + 'next=' + encodeURIComponent('/workspace?tether_home=1') }])
        setActivePane((current) => current || 'codeg:home')
        setWorkspaceOpen(true)
      } catch (error) {
        if (alive) {
          homeOpenedRef.current = ''
          setHomeError(String((error && error.message) || error || 'Agent 主页暂不可用。'))
        }
      }
    }
    void openHome()
    return () => { alive = false }
  }, [device, catalogOpen, homeRetry])

  React.useEffect(() => {
    if (!isActive || !device || catalogOpen || (host && host.kind === 'app' && host.workbench)) return undefined
    let alive = true
    let timer = null
    const check = async () => {
      try {
        const result = await getAgentsRuntime(device, false, true)
        if (result && result.running && result.url && alive) {
          if (result.magpie && typeof result.magpie === 'object') setMagpieStatus(result.magpie)
          if (result.extensions_overview && typeof result.extensions_overview === 'object') setExtensionsOverview(result.extensions_overview)
          const nextUrl = String(result.url)
          setHomeError('')
          setPanes((current) => {
            const pane = current.find((item) => item.key === 'codeg:home')
            const homeUrl = nextUrl + (nextUrl.includes('?') ? '&' : '?') + 'next=' + encodeURIComponent('/workspace?tether_home=1')
            if (!pane) return [...current, { key: 'codeg:home', kind: 'web', targetId: device, title: '主页', url: homeUrl }]
            if (pane.targetId !== device) return current.map((item) => item.key === 'codeg:home'
              ? { key: 'codeg:home', kind: 'web', targetId: device, title: '主页', url: homeUrl }
              : item)
            if (!pane.url) return current.map((item) => item.key === 'codeg:home' ? { ...item, url: homeUrl } : item)
            const withoutNext = (value) => {
              try { const parsed = new URL(value); parsed.searchParams.delete('next'); return parsed.href }
              catch (_) { return '' }
            }
            if (!withoutNext(nextUrl) || withoutNext(pane.url) === withoutNext(nextUrl)) return current
            return current.map((item) => item.key === 'codeg:home'
              ? { ...item, url: homeUrl }
              : item)
          })
          setActivePane((current) => current || 'codeg:home')
          setWorkspaceOpen(true)
        }
      } catch (_) { /* node is restarting; the next tick retries */ }
      if (alive) timer = setTimeout(check, 5000)
    }
    timer = setTimeout(check, 5000)
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [isActive, device, catalogOpen])

  const retryAgentsHome = () => {
    homeOpenedRef.current = ''
    setHomeError('')
    setServiceCatalog(null)
    setHomeRetry((current) => current + 1)
  }

  // The Node keeps codeg_token out of its status JSON, but the Agents entry
  // URL it publishes is the token bootstrap page (…/token.html?token=…). That
  // URL is the sanctioned hand-off, so the workbench guest reuses its token to
  // sign in before the Codeg login route can render.
  const codegRuntimeToken = (runtime) => {
    if (!runtime || runtime.running !== true || typeof runtime.url !== 'string') return ''
    try {
      const parsed = new URL(runtime.url)
      if (parsed.pathname !== '/token.html') return ''
      const token = parsed.searchParams.get('token') || ''
      return /^[A-Za-z0-9_-]{16,200}$/.test(token) ? token : ''
    } catch (_) { return '' }
  }

  // 跨节点阶段 1：Codeg 没有 Hub 网关兜底（legacy 路径同样只走 mesh）。
  // 失败时给出可读原因，交给 homeError 面板显示，绝不留白屏。
  const codegOpenFailureText = (error) => {
    const code = error && (error.code || (error.detail && error.detail.code))
    if (code === 'mesh_dial_unreachable') {
      return '本机没有到目标节点的 managed network 路由。请确认两台机器已加入同一网络后重试；Codeg 暂不支持改用 Hub 网关。'
    }
    if (code === 'service_starting') return '目标 Codeg 服务正在启动，请稍候重试。'
    if (code === 'node_update_required' || (error && (error.status === 404 || error.status === 405 || error.status === 501))) {
      return '目标节点版本过旧，没有 Codeg 工作台服务；请升级节点后重试。'
    }
    return String((error && error.message) || error || 'Codeg 工作台无法打开。')
  }

  const openNativeCodeg = async ({ preserveExisting = false } = {}) => {
    if (!device || serviceOpening || !host || !host.workbench) return
    const legacyCodeg = serviceCatalog && serviceCatalog.legacy === true
    const catalogCodeg = serviceCatalog && serviceCatalog.services
      ? serviceCatalog.services.find((service) => service.id === 'codeg') : null
    if (legacyCodeg && (!catalogCodeg || !['ready', 'stopped'].includes(catalogCodeg.state)
        || (catalogCodeg.state === 'ready' && catalogCodeg.open_mode !== 'legacy-codeg')
        || typeof host.workbench.openLegacyCodeg !== 'function')) return
    if (!preserveExisting) setServiceFrameState('loading')
    setServiceOpening(true)
    setHomeError('')
    try {
      let runtime = null
      if (legacyCodeg) {
        runtime = await getAgentsRuntime(device, true)
        if (!runtime || runtime.running !== true || !runtime.url) throw new Error('Codeg 未能启动并通过就绪检查。')
      }
      const service = legacyCodeg
        ? await host.workbench.openLegacyCodeg(device)
        : await host.workbench.open(device, 'codeg')
      if (!service || service.targetId !== device || service.serviceId !== 'codeg' || !service.endpoint || !service.partition) {
        throw new Error('主进程没有返回有效的 Codeg 工作台会话。')
      }
      if (!legacyCodeg) {
        try { runtime = await getAgentsRuntime(device, false, true) } catch (_) { runtime = null }
      }
      if (runtime && runtime.magpie && typeof runtime.magpie === 'object') {
        setMagpieStatus(runtime.magpie)
      }
      if (runtime && runtime.extensions_overview && typeof runtime.extensions_overview === 'object') {
        setExtensionsOverview(runtime.extensions_overview)
      }
      // A main-owned bootstrap already writes the current token on each navigation.
      const guestToken = service.managedBootstrap === true ? '' : codegRuntimeToken(runtime)
      const homeService = { ...service, endpoint: new URL('/workspace?tether_home=1', service.endpoint).href }
      const currentPane = panes.find((pane) => pane.key === 'codeg:home' && pane.kind === 'native-service')
      const sameBootstrap = preserveExisting && currentPane
        && currentPane.targetId === device
        && currentPane.service.endpoint === homeService.endpoint
        && currentPane.service.partition === homeService.partition
        && currentPane.service.bootstrapRevision === homeService.bootstrapRevision
        && currentPane.service.managedBootstrap === homeService.managedBootstrap
      setCodegGuestAuth(guestToken
        ? { targetId: device, origin: new URL(service.endpoint).origin, token: guestToken,
            service: sameBootstrap ? currentPane.service : homeService }
        : null)
      if (sameBootstrap) {
        setHomeError('')
        return
      }
      homeService.openRevision = ++codegOpenRevision.current
      setServiceFrameState('loading')
      setServiceView(homeService)
      setPanes((current) => current.some((pane) => pane.key === 'codeg:home')
        ? current.map((pane) => pane.key === 'codeg:home' ? { ...pane, kind: 'native-service', targetId: device, service: homeService } : pane)
        : [...current, { key: 'codeg:home', kind: 'native-service', targetId: device, title: 'Codeg', service: homeService }])
      setActivePane('codeg:home')
      setWorkspaceOpen(true)
    } catch (error) {
      setServiceFrameState('error')
      if (error && (error.status === 401 || error.status === 403 || error.code === 'auth_required'
        || error.code === 'oidc_identity_unbound')) setWorkbenchLoginRequired(true)
      setHomeError(codegOpenFailureText(error))
      if (!preserveExisting) {
        homeOpenedRef.current = ''
        setServiceCatalog(null)
      }
    } finally {
      setServiceOpening(false)
    }
  }

  const recoverCodegView = React.useRef(null)
  recoverCodegView.current = () => {
    if (workspaceOpen && codegPane?.kind === 'native-service' && activePane === codegPane.key
        && serviceFrameState === 'error' && !workbenchLoginRequired && !serviceOpening) {
      void openNativeCodeg({ preserveExisting: true })
    }
  }
  React.useEffect(() => {
    if (!isActive || !device || !host?.workbench) return undefined
    const recover = () => recoverCodegView.current()
    recover()
    window.addEventListener('focus', recover)
    const off = host.workbench.onLocalNodeReady?.((target) => { if (target === device) recover() })
    return () => { window.removeEventListener('focus', recover); off?.() }
  }, [isActive, device])

  const openNativeDesktop = async () => {
    if (!device || serviceOpening || !host || !host.workbench || !desktopService
        || !['ready', 'stopped'].includes(desktopService.state)) return
    setServiceOpening(true)
    setHomeError('')
    try {
      const service = await host.workbench.open(device, 'desktop')
      if (!service || service.targetId !== device || service.serviceId !== 'desktop'
          || !service.endpoint || !service.partition) {
        throw new Error('主进程没有返回有效的目标远程桌面会话。')
      }
      setServiceView({ ...service, paneKey: 'remote-desktop' })
      setPanes((current) => current.some((pane) => pane.key === 'remote-desktop')
        ? current.map((pane) => pane.key === 'remote-desktop' ? { ...pane, kind: 'native-service', service } : pane)
        : [...current, { key: 'remote-desktop', kind: 'native-service', title: '远程桌面', service }])
      setActivePane('remote-desktop')
      setWorkspaceOpen(true)
    } catch (error) {
      if (error && (error.status === 401 || error.status === 403 || error.code === 'auth_required'
        || error.code === 'oidc_identity_unbound')) setWorkbenchLoginRequired(true)
      setHomeError(String((error && error.message) || error || '目标远程桌面无法打开。'))
      setServiceCatalog(null)
    } finally {
      setServiceOpening(false)
    }
  }

  const startWorkbenchLogin = async () => {
    if (!host || !host.workbench || !host.workbench.login || workbenchLoginBusy) return
    setWorkbenchLoginBusy(true)
    setHomeError('')
    try {
      const result = await host.workbench.login()
      if (result && result.ok === false) throw new Error(result.error || '无法打开主进程登录窗口。')
    } catch (error) {
      setWorkbenchLoginBusy(false)
      setHomeError(String((error && error.message) || error || '无法打开主进程登录窗口。'))
    }
  }

  React.useEffect(() => {
    if (!host || !host.workbench || !host.workbench.onLoginResult) return undefined
    return host.workbench.onLoginResult((result) => {
      setWorkbenchLoginBusy(false)
      if (result && result.state === 'authenticated') {
        setWorkbenchLoginRequired(false)
        setServiceCatalog(null)
        setHomeError('')
        homeOpenedRef.current = ''
        setHomeRetry((current) => current + 1)
      }
    })
  }, [host])

  const closeNativeDesktop = async () => {
    if (!serviceView || serviceView.serviceId !== 'desktop' || !host || !host.workbench) return
    try {
      await host.workbench.close(device, 'desktop', serviceView.grantId)
      setPanes((current) => current.filter((pane) => pane.key !== 'remote-desktop'))
      setServiceView(null)
      setActivePane('')
      setWorkspaceOpen(false)
      setServiceCatalog(null)
    } catch (error) {
      setHomeError(String((error && error.message) || error || '远程桌面授权撤销失败。'))
    }
  }

  React.useEffect(() => {
    if (!serviceView || !host || !host.workbench) return undefined
    void host.workbench.view(device, serviceView.serviceId, true).catch((error) => {
      setHomeError(String((error && error.message) || error || '原生目标视图连接失败。'))
    })
  }, [serviceView, device, host])

  React.useEffect(() => {
    const guest = serviceView?.serviceId === 'codeg' ? codegWebviewRef.current : desktopWebviewRef.current
    if (!serviceView || !guest || typeof guest.addEventListener !== 'function') return undefined
    setServiceFrameState('loading')
    const onStart = (event) => { if (event.isMainFrame && !event.isInPlace) setServiceFrameState('loading') }
    const setReadyForCurrentOrigin = () => {
      try {
        const current = new URL(guest.getURL())
        const expected = new URL(serviceView.endpoint)
        setServiceFrameState(current.origin === expected.origin ? 'ready' : 'error')
      } catch (_) { setServiceFrameState('error') }
    }
    const onFinish = () => setReadyForCurrentOrigin()
    const onFail = (event) => {
      if (event.isMainFrame && event.errorCode !== -3) setServiceFrameState('error')
    }
    guest.addEventListener('did-start-navigation', onStart)
    guest.addEventListener('did-finish-load', onFinish)
    guest.addEventListener('did-fail-load', onFail)
    try {
      const current = new URL(guest.getURL())
      const expected = new URL(serviceView.endpoint)
      if (current.origin === expected.origin
          && typeof guest.isLoadingMainFrame === 'function' && !guest.isLoadingMainFrame()) {
        setServiceFrameState('ready')
      } else if (current.protocol === 'chrome-error:') {
        setServiceFrameState('error')
      }
    } catch (_) { /* guest may not be attached yet */ }
    return () => {
      guest.removeEventListener('did-start-navigation', onStart)
      guest.removeEventListener('did-finish-load', onFinish)
      guest.removeEventListener('did-fail-load', onFail)
    }
  }, [serviceView && serviceView.serviceId, serviceView && serviceView.endpoint, serviceView && serviceView.openRevision])

  React.useEffect(() => {
    const guest = codegWebviewRef.current
    const auth = codegGuestAuth
    if (!auth || !codegServiceView || codegServiceView.managedBootstrap === true
        || auth.service !== codegServiceView || codegServiceView.targetId !== auth.targetId || !guest
        || typeof guest.addEventListener !== 'function'
        || typeof guest.executeJavaScript !== 'function') return undefined
    const expectedOrigin = auth.origin
    // The token never enters the script text raw: JSON.stringify keeps it a
    // single quoted literal, and the regex above already narrowed the charset.
    const storeToken = "window.__tetherEmbeddedHost=true;try{sessionStorage.setItem('tether_embedded_host','1')}catch(_){}localStorage.setItem('codeg_token'," + JSON.stringify(auth.token) + ")"
    const guestRoute = () => {
      if (!matchesCodegGuest({ pane: codegPane, element: guest })) return null
      try {
        const current = new URL(guest.getURL())
        if (current.origin !== expectedOrigin) return null
        return current.pathname
      } catch (_) { return null }
    }
    const atCodegEntry = (path) => path === '/' || path === '/login' || path.startsWith('/login/')
    const reachWorkspace = (path, allowRedirect) => {
      if (path === null || !matchesCodegGuest({ pane: codegPane, element: guest })) return
      void guest.executeJavaScript(storeToken).then(() => {
        const current = guestRoute()
        if (!allowRedirect || !atCodegEntry(current)) return
        // A rejected token would bounce back to /login; one bounce per token
        // keeps a stale runtime from looping the guest.
        const redirectKey = auth.targetId + '\u0000' + auth.token
        if (codegRedirected.current === redirectKey) return
        codegRedirected.current = redirectKey
        return guest.executeJavaScript("location.replace('/workspace?tether_home=1')")
      }).catch(() => { /* the guest keeps its own token form */ })
    }
    const onLoad = () => reachWorkspace(guestRoute(), true)
    const onInPage = (event) => {
      if (!event || event.isMainFrame !== true || typeof event.url !== 'string') return
      let path = ''
      try {
        const current = new URL(event.url)
        if (current.origin !== expectedOrigin) return
        path = current.pathname
      } catch (_) { return }
      if (!atCodegEntry(path)) return
      reachWorkspace(path, true)
    }
    guest.addEventListener('dom-ready', onLoad)
    guest.addEventListener('did-finish-load', onLoad)
    guest.addEventListener('did-navigate-in-page', onInPage)
    try {
      if (typeof guest.isLoadingMainFrame === 'function' && !guest.isLoadingMainFrame()) onLoad()
    } catch (_) { /* the guest may not be attached yet */ }
    return () => {
      guest.removeEventListener('dom-ready', onLoad)
      guest.removeEventListener('did-finish-load', onLoad)
      guest.removeEventListener('did-navigate-in-page', onInPage)
    }
  }, [codegGuestAuth, codegPane, codegServiceView])

  React.useEffect(() => {
    const guest = codegWebviewRef.current
    if (!codegServiceView || !guest
        || typeof guest.addEventListener !== 'function') return undefined
    const onInPageNavigation = (event) => {
      if (!event || event.isMainFrame !== true || typeof event.url !== 'string'
          || !matchesCodegGuest({ pane: codegPane, element: guest })) return
      let actionUrl
      try {
        actionUrl = new URL(event.url)
        if (actionUrl.origin !== new URL(codegServiceView.endpoint).origin) return
      } catch (_) { return }
      const params = new URLSearchParams(actionUrl.hash.slice(1))
      const action = params.get('tether_action')
      const currentAction = 'location.origin === ' + JSON.stringify(actionUrl.origin)
        + ' && location.hash === ' + JSON.stringify(actionUrl.hash)
      const clearAction = "history.replaceState(history.state, '', location.pathname + location.search)"
      const clearActionHash = () => {
        if (typeof guest.executeJavaScript === 'function') {
          void guest.executeJavaScript('if (' + currentAction + ') ' + clearAction).catch(() => {})
        }
      }
      if (action === 'open_system_settings' && actionUrl.hash === '#tether_action=open_system_settings') {
        clearActionHash()
        codegScopeRef.current.openSystemSettings?.()
        return
      }
      if (action === 'editor_preferences') {
        if (actionUrl.hash.length > 1600) return
        try {
          const preference = JSON.parse(params.get('value'))
          acceptEditorPreferences(guest, params.get('binding'), preference, params.get('initial') === '1')
        } catch (_) { /* invalid preferences */ }
        clearActionHash()
        return
      }
      if (action === 'settings_ready' && typeof guest.executeJavaScript === 'function') {
        const binding = params.get('editor_binding') === '1' ? bindCodegGuest(guest, codegPane, actionUrl.origin) : null
        const settings = { ...readCodegAppearance(), ...(binding
          ? editorSettingsFor(binding)
          : { editorBindingVersion: 1 }) }
        // The workspace router can clear the hash before the async reply runs.
        // Reply on the same page, but only clear the exact settings action.
        const settingsHash = JSON.stringify(actionUrl.hash)
        const script = 'if (location.origin === ' + JSON.stringify(actionUrl.origin)
          + ' && location.pathname === ' + JSON.stringify(actionUrl.pathname)
          + ' && (location.hash === "" || location.hash === ' + settingsHash + ')) {'
          + 'if (location.hash === ' + settingsHash + ') ' + clearAction + ';'
          + 'window.postMessage(' + JSON.stringify(settings) + ', location.origin) }'
        void guest.executeJavaScript(script).catch(() => {})
        return
      }
      if (action === 'refresh_extensions_overview') {
        const requestIds = params.getAll('request_id')
        const requestId = requestIds[0] || ''
        const validBridge = requestIds.length === 1 && /^[0-9a-f-]{36}$/i.test(requestId)
        if (validBridge && !handledAgentAccountRequests.current.has(requestId)) {
          handledAgentAccountRequests.current.add(requestId)
          if (handledAgentAccountRequests.current.size > 128) {
            handledAgentAccountRequests.current.delete(handledAgentAccountRequests.current.values().next().value)
          }
          void refreshHostExtensionsOverview()
        }
        clearActionHash()
        return
      }
      if (action !== 'open_herdr' && action !== 'open_cli' && action !== 'pick_folder' && action !== 'agent_accounts' && action !== 'magpie_control' && action !== 'session_restore') return
      const requestIds = params.getAll('request_id')
      const requestId = requestIds[0] || ''
      const actionKeys = Array.from(params.keys()).sort().join(',')
      if (action === 'session_restore') {
        // Exact key set: request id, one action and one payload — nothing else
        // can ride in on the hash. The payload carries only session ids.
        const validBridge = requestIds.length === 1 && /^[0-9a-f-]{36}$/i.test(requestId)
          && actionKeys === 'payload,request_id,tether_action'
          && params.getAll('tether_action').length === 1
        if (validBridge && !handledAgentAccountRequests.current.has(requestId)) {
          handledAgentAccountRequests.current.add(requestId)
          if (handledAgentAccountRequests.current.size > 128) {
            handledAgentAccountRequests.current.delete(handledAgentAccountRequests.current.values().next().value)
          }
          let sessionIds = null
          try {
            const parsed = JSON.parse(params.get('payload') || 'null')
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.sessionIds)) sessionIds = parsed.sessionIds
          } catch (_) { /* ignore malformed payload */ }
          void runSessionRestoreBridge({ id: requestId, sessionIds, mode: 'webview', source: null, guest })
        }
        clearActionHash()
        return
      }
      if (action === 'magpie_control') {
        const op = params.get('op') || 'status'
        const validBridge = requestIds.length === 1 && /^[0-9a-f-]{36}$/i.test(requestId)
          && !!MAGPIE_CONTROL_OPS[op]
        if (validBridge && !handledAgentAccountRequests.current.has(requestId)) {
          handledAgentAccountRequests.current.add(requestId)
          if (handledAgentAccountRequests.current.size > 128) {
            handledAgentAccountRequests.current.delete(handledAgentAccountRequests.current.values().next().value)
          }
          void runMagpieControlBridge({ id: requestId, op, mode: 'webview', source: null, guest })
        }
        clearActionHash()
        return
      }
      if (action === 'agent_accounts') {
        const op = params.get('op') || ''
        const agentParam = params.get('agent') || ''
        const validBridge = requestIds.length === 1 && /^[0-9a-f-]{36}$/i.test(requestId)
          && !!AGENT_ACCOUNT_BRIDGE_OPS[op]
        if (validBridge && !handledAgentAccountRequests.current.has(requestId)) {
          handledAgentAccountRequests.current.add(requestId)
          if (handledAgentAccountRequests.current.size > 128) {
            handledAgentAccountRequests.current.delete(handledAgentAccountRequests.current.values().next().value)
          }
          let bridgeArgs = {}
          const payloadStr = params.get('payload')
          if (payloadStr) {
            try {
              const parsed = JSON.parse(payloadStr)
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) bridgeArgs = parsed
            } catch (_) { /* ignore malformed payload */ }
          }
          for (const key of ['profile', 'name', 'login_id', 'mode', 'startRequestId']) {
            const val = params.get(key)
            if (val != null && bridgeArgs[key] == null) bridgeArgs[key] = val
          }
          if (params.get('fresh') === '1' && bridgeArgs.fresh == null) bridgeArgs.fresh = true
          void runAgentAccountsBridge({ id: requestId, op, agent: agentParam, args: bridgeArgs, mode: 'webview', source: null, guest })
        }
        clearActionHash()
        return
      }
      if (action === 'pick_folder') {
        // The pick request may name what it wants (folder or file) and whether
        // several answers are allowed; the keys stay a closed set so nothing
        // else can ride in on the hash.
        const pickKind = params.get('pick_kind')
        const pickMultiple = params.get('pick_multiple')
        const pickPurpose = params.get('pick_purpose')
        const pickCliNames = params.get('pick_cli_names')
        const cliPathInput = pickPurpose === 'agent-cli' && pickKind === 'file' && pickMultiple === null
        const extraKeys = actionKeys.split(',').filter((key) => key !== ''
          && key !== 'tether_action' && key !== 'request_id'
          && key !== 'pick_kind' && key !== 'pick_multiple' && key !== 'pick_purpose' && key !== 'pick_cli_names')
        const validFolderPick = requestIds.length === 1
          && extraKeys.length === 0
          && params.getAll('tether_action').length === 1
          && (pickKind === null || pickKind === 'folder' || pickKind === 'file')
          && (pickMultiple === null || pickMultiple === '1')
          && params.getAll('pick_purpose').length <= 1
          && (pickPurpose === null || cliPathInput)
          && params.getAll('pick_cli_names').length <= 1
          && (pickCliNames === null || (cliPathInput && pickCliNames.length <= 780))
          && /^[0-9a-f-]{36}$/i.test(requestId)
        if (validFolderPick) {
          const request = {
            id: requestId, mode: 'webview', source: null, guest,
            deviceId: device, openRevision: codegOpenRevisionValue,
            kind: pickKind === 'file' ? 'file' : 'folder',
            multiple: pickMultiple === '1', cliPathInput,
            cliNames: pickCliNames ? cliFileNames(pickCliNames.split(',')) : []
          }
          setFolderPick((current) => current && current.id === requestId ? current : request)
        }
        clearActionHash()
        return
      }
      const agentTypes = params.getAll('agent_type')
      const cwds = params.getAll('cwd')
      const codegAgentType = agentTypes[0] || ''
      const cwd = cwds[0] || ''
      const fixedAction = requestIds.length === 1 && agentTypes.length === 1
        && cwds.length === 1 && actionKeys === 'agent_type,cwd,request_id,tether_action'
        && params.getAll('tether_action').length === 1
        && /^[0-9a-f-]{36}$/i.test(requestId)
        && cwd.length > 0 && cwd.length <= 4096 && !cwd.includes('\0')
      if (fixedAction && !handledAgentLaunchRequests.current.has(requestId)) {
        handledAgentLaunchRequests.current.add(requestId)
        if (handledAgentLaunchRequests.current.size > 128) {
          handledAgentLaunchRequests.current.delete(handledAgentLaunchRequests.current.values().next().value)
        }
        if (action === 'open_herdr') openHerdr(cwd, codegAgentType)
        else openRuntimeCli(cwd, codegAgentType)
      }
      clearActionHash()
    }
    const onNavigation = (event) => {
      if (event.isMainFrame && !event.isInPlace && codegBridgeRef.current?.element === guest) {
        codegBridgeRef.current = null
      }
    }
    guest.addEventListener('did-start-navigation', onNavigation)
    guest.addEventListener('did-navigate-in-page', onInPageNavigation)
    return () => {
      guest.removeEventListener('did-start-navigation', onNavigation)
      guest.removeEventListener('did-navigate-in-page', onInPageNavigation)
    }
  }, [codegPane, codegServiceView, codegOpenRevisionValue, device, herdrAvailable])

  React.useEffect(() => {
    const capPatch = {
      herdrAvailable: !!herdrAvailable,
      herdrInstalled: !!herdrInstalled,
      agentAccountsBridge: true,
      sessionRestoreBridge: true,
      agentCliPathPicker: true,
      agentCliPickerNames: true,
      ...(magpieStatus ? { magpie: magpieStatus } : {}),
      ...(extensionsOverview ? { extensionsOverview } : {}),
    }
    const postPayload = {
      type: 'tether:host-capabilities',
      herdrAvailable: !!herdrAvailable,
      herdrInstalled: !!herdrInstalled,
      agentAccountsBridge: true,
      sessionRestoreBridge: true,
      agentCliPathPicker: true,
      agentCliPickerNames: true,
      ...(magpieStatus ? { magpie: magpieStatus } : {}),
      ...(extensionsOverview ? { extensionsOverview } : {}),
    }
    const capabilitiesScript =
      'window.__tetherHostCapabilities=Object.assign({},window.__tetherHostCapabilities,'
      + JSON.stringify(capPatch)
      + ');window.postMessage(' + JSON.stringify(postPayload) + ',"*")'
    const guest = codegWebviewRef.current
    if (codegServiceView
        && guest && typeof guest.executeJavaScript === 'function') {
      const pushToGuest = () => {
        try { void guest.executeJavaScript(capabilitiesScript).catch(() => {}) } catch (_) {}
      }
      if (typeof guest.addEventListener === 'function') {
        guest.addEventListener('dom-ready', pushToGuest)
        guest.addEventListener('did-finish-load', pushToGuest)
      }
      pushToGuest()
      return () => {
        if (typeof guest.removeEventListener === 'function') {
          guest.removeEventListener('dom-ready', pushToGuest)
          guest.removeEventListener('did-finish-load', pushToGuest)
        }
      }
    }
    const frame = runtimeFrame.current
    if (frame && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage(postPayload, '*')
      } catch (_) {}
    }
    return undefined
  }, [herdrAvailable, herdrInstalled, magpieStatus, extensionsOverview, codegPane, codegServiceView])

  const installAgent = async (agent) => {
    if (!device || installing) return
    setInstalling(agent.id)
    try {
      const result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_install', { id: agent.id })
      if (result && result.catalog) {
        writeCatalog(device, result.catalog)
        setCatalog(result.catalog)
      }
      if (result && result.action === 'manual') {
        throw new Error((result.message || '需要官方安装器') + (result.url ? '：' + result.url : ''))
      }
    } catch (error) {
      fail(error)
    } finally {
      setInstalling('')
    }
  }

  const defaultAgentCwd = () => {
    const target = devices.find((item) => item && item.device_id === device)
    const caps = (target && target.capabilities) || {}
    const value = caps.workspace || caps.workspaces_root || ''
    return typeof value === 'string' ? value : ''
  }

  const openAgent = (agent, surface, harness) => {
    if (surface === 'workbench') { if (onOpenWorkbench) onOpenWorkbench(); return }
    if (surface === 'web') { void openWeb(agent); return }
    if (surface === 'acp' && harness) { setHomeOpen(false); void start(harness); setWorkspaceOpen(false); return }
    setHomeOpen(false)
    openTerminal(agent, defaultAgentCwd())
  }

  const field = {
    height: 28, boxSizing: 'border-box', border: '1px solid ' + C.line,
    borderRadius: 7, padding: '0 9px', background: C.bg, color: C.ink, fontSize: 12
  }
  const toolDetail = (update) => {
    const parts = []
    const content = update && update.content
    if (Array.isArray(content)) {
      for (const entry of content) {
        if (!entry || typeof entry !== 'object') continue
        if (entry.type === 'text' && entry.text) parts.push(entry.text)
        else if (entry.type === 'content' && entry.content && entry.content.text) parts.push(entry.content.text)
      }
    } else if (content && typeof content === 'object' && content.text) {
      parts.push(content.text)
    }
    if (update && update.rawInput) {
      try { parts.push(JSON.stringify(update.rawInput, null, 2)) } catch (_) {}
    }
    return parts.join(String.fromCharCode(10)).slice(0, 4000)
  }

  const button = {
    height: 28, padding: '0 14px', border: 0, borderRadius: 7, fontSize: 12,
    cursor: 'pointer', color: '#fff', background: C.blue
  }
  const nativeWorkbench = host && host.kind === 'app' && host.workbench
  const codegService = serviceCatalog && serviceCatalog.services
    ? serviceCatalog.services.find((service) => service.id === 'codeg') : null
  const desktopService = serviceCatalog && serviceCatalog.services
    ? serviceCatalog.services.find((service) => service.id === 'desktop') : null
  const serviceStateLabel = { missing: '未安装', stopped: '已停止', starting: '启动中', ready: '已就绪', failed: '启动失败' }
  const codegUnavailableLabel = codegService && codegService.reason_code === 'bad_op'
    ? '升级节点后可用'
    : codegService && codegService.reason_code === 'device_not_found' ? '目标节点未连接' : '服务不可用'
  const legacyCodegBlocked = !!(serviceCatalog && serviceCatalog.legacy === true
    && (!codegService || !['ready', 'stopped'].includes(codegService.state)
      || (codegService.state === 'ready' && codegService.open_mode !== 'legacy-codeg')))
  const legacyCodegLabel = codegService && codegService.state === 'missing' ? 'Codeg 未安装'
    : codegService && codegService.state === 'stopped' ? 'Codeg 未运行'
      : 'Codeg 状态异常'

  React.useEffect(() => {
    if (!codegPane || !codegEndpoint) return undefined
    const iframe = codegPane.kind === 'web'
    const element = iframe ? runtimeFrame.current : codegWebviewRef.current
    if (!element) return undefined
    const origin = (typeof window !== 'undefined' && window.location?.href ? new URL(codegEndpoint, window.location.href) : new URL(codegEndpoint)).origin
    const payload = { type: 'tether:codeg-guest-activity', active: !!(isActive && workspaceOpen && activePane === codegPane.key) }
    const send = () => {
      if (!matchesCodegGuest({ pane: codegPane, element })) return
      if (payload.active && refreshCodegRef.current) notifyCodegCatalogRefresh()
      if (iframe) {
        element.contentWindow?.postMessage(payload, origin)
        return
      }
      const script = 'location.origin === ' + JSON.stringify(origin)
        + ' && (window.__tetherNativeDshActive = ' + JSON.stringify(payload.active)
        + ', window.postMessage(' + JSON.stringify(payload) + ', location.origin))'
      try { void element.executeJavaScript(script).catch(() => {}) } catch (_) { /* guest is attaching */ }
    }
    const loaded = iframe ? 'load' : 'did-finish-load'
    const onReady = (event) => {
      if (event.source === element.contentWindow && event.origin === origin
          && event.data?.type === 'tether:codeg-guest-activity-request') send()
    }
    if (iframe) window.addEventListener('message', onReady)
    element.addEventListener(loaded, send)
    send()
    let current = true
    if (payload.active) {
      void syncDeviceSessionIndex(post, device).then(() => { if (current) send() }).catch(() => {})
    }
    return () => {
      current = false
      element.removeEventListener(loaded, send)
      if (iframe) window.removeEventListener('message', onReady)
    }
  }, [activePane, codegEndpoint, codegPane, isActive, workspaceOpen])

  const paneBody = (pane) => pane.kind === 'web'
    ? (pane.url ? h('iframe', {
      key: pane.key === 'codeg:home' ? pane.key + ':' + pane.url : pane.key, title: pane.title, src: pane.url,
      ref: pane.key === 'codeg:home' ? runtimeFrame : undefined,
      onLoad: pane.key === 'codeg:home' ? (event) => {
        try {
          const frame = runtimeFrame.current
          if (frame === event.currentTarget && frame.contentWindow && codegScopeRef.current.pane === pane) {
            const origin = new URL(pane.url).origin
            frame.contentWindow.postMessage({
              type: 'tether:host-capabilities',
              herdrAvailable: !!herdrAvailable,
              herdrInstalled: !!herdrInstalled,
              agentAccountsBridge: true,
              sessionRestoreBridge: true,
              agentCliPathPicker: true,
              agentCliPickerNames: true,
              ...(magpieStatus ? { magpie: magpieStatus } : {}),
              ...(extensionsOverview ? { extensionsOverview } : {}),
            }, origin)
            let locale = 'zh_cn'
            let chatAnimations = true
            let chatContentWidth = 768
            let closeBehavior = 'minimize'
            try { locale = window.localStorage.getItem('tether.locale') || 'zh_cn' } catch (_) {}
            try { chatAnimations = window.localStorage.getItem('tether.chatAnimations') !== '0' } catch (_) {}
            try { const w = Number(window.localStorage.getItem('tether.chatWidth')); if (Number.isFinite(w) && w >= 480) chatContentWidth = w } catch (_) {}
            try {
              const cb = window.localStorage.getItem('tether.closeBehavior') || 'minimize'
              closeBehavior = cb === 'tray' ? 'minimize' : cb === 'quit' ? 'exit' : cb
            } catch (_) {}
            frame.contentWindow.postMessage({
              ...readCodegAppearance(), locale,
              chatAnimations, chatContentWidth, closeBehavior
            }, origin)
          }
        } catch (_) {}
      } : undefined,
      style: { flex: '1 1 auto', width: '100%', minHeight: 0, border: 0, background: C.bg || 'transparent' },
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads'
    }) : h('div', { style: { flex: '1 1 auto', display: 'grid', placeItems: 'center', color: C.mute, fontSize: 12, background: C.bg } },
      '正在启动 ' + pane.title + '…'))
    : pane.kind === 'native-service'
      ? h('div', { style: { flex: '1 1 auto', minHeight: 0, minWidth: 0, position: 'relative', display: 'flex' } },
        h('webview', { key: pane.service.serviceId === 'codeg'
          ? pane.key + ':' + pane.service.endpoint + ':' + (pane.service.openRevision || 0) : pane.key,
          ref: pane.service.serviceId === 'codeg' ? codegWebviewRef : desktopWebviewRef,
          title: pane.title, src: pane.service.endpoint, partition: pane.service.partition,
          style: { flex: '1 1 auto', width: '100%', minHeight: 0, border: 0, background: '#fff' } }),
        pane.service.serviceId === 'codeg' ? h(CodegBrowserTabs, {
          key: pane.key + ':' + pane.service.endpoint + ':' + (pane.service.openRevision || 0) + ':browsers',
          React, controller: browserTabs, visible: isActive && isCurrentTarget && workspaceOpen && activePane === pane.key
        }) : null,
        pane.service.serviceId === serviceView?.serviceId && serviceFrameState === 'loading' ? h('div', { role: 'status', style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
          background: 'rgba(255,255,255,.94)', color: C.sub, fontSize: 13, pointerEvents: 'none' } }, '正在连接目标 ' + pane.title + '…') : null,
        pane.service.serviceId === serviceView?.serviceId && serviceFrameState === 'error' ? h('div', { role: 'alert', style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
          alignContent: 'center', gap: 10, padding: 24, background: C.bg, color: C.sub, fontSize: 13, textAlign: 'center' } },
          h('span', null, '目标 ' + pane.title + ' 页面连接失败。请检查设备连接后重试。'),
          h('button', { type: 'button', onClick: () => { void openNativeCodeg() }, style: button }, '重试')) : null)
    : h(createTerminalDock, {
      key: pane.key, React, Glyph, post, C, device: pane.targetId || device, cwd: pane.cwd || '',
      initialAgent: pane.agentId || '', initialShell: pane.shell || '', initialHerdrProject: pane.herdrProject || false,
      initialSessionId: pane.terminalId || '',
      initialHerdrAgentType: pane.herdrAgentType || '',
      initialRuntimeAgentType: pane.runtimeAgentType || '',
      initialCommand: pane.initialCommand || '', initialArgv: pane.initialArgv || null, label: pane.title,
      themeMode: 'dark', fill: true,
      height: Math.max(420, (typeof window !== 'undefined' ? window.innerHeight : 900) - 168),
      onClose: () => closePane(pane.key)
    })
  const showWorkspaceHeader = !!activePane && (activePane !== 'codeg:home' || serviceView && serviceView.serviceId === 'desktop')
  const workspace = panes.length ? h('div', {
    key: 'workspace',
    'aria-hidden': !workspaceOpen ? 'true' : undefined,
    style: {
      flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.bg,
      visibility: workspaceOpen ? 'visible' : 'hidden',
      opacity: workspaceOpen ? 1 : 0,
      pointerEvents: workspaceOpen ? 'auto' : 'none'
    }
  },
    showWorkspaceHeader ? h('div', { style: { display: 'flex', alignItems: 'center', height: 42, flex: '0 0 42px', padding: '0 12px', borderBottom: '1px solid ' + C.line } },
      activePane && activePane !== 'codeg:home' ? h('button', {
        key: 'back-to-codeg', type: 'button',
        onClick: () => {
          if (panes.some((pane) => pane.key === 'codeg:home')) setActivePane('codeg:home')
          else { setWorkspaceOpen(false); setActivePane('') }
        },
        style: { height: 28, padding: '0 10px', border: '1px solid ' + C.line, borderRadius: 8, background: C.bg,
          color: C.ink, fontSize: 11.5, cursor: 'pointer' }
      }, panes.some((pane) => pane.key === 'codeg:home') ? '← 返回 Codeg' : '← 返回 Agent 主页') : null,
      serviceView && serviceView.serviceId === 'desktop' && activePane === (serviceView.paneKey || 'codeg:home')
        ? h('div', { role: 'status', style: { marginLeft: 'auto', color: C.sub, fontSize: 11.5 } },
          serviceView.viewOnly ? '只读视图' + (serviceView.viewOnlyReason ? ' · ' + serviceView.viewOnlyReason : '')
            : serviceView.consent === 'none' ? '已启用无人值守授权' : '等待目标用户确认',
          Number.isFinite(serviceView.nativeSessionExpiresAt) ? ' · 会话最晚 ' + new Date(serviceView.nativeSessionExpiresAt).toLocaleString() + ' 结束' : '') : null,
      serviceView && serviceView.serviceId === 'desktop' && activePane === (serviceView.paneKey || 'codeg:home') ? h('button', { type: 'button', onClick: () => void closeNativeDesktop(),
        style: { marginLeft: serviceView.serviceId === 'desktop' ? 10 : 'auto', height: 28, padding: '0 10px', border: '1px solid ' + C.line, borderRadius: 8,
          background: C.bg, color: C.sub, fontSize: 11.5, cursor: 'pointer' }
      }, '结束远程桌面并撤销授权') : null) : null,
    h('div', { style: { flex: '1 1 auto', minHeight: 0, position: 'relative', display: 'flex', overflow: 'hidden' } },
      ...panes.map((pane) => {
        const paneActive = pane.key === activePane
        return h('div', {
          key: pane.key,
          className: paneActive ? 'tether-tab-reveal' : undefined,
          'aria-hidden': !paneActive ? 'true' : undefined,
          style: {
            position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0,
            visibility: paneActive ? 'visible' : 'hidden',
            opacity: paneActive ? 1 : 0,
            pointerEvents: paneActive ? 'auto' : 'none',
            zIndex: paneActive ? 2 : -1
          }
        }, paneBody(pane))
      })))
    : null
  const homeButton = { height: 28, padding: '0 10px', border: '1px solid ' + C.line, borderRadius: 8,
    background: C.bg, color: C.ink, fontSize: 11.5, cursor: 'pointer' }
  const agentHomeView = !panes.length && homeOpen && !catalogOpen ? h('div', { key: 'agent-home', style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.bg } },
    h('div', { style: { height: 42, flex: '0 0 42px', display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', borderBottom: '1px solid ' + C.line } },
      h('button', { type: 'button', onClick: () => setHomeOpen(false), style: homeButton }, '← 返回工作台'),
      h('strong', { style: { fontSize: 13 } }, 'Agent 主页'),
      h('button', { type: 'button', disabled: !device, onClick: () => setCatalogOpen(true), style: { ...homeButton, marginLeft: 'auto' } }, 'CLI 目录'),
      h('button', {
        type: 'button', title: '刷新 Agent 状态', 'aria-label': '刷新 Agent 状态',
        'aria-busy': catalogRefreshing, disabled: catalogRefreshing, className: 'tether-hover',
        onClick: () => {
          refreshCodegRef.current = true
          notifyCodegCatalogRefresh()
          void loadCatalog(true)
        },
        style: { width: 28, height: 28, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6,
          background: 'transparent', color: C.mute, cursor: catalogRefreshing ? 'default' : 'pointer' }
      }, h('span', { className: catalogRefreshing ? 'tether-spin' : undefined, style: { display: 'grid', placeItems: 'center' } },
        h(Glyph, { name: 'refresh', size: 15 })))),
    h(AgentHome, { React, Glyph, C, post, device, catalog, harnesses, panes, loading: catalogBusy,
      error: catalogError, installing, onInstall: installAgent, onOpen: openAgent,
      onOpenCatalog: () => setCatalogOpen(true), onOpenPane: (key) => { setActivePane(key); setWorkspaceOpen(true) },
      onClosePane: closePane })) : null
  const sessionView = session ? h('div', { key: 'acp-session', style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.bg } },
    h('div', { style: { height: 42, flex: '0 0 42px', display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', borderBottom: '1px solid ' + C.line } },
      h('button', { type: 'button', onClick: () => { void stop(); setHomeOpen(true) }, style: homeButton }, '← 返回 Agent 主页'),
      h('strong', { style: { fontSize: 13 } }, (agent && (agent.title || agent.name)) || '结构化会话'),
      models.length ? h('button', { type: 'button', onClick: () => setModelOpen(!modelOpen), style: { ...homeButton, marginLeft: 'auto' } },
        (models.find((item) => item.modelId === model) || {}).name || model || '模型') : null),
    tabs.length > 1 ? h('div', { style: { display: 'flex', gap: 6, padding: '8px 12px', borderBottom: '1px solid ' + C.line } },
      tabs.map((tab) => h('button', { key: tab.id, type: 'button', onClick: () => selectTab(tab.id),
        style: { height: 26, padding: '0 8px', border: '1px solid ' + C.line, borderRadius: 7, background: tab.id === session ? C.soft : C.bg, color: C.ink, fontSize: 11.5, cursor: 'pointer' } }, tab.name))) : null,
    h('div', { ref: transcriptRef, style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 } },
      ...items.map((item, index) => h('div', { key: index, style: { fontSize: 12, lineHeight: '19px', color: item.kind === 'error' ? C.red : item.kind === 'user' ? C.ink : C.sub, background: item.kind === 'user' ? C.soft : 'transparent', border: '1px solid ' + (item.kind === 'user' ? C.line : 'transparent'), borderRadius: 8, padding: item.kind === 'user' ? '7px 9px' : 0, maxWidth: '92%' } },
        item.kind === 'user' ? '你：' : item.kind === 'tool' ? ((item.title || '工具') + ' · ' + (item.status || '') + '：') : item.kind === 'plan' ? '计划：' : '',
        item.text || (item.entries || []).join(' / ') || item.detail || ''))),
    pending.length ? h('div', { role: 'alert', style: { margin: '0 12px 8px', padding: 10, border: '1px solid ' + C.line, borderRadius: 8, background: C.soft } },
      ...pending.map((entry) => h('div', { key: entry.requestId, style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
        h('span', { style: { fontSize: 12 } }, entry.title || '需要确认'),
        ...(entry.options || []).map((option) => h('button', { key: option.optionId, type: 'button', onClick: () => void reply(entry.requestId, option.optionId), style: { height: 26, padding: '0 8px', border: '1px solid ' + C.line, borderRadius: 7, background: C.bg, color: C.ink, fontSize: 11.5, cursor: 'pointer' } }, option.name || option.label || option.optionId))))) : null,
    h('form', { onSubmit: send, style: { display: 'flex', gap: 8, padding: 12, borderTop: '1px solid ' + C.line } },
      h('textarea', { value: input, onChange: (event) => setInput(event.target.value), placeholder: '输入消息', disabled: !ready || busy, style: { flex: '1 1 auto', minHeight: 46, boxSizing: 'border-box', border: '1px solid ' + C.line, borderRadius: 8, padding: '8px 9px', background: C.bg, color: C.ink, fontSize: 12, resize: 'none' } }),
      h('button', { type: 'submit', disabled: busy || !ready || !input.trim(), style: { ...button, alignSelf: 'flex-end' } }, busy ? '处理中…' : '发送'))) : null
  const autoOpenAttemptedRef = React.useRef('')
  React.useEffect(() => {
    if (!settingsRequestId) return undefined
    setCatalogOpen(false)
    const timeout = setTimeout(() => {
      if (codegScopeRef.current.settingsRequestId !== settingsRequestId) return
      onCodegSettingsSettled(settingsRequestId, '当前目标的 CodeG 未响应设置入口。请确认工作台已就绪，或升级目标节点后重试。')
    }, 10000)
    return () => clearTimeout(timeout)
  }, [settingsRequestId, onCodegSettingsSettled])
  React.useEffect(() => {
    if (!isActive || !settingsRequestId || !codegEndpoint) return undefined
    setActivePane('codeg:home')
    setWorkspaceOpen(true)
    const frame = codegPane.kind === 'web' ? runtimeFrame.current : null
    const guest = codegPane.kind === 'native-service' ? codegWebviewRef.current : null
    const origin = new URL(codegEndpoint).origin
    const payload = { type: settingsMessageType, id: settingsRequestId, targetId: device,
      bootstrapRevision: codegPane.service?.bootstrapRevision ?? 0,
      openRevision: codegPane.service?.openRevision ?? 0 }
    const matchesRequest = () => {
      const scope = codegScopeRef.current
      return scope.settingsRequestId === payload.id && scope.settingsMessageType === payload.type
        && matchesCodegGuest({ pane: codegPane, element: frame || guest })
    }
    // The Electron bridge acknowledges the cancelable event inside the guest.
    const script = 'location.origin === ' + JSON.stringify(origin) +
      ' && !window.dispatchEvent(new MessageEvent("message", {data:' + JSON.stringify(payload) +
      ',source:window,origin:location.origin,cancelable:true}))'
    let settled = false
    let guestPending = false
    const settle = (error) => {
      if (settled || !matchesRequest()) return
      settled = true
      onCodegSettingsSettled(settingsRequestId, error)
    }
    const onMessage = (event) => {
      const ack = event.data
      if (frame && event.source === frame.contentWindow && event.origin === origin &&
          ack?.type === settingsMessageType + '-ack' && ack.id === settingsRequestId &&
          ((ack.targetId === payload.targetId && ack.bootstrapRevision === payload.bootstrapRevision &&
            ack.openRevision === payload.openRevision) ||
           (settingsMessageType === 'tether:open-delegation-settings' && ack.targetId === undefined &&
            ack.bootstrapRevision === undefined && ack.openRevision === undefined))) {
        settle()
      }
    }
    const send = async () => {
      if (settled || !matchesRequest()) return
      if (frame?.contentWindow) {
        frame.contentWindow.postMessage(payload, origin)
      } else if (guest && !guestPending) {
        guestPending = true
        try {
          if (new URL(guest.getURL()).origin === origin && await guest.executeJavaScript(script)) settle()
        } catch (_) { /* The guest may still be navigating. Retry until the deadline. */ }
        finally { guestPending = false }
      }
    }
    window.addEventListener('message', onMessage)
    const retry = setInterval(send, 300)
    void send()
    return () => {
      settled = true
      window.removeEventListener('message', onMessage)
      clearInterval(retry)
    }
  }, [settingsRequestId, settingsMessageType, codegPane, codegEndpoint, onCodegSettingsSettled])
  React.useEffect(() => {
    if (!isActive || !nativeWorkbench || !device || catalogOpen || codegEndpoint) return
    if (!settingsRequestId && (panes.length || homeOpen || session)) return
    if (serviceCatalogBusy || serviceOpening || workbenchLoginRequired || workbenchLoginBusy) return
    if (!codegService || legacyCodegBlocked || !['ready', 'stopped'].includes(codegService.state)) return
    const attemptKey = device + ':' + homeRetry + ':' + settingsRequestId
    if (autoOpenAttemptedRef.current === attemptKey) return
    autoOpenAttemptedRef.current = attemptKey
    void openNativeCodeg()
  }, [isActive, nativeWorkbench, device, catalogOpen, panes.length, homeOpen, session,
    serviceCatalogBusy, serviceOpening, workbenchLoginRequired, workbenchLoginBusy,
    codegService && codegService.state, legacyCodegBlocked, homeRetry, codegEndpoint, settingsRequestId])

  return h('div', {
    style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.bg }
  },
    sessionView,
    agentHomeView,
    catalogOpen && homeOpen && device && !panes.length ? h('div', {
      style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', padding: 12 }
    }, h(AgentCatalogView, {
      key: device, React, Glyph, post, C, device,
      onClose: () => {
        setCatalogOpen(false)
        const updated = readCatalog(device)
        if (updated) setCatalog(updated)
      }
    })) : null,
    workspace,
    !panes.length && !homeOpen && !session && nativeWorkbench ? (() => {
      const codegReadyToAutoOpen = isActive && !!codegService && !legacyCodegBlocked
        && ['ready', 'stopped'].includes(codegService.state) && !homeError && !workbenchLoginRequired
      const loading = serviceCatalogBusy || serviceOpening || codegReadyToAutoOpen
      const statusText = workbenchLoginRequired ? '需要登录'
        : homeError ? homeError
          : legacyCodegBlocked ? legacyCodegLabel
            : codegService && codegService.state === 'missing' ? codegUnavailableLabel
              : codegService && codegService.reason ? codegService.reason : '多 Agent 不可用'
      return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, flex: '1 1 auto', padding: 24, color: C.mute, fontSize: 12.5, textAlign: 'center' } },
        h('div', {
          style: { width: 52, height: 52, borderRadius: 14, background: C.soft, color: C.ink,
            display: 'grid', placeItems: 'center', boxShadow: '0 1px 3px rgba(16,24,40,.06)' }
        }, h(Glyph, { name: 'bot', size: 24 })),
        loading
          ? h('div', { role: 'status', 'aria-live': 'polite', style: { display: 'inline-flex', alignItems: 'center', gap: 8, color: C.sub } },
            h('span', { className: 'tether-spin', style: { display: 'grid', placeItems: 'center', color: C.mute } }, h(Glyph, { name: 'refresh', size: 15 })),
            '正在打开多 Agent…')
          : h(React.Fragment, null,
            h('div', { role: 'alert', style: { maxWidth: 420, color: homeError ? C.danger : C.sub } }, statusText),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('button', {
                type: 'button',
                disabled: workbenchLoginBusy || legacyCodegBlocked || (codegService && codegService.state === 'missing'),
                onClick: workbenchLoginRequired ? () => void startWorkbenchLogin()
                  : (codegService && ['ready', 'stopped'].includes(codegService.state) ? () => void openNativeCodeg() : retryAgentsHome),
                style: { ...button, opacity: workbenchLoginBusy || legacyCodegBlocked || (codegService && codegService.state === 'missing') ? 0.55 : 1 }
              }, workbenchLoginBusy ? '登录中…' : workbenchLoginRequired ? '登录' : '重试'),
              (legacyCodegBlocked || (codegService && codegService.state === 'missing') || homeError)
                ? h('button', { type: 'button', onClick: () => setHomeOpen(true), style: homeButton }, 'Agent 主页')
                : null)))
    })() : null,
    !panes.length && !nativeWorkbench && homeError ? h('div', { role: 'alert', style: { display: 'grid', placeItems: 'center', alignContent: 'center', gap: 10, flex: '1 1 auto', color: C.mute, fontSize: 12 } },
      h('div', { style: { color: C.ink, textAlign: 'center' } }, homeError),
      h('button', { type: 'button', onClick: retryAgentsHome, style: button }, '重试')) : null,
    !panes.length && !nativeWorkbench && !homeError ? h('div', { style: { display: 'grid', placeItems: 'center', alignContent: 'center', gap: 10, flex: '1 1 auto', color: C.mute, fontSize: 12 } },
      h('span', { className: 'tether-spin', style: { display: 'grid', placeItems: 'center' } }, h(Glyph, { name: 'refresh', size: 18 })),
      '正在打开多 Agent…') : null,
    folderPick ? h(TetherFolderPickDialog, {
      key: folderPick.id, React, C, Glyph, api, post, device: folderPick.deviceId || device,
      kind: folderPick.kind === 'file' ? 'file' : 'folder',
      multiple: folderPick.multiple === true,
      cliPathInput: folderPick.cliPathInput === true,
      title: folderPick.cliNames?.length ? '选择 ' + folderPick.cliNames.slice(0, 2).join(' / ') : '',
      onDone: closeFolderPick
    }) : null)
}
