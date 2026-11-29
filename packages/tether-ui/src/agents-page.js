import { createTerminalDock } from './terminal-dock.js'
import { TargetFileExplorer } from './target-file-explorer.js'
import { TetherFolderPickDialog } from './tether-folder-pick-dialog.js'
import { AgentHome } from './agents-home.js'
import { readCatalog, writeCatalog, readHarnesses, writeHarnesses } from './agent-cache.js'
import { writeAccount } from './agent-account-cache.js'

const HERDR_SUPPORTED_CODEG_TYPES = new Set([
  'codex', 'claude_code', 'gemini', 'open_code', 'cursor',
  'kimi_code', 'qwen_code', 'qoder'
])

const RUNTIME_AGENT_TYPE_BY_ID = {
  codex: 'codex',
  opencode: 'open_code',
  claude: 'claude_code',
  gemini: 'gemini',
  qoder: 'qoder',
  cursor: 'cursor',
  kimi: 'kimi_code',
  qwen: 'qwen_code',
  openclaw: 'open_claw',
  codebuddy: 'code_buddy',
  mcode: 'minimax_code',
  'command-code': 'command_code'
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
      h(AgentTargetPage, { ...props, isActive: isActive && targetActive,
        initialDevice: target, activeDevice: target, onDeviceChange: onTargetChange }))
    }))
}

function AgentTargetPage({ React, Glyph, post, api, C, host, isActive = true, devices = [], localDevice = '', activeDevice = '', initialDevice = '', onDeviceChange, onOpenWorkbench, onError }) {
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
  const [installing, setInstalling] = React.useState('')
  const [herdrAvailable, setHerdrAvailable] = React.useState(true)
  const [magpieStatus, setMagpieStatus] = React.useState(null)
  const [extensionsOverview, setExtensionsOverview] = React.useState(null)
  const [panes, setPanes] = React.useState([])
  const [activePane, setActivePane] = React.useState('')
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
  const serviceWebviewRef = React.useRef(null)
  const codegOpenRevision = React.useRef(0)
  const codegRedirected = React.useRef('')
  const handledAgentLaunchRequests = React.useRef(new Set())
  const handledAgentAccountRequests = React.useRef(new Set())
  const AGENT_ACCOUNT_BRIDGE_OPS = {
    list: 'agents_accounts',
    save: 'agents_account_save',
    switch: 'agents_account_switch',
    delete: 'agents_account_delete',
    login_start: 'agents_account_login_start',
    login_status: 'agents_account_login_status',
    login_cancel: 'agents_account_login_cancel',
    logout: 'agents_account_logout',
    probe: 'agents_account_probe'
  }
  const runAgentAccountsBridge = async ({ id, op, agent: agentName = '', args = {}, mode, source, guest }) => {
    const fsOp = AGENT_ACCOUNT_BRIDGE_OPS[String(op || '')]
    const sendReply = (reply) => {
      if (mode === 'iframe') {
        try {
          const frame = runtimeFrame.current
          if (source && (!frame || source === frame.contentWindow) && typeof source.postMessage === 'function') {
            source.postMessage(reply, '*')
          }
        } catch (_) {}
      } else if (guest && guest === serviceWebviewRef.current && typeof guest.executeJavaScript === 'function') {
        try { void guest.executeJavaScript('window.postMessage(' + JSON.stringify(reply) + ", '*')").catch(() => {}) } catch (_) {}
      }
    }
    if (!fsOp || !device) {
      sendReply({ type: 'tether:agent-accounts-result', id, ok: false, error: fsOp ? '目标设备未就绪' : '不支持的账号操作' })
      return
    }
    try {
      const body = { ...(args && typeof args === 'object' ? args : {}) }
      if (agentName && body.id == null) body.id = String(agentName)
      const data = await post('/api/devices/' + encodeURIComponent(device) + '/fs/' + fsOp, body)
      sendReply({ type: 'tether:agent-accounts-result', id, ok: true, data })
    } catch (error) {
      sendReply({ type: 'tether:agent-accounts-result', id, ok: false, error: String((error && error.message) || error || '操作失败') })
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
      } else if (guest && guest === serviceWebviewRef.current && typeof guest.executeJavaScript === 'function') {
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
  // An open tether:pick-folder request from the embedded Codeg page:
  // { id, mode: 'iframe' | 'webview', source, kind: 'folder' | 'file', multiple }.
  // The reply goes back over the same channel the request came from — a frame's
  // postMessage, or a window message dispatched inside the webview guest.
  const [folderPick, setFolderPick] = React.useState(null)
  React.useEffect(() => {
    setFolderPick((current) => {
      if (!current) return null
      const rev = (serviceView && serviceView.openRevision) || 0
      if (current.deviceId === device && current.openRevision === rev) return current
      const payload = { type: 'tether:pick-folder-result', id: current.id, cancelled: true }
      if (current.mode === 'iframe') {
        try { if (current.source && typeof current.source.postMessage === 'function') current.source.postMessage(payload, '*') } catch (_) {}
      } else if (current.guest && typeof current.guest.executeJavaScript === 'function') {
        try { void current.guest.executeJavaScript("window.postMessage(" + JSON.stringify(payload) + ", '*')").catch(() => {}) } catch (_) {}
      }
      return null
    })
  }, [device, serviceView && serviceView.openRevision])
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
      && request.openRevision === ((serviceView && serviceView.openRevision) || 0)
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
    if (!guest || guest !== serviceWebviewRef.current || typeof guest.executeJavaScript !== 'function') return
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
    } catch (error) {
      if (!cached) setHarnesses([])
      fail(error)
    } finally {
      setDetecting(false)
    }
  }

  const loadCatalog = async (force) => {
    if (!device) return
    const cached = readCatalog(device)
    if (cached) setCatalog(cached)
    else setCatalogBusy(true)
    setCatalogError('')
    try {
      let result = null
      try {
        result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_catalog',
          { fresh: force === true })
      } catch (_) {
        await new Promise((resolve) => setTimeout(resolve, 400))
        result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_catalog',
          { fresh: false })
      }
      if (result) {
        setCatalog(result)
        writeCatalog(device, result)
      }
    } catch (error) {
      if (!cached) setCatalogError(String((error && (error.message || error.code)) || '读取失败'))
    } finally {
      setCatalogBusy(false)
    }
  }

  React.useEffect(() => { void detect(device) }, [device])
  React.useEffect(() => { void loadCatalog(false) }, [device])
  React.useEffect(() => {
    let cancelled = false
    if (!device) return undefined
    void post('/api/devices/' + encodeURIComponent(device) + '/fs/terminal_shells', {})
      .then((result) => {
        if (cancelled) return
        const list = (result && Array.isArray(result.shells) ? result.shells : [])
        setHerdrAvailable(list.some((item) => item.id === 'herdr' && item.available))
      })
      .catch(() => { if (!cancelled) setHerdrAvailable(false) })
    return () => { cancelled = true }
  }, [device])

  React.useEffect(() => {
    if (!modelOpen) return undefined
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

  const openTerminal = (agent) => {
    addPane({ key: 'term:' + agent.id, kind: 'terminal', agentId: agent.id,
      title: agent.name, icon: agent.icon, color: agent.color, dark: true })
  }

  const openLogin = (agent, command, argv) => {
    if (!agent || (!command && !(Array.isArray(argv) && argv.length))) return
    addPane({ key: 'login:' + agent.id, kind: 'terminal', title: '登录 ' + agent.name,
      icon: agent.icon, dark: true, initialCommand: command, initialArgv: argv })
  }

  const openHerdr = (projectCwd = '', codegAgentType = '') => {
    const reportHerdrError = (message) => {
      setHomeError(message)
      if (typeof onError === 'function') onError(message)
    }
    if (!herdrAvailable) { reportHerdrError('此节点没有 Herdr'); return }
    if (!HERDR_SUPPORTED_CODEG_TYPES.has(codegAgentType)) {
      reportHerdrError('Herdr 暂不支持所选 Agent 类型'); return
    }
    const cwd = typeof projectCwd === 'string' && projectCwd.length <= 4096 && !projectCwd.includes('\0')
      ? projectCwd.trim() : ''
    if (!cwd) { reportHerdrError('打开 Herdr 前请先选择项目'); return }
    const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    const key = 'herdr:' + normalizedCwd + ':' + codegAgentType
    setHomeError('')
    addPane({ key, kind: 'terminal', shell: 'herdr', cwd, herdrProject: true,
      herdrAgentType: codegAgentType, targetId: device,
      title: 'Herdr · ' + codegAgentType, icon: 'bot', dark: true })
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

  React.useEffect(() => {
    const onMessage = (event) => {
      const data = event && event.data
      const frame = runtimeFrame.current
      const pane = panes.find((item) => item.key === 'codeg:home')
      let origin = ''
      try { origin = new URL(pane && pane.url).origin } catch (_) { /* no active Codeg frame */ }
      if (!event || !frame || event.source !== frame.contentWindow || !origin || event.origin !== origin) return
      if (data && data.type === 'tether:open-herdr') openHerdr(data.cwd, data.agent_type)
      if (data && data.type === 'tether:pick-folder') {
        const id = String((data && data.id) || '')
        if (/^[0-9a-f-]{36}$/i.test(id)) {
          setFolderPick({
            id, mode: 'iframe', source: event.source || null, guest: null,
            deviceId: device, openRevision: (serviceView && serviceView.openRevision) || 0,
            kind: data.kind === 'file' ? 'file' : 'folder',
            multiple: data.multiple === true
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
    if (!device || catalogOpen) return undefined
    if (homeOpenedRef.current === device) return undefined
    homeOpenedRef.current = device
    let alive = true
    if (host && host.kind === 'app' && host.workbench) {
      setServiceCatalogBusy(true)
      void host.workbench.catalog(device).then((result) => {
        if (!alive) return
        setServiceCatalog(result)
        setHomeError('')
      }).catch((error) => {
        if (alive) {
          if (error && (error.status === 401 || error.status === 403 || error.code === 'auth_required'
            || error.code === 'oidc_identity_unbound')) setWorkbenchLoginRequired(true)
          setHomeError(String((error && error.message) || error || '服务目录暂不可用。'))
        }
      }).finally(() => {
        if (alive) setServiceCatalogBusy(false)
      })
      return () => { alive = false }
    }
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
          : [...current, { key: 'codeg:home', kind: 'web', title: '主页', url: url + (url.includes('?') ? '&' : '?') + 'next=' + encodeURIComponent('/workspace?tether_home=1') }])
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
            if (!pane) return [...current, { key: 'codeg:home', kind: 'web', title: '主页', url: homeUrl }]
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
      const guestToken = codegRuntimeToken(runtime)
      setCodegGuestAuth(guestToken
        ? { targetId: device, origin: new URL(service.endpoint).origin, token: guestToken }
        : null)
      const homeService = { ...service, endpoint: new URL('/workspace?tether_home=1', service.endpoint).href }
      const currentPane = panes.find((pane) => pane.key === 'codeg:home' && pane.kind === 'native-service')
      const sameBootstrap = preserveExisting && currentPane
        && currentPane.service.endpoint === homeService.endpoint
        && currentPane.service.partition === homeService.partition
        && currentPane.service.bootstrapRevision === homeService.bootstrapRevision
      if (sameBootstrap) {
        setHomeError('')
        return
      }
      homeService.openRevision = ++codegOpenRevision.current
      setServiceFrameState('loading')
      setServiceView(homeService)
      setPanes((current) => current.some((pane) => pane.key === 'codeg:home')
        ? current.map((pane) => pane.key === 'codeg:home' ? { ...pane, kind: 'native-service', service: homeService } : pane)
        : [...current, { key: 'codeg:home', kind: 'native-service', title: 'Codeg', service: homeService }])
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
    const guest = serviceWebviewRef.current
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
  }, [serviceView && serviceView.endpoint, serviceView && serviceView.openRevision])

  React.useEffect(() => {
    const guest = serviceWebviewRef.current
    const auth = codegGuestAuth
    if (!auth || !serviceView || serviceView.serviceId !== 'codeg'
        || serviceView.targetId !== auth.targetId || !guest
        || typeof guest.addEventListener !== 'function'
        || typeof guest.executeJavaScript !== 'function') return undefined
    const expectedOrigin = auth.origin
    // The token never enters the script text raw: JSON.stringify keeps it a
    // single quoted literal, and the regex above already narrowed the charset.
    const storeToken = "window.__tetherEmbeddedHost=true;try{sessionStorage.setItem('tether_embedded_host','1')}catch(_){}localStorage.setItem('codeg_token'," + JSON.stringify(auth.token) + ")"
    const guestRoute = () => {
      try {
        const current = new URL(guest.getURL())
        if (current.origin !== expectedOrigin) return null
        return current.pathname
      } catch (_) { return null }
    }
    const atCodegEntry = (path) => path === '/' || path === '/login' || path.startsWith('/login/')
    const reachWorkspace = (path, allowRedirect) => {
      if (path === null) return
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
  }, [codegGuestAuth, serviceView && serviceView.endpoint, serviceView && serviceView.openRevision])

  React.useEffect(() => {
    const guest = serviceWebviewRef.current
    if (!serviceView || serviceView.serviceId !== 'codeg'
        || serviceView.targetId !== device || !guest
        || typeof guest.addEventListener !== 'function') return undefined
    const onInPageNavigation = (event) => {
      if (!event || event.isMainFrame !== true || typeof event.url !== 'string') return
      let actionUrl
      try {
        actionUrl = new URL(event.url)
        if (actionUrl.origin !== new URL(serviceView.endpoint).origin) return
      } catch (_) { return }
      const params = new URLSearchParams(actionUrl.hash.slice(1))
      const action = params.get('tether_action')
      if (action !== 'open_herdr' && action !== 'open_cli' && action !== 'pick_folder' && action !== 'agent_accounts' && action !== 'magpie_control') return
      const requestIds = params.getAll('request_id')
      const requestId = requestIds[0] || ''
      const actionKeys = Array.from(params.keys()).sort().join(',')
      // The action is a same-document hash only. Clear it with a fixed script;
      // never interpolate a path or Agent value into guest JavaScript.
      const clearActionHash = () => {
        if (typeof guest.executeJavaScript !== 'function') return
        void guest.executeJavaScript(
          "history.replaceState(history.state, '', location.pathname + location.search)"
        ).catch(() => {})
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
          for (const key of ['profile', 'name', 'login_id']) {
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
        const extraKeys = actionKeys.split(',').filter((key) => key !== ''
          && key !== 'tether_action' && key !== 'request_id'
          && key !== 'pick_kind' && key !== 'pick_multiple')
        const validFolderPick = requestIds.length === 1
          && extraKeys.length === 0
          && params.getAll('tether_action').length === 1
          && (pickKind === null || pickKind === 'folder' || pickKind === 'file')
          && (pickMultiple === null || pickMultiple === '1')
          && /^[0-9a-f-]{36}$/i.test(requestId)
        if (validFolderPick) {
          const request = {
            id: requestId, mode: 'webview', source: null, guest,
            deviceId: device, openRevision: (serviceView && serviceView.openRevision) || 0,
            kind: pickKind === 'file' ? 'file' : 'folder',
            multiple: pickMultiple === '1'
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
    guest.addEventListener('did-navigate-in-page', onInPageNavigation)
    return () => guest.removeEventListener('did-navigate-in-page', onInPageNavigation)
  }, [serviceView && serviceView.endpoint, serviceView && serviceView.openRevision, serviceView && serviceView.targetId,
    serviceView && serviceView.serviceId, device, herdrAvailable])

  React.useEffect(() => {
    const capPatch = {
      herdrAvailable: !!herdrAvailable,
      agentAccountsBridge: true,
      ...(magpieStatus ? { magpie: magpieStatus } : {}),
      ...(extensionsOverview ? { extensionsOverview } : {}),
    }
    const postPayload = {
      type: 'tether:host-capabilities',
      herdrAvailable: !!herdrAvailable,
      agentAccountsBridge: true,
      ...(magpieStatus ? { magpie: magpieStatus } : {}),
      ...(extensionsOverview ? { extensionsOverview } : {}),
    }
    const capabilitiesScript =
      'window.__tetherHostCapabilities=Object.assign({},window.__tetherHostCapabilities,'
      + JSON.stringify(capPatch)
      + ');window.postMessage(' + JSON.stringify(postPayload) + ',"*")'
    const guest = serviceWebviewRef.current
    if (serviceView && serviceView.serviceId === 'codeg' && serviceView.targetId === device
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
  }, [herdrAvailable, magpieStatus, extensionsOverview, device, panes, serviceView && serviceView.endpoint, serviceView && serviceView.openRevision,
    serviceView && serviceView.targetId, serviceView && serviceView.serviceId])

  const installAgent = async (agent) => {
    if (!device || installing) return
    setInstalling(agent.id)
    try {
      const result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_install', { id: agent.id })
      if (result && result.catalog) setCatalog(result.catalog)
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
    const cwd = defaultAgentCwd()
    const runtimeType = RUNTIME_AGENT_TYPE_BY_ID[String((agent && agent.id) || '')] || ''
    if (cwd && runtimeType) openRuntimeCli(cwd, runtimeType)
    else openTerminal(agent)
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

  const paneBody = (pane) => pane.kind === 'web'
    ? (pane.url ? h('iframe', {
      key: pane.key, title: pane.title, src: pane.url,
      ref: pane.key === 'codeg:home' ? runtimeFrame : undefined,
      onLoad: pane.key === 'codeg:home' ? () => {
        try {
          const frame = runtimeFrame.current
          if (frame && frame.contentWindow) {
            frame.contentWindow.postMessage({
              type: 'tether:host-capabilities',
              herdrAvailable: !!herdrAvailable,
              agentAccountsBridge: true,
              ...(magpieStatus ? { magpie: magpieStatus } : {}),
              ...(extensionsOverview ? { extensionsOverview } : {}),
            }, '*')
            let theme = 'system'
            let locale = 'zh_cn'
            let themeColor = 'neutral'
            let zoomLevel = 100
            let fontScale = 100
            let density = 'comfortable'
            let chatAnimations = true
            let chatContentWidth = 768
            let desktopNotifications = true
            let closeBehavior = 'minimize'
            let defaultShell = null
            let colorizeCommandOutput = true
            let autoCheckUpdates = true
            let showReasoning = true
            let delegationEnabled = true
            let delegationDepthLimit = 3
            let delegationCacheMb = 128
            try { theme = window.localStorage.getItem('tether.theme') || 'system' } catch (_) {}
            try { locale = window.localStorage.getItem('tether.locale') || 'zh_cn' } catch (_) {}
            try { themeColor = window.localStorage.getItem('tether.accent') || 'neutral' } catch (_) {}
            try { const z = Number(window.localStorage.getItem('tether.zoom')); if (Number.isFinite(z) && z >= 80) zoomLevel = z } catch (_) {}
            try { const fs = Number(window.localStorage.getItem('tether.fontScale')); if (Number.isFinite(fs) && fs >= 80) fontScale = fs } catch (_) {}
            try { density = window.localStorage.getItem('tether.density') || 'comfortable' } catch (_) {}
            try { chatAnimations = window.localStorage.getItem('tether.chatAnimations') !== '0' } catch (_) {}
            try { const w = Number(window.localStorage.getItem('tether.chatWidth')); if (Number.isFinite(w) && w >= 480) chatContentWidth = w } catch (_) {}
            try { desktopNotifications = window.localStorage.getItem('tether.notifications') !== '0' } catch (_) {}
            try {
              const cb = window.localStorage.getItem('tether.closeBehavior') || 'minimize'
              closeBehavior = cb === 'tray' ? 'minimize' : cb === 'quit' ? 'exit' : cb
            } catch (_) {}
            try {
              const ds = window.localStorage.getItem('tether.defaultShell') || 'system'
              defaultShell = (!ds || ds === 'system' || ds === 'auto') ? null : ds
            } catch (_) {}
            try { colorizeCommandOutput = window.localStorage.getItem('tether.colorizeCommandOutput') !== '0' } catch (_) {}
            try { autoCheckUpdates = window.localStorage.getItem('tether.autoCheckUpdates') !== '0' } catch (_) {}
            try { showReasoning = window.localStorage.getItem('tether.showReasoning') !== '0' } catch (_) {}
            try { delegationEnabled = window.localStorage.getItem('tether.delegationEnabled') !== '0' } catch (_) {}
            try { const dl = Number(window.localStorage.getItem('tether.delegationDepthLimit')); if (Number.isFinite(dl) && dl >= 1) delegationDepthLimit = dl } catch (_) {}
            try { const dc = Number(window.localStorage.getItem('tether.delegationCacheMb')); if (Number.isFinite(dc) && dc >= 16) delegationCacheMb = dc } catch (_) {}
            frame.contentWindow.postMessage({
              type: 'tether:sync-settings',
              theme, locale, themeColor, zoomLevel, fontScale, density,
              chatAnimations, chatContentWidth, desktopNotifications, closeBehavior,
              defaultShell, colorizeCommandOutput, autoCheckUpdates, showReasoning,
              delegation: { enabled: delegationEnabled, depth_limit: delegationDepthLimit, completed_cache_max_mb: delegationCacheMb }
            }, '*')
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
          ref: serviceWebviewRef, title: pane.title, src: pane.service.endpoint, partition: pane.service.partition,
          style: { flex: '1 1 auto', width: '100%', minHeight: 0, border: 0, background: '#fff' } }),
        serviceFrameState === 'loading' ? h('div', { role: 'status', style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
          background: 'rgba(255,255,255,.94)', color: C.sub, fontSize: 13, pointerEvents: 'none' } }, '正在连接目标 ' + pane.title + '…') : null,
        serviceFrameState === 'error' ? h('div', { role: 'alert', style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
          alignContent: 'center', gap: 10, padding: 24, background: C.bg, color: C.sub, fontSize: 13, textAlign: 'center' } },
          h('span', null, '目标 ' + pane.title + ' 页面连接失败。请检查设备连接后重试。'),
          h('button', { type: 'button', onClick: () => { void openNativeCodeg() }, style: button }, '重试')) : null)
    : h(createTerminalDock, {
      key: pane.key, React, Glyph, post, C, device: pane.targetId || device, cwd: pane.cwd || '',
      initialAgent: pane.agentId || '', initialShell: pane.shell || '', initialHerdrProject: pane.herdrProject || false,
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
  const agentHomeView = !panes.length && homeOpen ? h('div', { key: 'agent-home', style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.bg } },
    h('div', { style: { height: 42, flex: '0 0 42px', display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', borderBottom: '1px solid ' + C.line } },
      h('button', { type: 'button', onClick: () => setHomeOpen(false), style: homeButton }, '← 返回工作台'),
      h('strong', { style: { fontSize: 13 } }, 'Agent 主页'),
      h('button', { type: 'button', onClick: () => setCatalogOpen(true), style: { ...homeButton, marginLeft: 'auto' } }, 'Agent 设置')),
    h(AgentHome, { React, Glyph, C, post, device, catalog, harnesses, panes, loading: catalogBusy,
      error: catalogError, installing, onInstall: installAgent, onOpen: openAgent,
      onOpenCatalog: () => setCatalogOpen(true), onOpenPane: (key) => { setActivePane(key); setWorkspaceOpen(true) },
      onClosePane: closePane, onLoginTerminal: openLogin })) : null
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
    if (!isActive || !nativeWorkbench || !device || catalogOpen || panes.length || homeOpen || session) return
    if (serviceCatalogBusy || serviceOpening || workbenchLoginRequired || workbenchLoginBusy) return
    if (!codegService || legacyCodegBlocked || !['ready', 'stopped'].includes(codegService.state)) return
    const attemptKey = device + ':' + homeRetry
    if (autoOpenAttemptedRef.current === attemptKey) return
    autoOpenAttemptedRef.current = attemptKey
    void openNativeCodeg()
  }, [isActive, nativeWorkbench, device, catalogOpen, panes.length, homeOpen, session,
    serviceCatalogBusy, serviceOpening, workbenchLoginRequired, workbenchLoginBusy,
    codegService && codegService.state, legacyCodegBlocked, homeRetry])

  return h('div', {
    style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: C.bg }
  },
    sessionView,
    agentHomeView,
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
      onDone: closeFolderPick
    }) : null)
}
