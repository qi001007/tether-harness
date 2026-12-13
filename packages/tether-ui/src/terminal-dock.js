import { createUiOverlays } from './ui-overlays.js'

function terminalBase64(text) {
  const bytes = new TextEncoder().encode(String(text || ''))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function terminalBytes(data) {
  const binary = atob(String(data || ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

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

const TERM_FONT = '"Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace'

const LIGHT_THEME = {
  background: '#ffffff', foreground: '#333333', cursor: '#333333',
  selectionBackground: 'rgba(0, 120, 212, 0.18)',
  black: '#000000', red: '#cd3131', green: '#107c10', yellow: '#949800',
  blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
  brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14',
  brightYellow: '#b5ba00', brightBlue: '#0451a5', brightMagenta: '#bc05bc',
  brightCyan: '#0598bc', brightWhite: '#a5a5a5'
}

const DARK_THEME = {
  background: '#1e1e1e', foreground: '#cccccc', cursor: '#cccccc',
  selectionBackground: 'rgba(255, 255, 255, 0.22)',
  black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510',
  blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
  brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b',
  brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6',
  brightCyan: '#29b8db', brightWhite: '#e5e5e5'
}

function isDarkTheme() {
  return !!(typeof document !== 'undefined' && document.body && document.body.hasAttribute('data-ds-dark-theme'))
}

export function requireManagedHerdr(catalog) {
  if (catalog?.herdr_codeg_panes === 1) return
  const error = new Error('目标 Node 尚未提供 CodeG 管理的 Herdr，请更新 Node 后重试。')
  error.code = 'upgrade_required'
  throw error
}

export function createTerminalDock({ React, Glyph, post, C, device, cwd, height = 240, initialShell = '', initialAgent = '', initialHerdrProject = false, initialHerdrAgentType = '', initialRuntimeAgentType = '', initialSessionId = '', initialCommand = '', initialArgv = null, label = '', themeMode = 'auto', fill = false, antigravityBrowserLogin, active = true, onHeight, onClose }) {
  const h = React.createElement
  const { TetherMenu } = React.useMemo(() => createUiOverlays(React, {
    createPortal: typeof globalThis !== 'undefined' && typeof globalThis.__tetherCreatePortal === 'function'
      ? globalThis.__tetherCreatePortal
      : (typeof globalThis !== 'undefined' && globalThis.ReactDOM && typeof globalThis.ReactDOM.createPortal === 'function'
        ? globalThis.ReactDOM.createPortal
        : null)
  }), [React])
  const runtime = typeof window !== 'undefined' ? window.TetherTerminalRuntime : null
  const [shells, setShells] = React.useState([])
  const [shell, setShell] = React.useState('')
  const [shellMenu, setShellMenu] = React.useState(null)
  const [status, setStatus] = React.useState('starting')
  const [ptyMode, setPtyMode] = React.useState(true)
  const [terminalUser, setTerminalUser] = React.useState('')
  const [privileged, setPrivileged] = React.useState(null)
  const [error, setError] = React.useState('')
  const [splittingHerdr, setSplittingHerdr] = React.useState(false)
  const [legacyOutput, setLegacyOutput] = React.useState('')
  const [legacyInput, setLegacyInput] = React.useState('')
  const [antigravityLink, setAntigravityLink] = React.useState('')
  const [dark, setDark] = React.useState(isDarkTheme)
  const useDark = themeMode === 'dark' || dark
  const hostRef = React.useRef(null)
  const termRef = React.useRef(null)
  const sessionRef = React.useRef('')
  const shellRef = React.useRef('')
  const runtimeAgentTypeRef = React.useRef(initialRuntimeAgentType)
  const ptyRef = React.useRef(true)
  const deviceRef = React.useRef(device)
  const postRef = React.useRef(post)
  const authPaneActive = React.useRef(false)
  authPaneActive.current = !!antigravityBrowserLogin && active
  const actionsRef = React.useRef({ restart: () => {}, changeShell: () => {}, splitHerdr: () => {}, stop: () => {} })
  deviceRef.current = device
  shellRef.current = shell
  postRef.current = post

  React.useEffect(() => {
    if (typeof MutationObserver === 'undefined' || !document.body) return undefined
    const read = () => setDark(isDarkTheme())
    read()
    const observer = new MutationObserver(read)
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class', 'style'] })
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    if (termRef.current) termRef.current.options.theme = useDark ? DARK_THEME : LIGHT_THEME
  }, [dark])

  React.useEffect(() => {
    if (!active) setAntigravityLink('')
  }, [active])

  React.useEffect(() => {
    if (!runtime || !hostRef.current) {
      setStatus('error')
      setError('当前宿主不支持交互终端')
      return undefined
    }
    let disposed = false
    let since = 0
    let inFlight = false
    let failures = 0
    let pending = []
    let sending = false
    let writeTimer = null
    let resizeTimer = null
    let timer = null
    const decoder = new TextDecoder()
    const readAuthLink = antigravityBrowserLogin ? antigravityLoginLinkReader() : null

    const term = new runtime.Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: TERM_FONT,
      fontSize: 12,
      lineHeight: 1.35,
      scrollback: 5000,
      allowTransparency: false,
      theme: useDark ? DARK_THEME : LIGHT_THEME
    })
    const fit = runtime.FitAddon ? new runtime.FitAddon() : null
    if (fit) term.loadAddon(fit)
    term.open(hostRef.current)
    termRef.current = term
    if (fit) {
      try { fit.fit() } catch (_) { /* the dock may still be laying out */ }
    }

    const url = (suffix) => '/api/devices/' + encodeURIComponent(device) + '/fs/' + suffix
    const fitNow = () => {
      if (!fit || !hostRef.current || disposed) return
      if (!hostRef.current.clientWidth || !hostRef.current.clientHeight) return
      try { fit.fit() } catch (_) { /* keep the last good size */ }
    }
    const stopSession = async () => {
      const current = sessionRef.current
      sessionRef.current = ''
      pending = []
      if (writeTimer) { clearTimeout(writeTimer); writeTimer = null }
      if (!current) return
      try {
        await postRef.current(url('terminal_stop'), { session_id: current })
      } catch (_) { /* node may already have closed it */ }
    }
    const startSession = async (shellId, agentId, knownShells) => {
      fitNow()
      setStatus('starting')
      setError('')
      try {
        const payload = { cwd, cols: term.cols || 120, rows: term.rows || 30 }
        if (initialHerdrAgentType) {
          payload.herdr_codeg = 1
          payload.herdr_agent_type = initialHerdrAgentType
        } else if (runtimeAgentTypeRef.current) payload.runtime_agent_type = runtimeAgentTypeRef.current
        else if (agentId) payload.agent = agentId
        else if (Array.isArray(initialArgv) && initialArgv.length) payload.command = initialArgv
        else payload.shell = shellId || undefined
        if (!initialHerdrAgentType && initialHerdrProject && shellId === 'herdr') {
          const options = knownShells || (await postRef.current(url('terminal_shells'), {}))?.shells
          if (disposed) return
          const herdr = (Array.isArray(options) ? options : []).find((item) => item?.id === 'herdr' && item.available)
          if (!herdr) throw new Error('此节点没有 Herdr')
          if (herdr.project_sessions !== true) throw new Error('此节点尚不支持独立的 Herdr 工作区，请更新 Node 后重试。')
          payload.herdr_project = true
        }
        const result = await postRef.current(url('terminal_start'), payload)
        if (disposed) {
          if (result && result.session_id) void postRef.current(url('terminal_stop'), { session_id: result.session_id }).catch(() => {})
          return
        }
        if (!result || typeof result.session_id !== 'string') throw new Error('终端没有返回会话标识')
        sessionRef.current = result.session_id
        since = 0
        failures = 0
        setTerminalUser(typeof result.user === 'string' ? result.user : '')
        setPrivileged(typeof result.privileged === 'boolean' ? result.privileged : null)
        const interactive = result.pty === true
        ptyRef.current = interactive
        setPtyMode(interactive)
        setLegacyOutput('')
        setStatus('ready')
        try { term.reset() } catch (_) { /* first open */ }
        term.focus()
        if (fit) {
          try { fit.fit() } catch (_) {}
          void postRef.current(url('terminal_resize'), {
            session_id: result.session_id, cols: term.cols, rows: term.rows
          }).catch(() => {})
        }
      } catch (cause) {
        if (disposed) return
        setStatus('error')
        setError(cause?.code === 'upgrade_required'
          ? '请更新目标 Node 和 CodeG 运行时，启用 CodeG 管理的 Herdr。'
          : String((cause && (cause.message || cause.code)) || '终端启动失败'))
      }
    }
    const pump = async () => {
      if (sending || disposed) return
      sending = true
      while (pending.length && !disposed) {
        const current = sessionRef.current
        if (!current) { pending = []; break }
        const data = pending.join('')
        pending = []
        try {
          await postRef.current(url('terminal_write'), { session_id: current, data: terminalBase64(data) })
        } catch (cause) {
          if (!disposed) {
            setStatus('error')
            setError(String((cause && (cause.message || cause.code)) || '命令发送失败'))
          }
          pending = []
          break
        }
      }
      sending = false
    }
    const queueInput = (data) => {
      if (!ptyRef.current || !sessionRef.current || !data) return
      pending.push(data)
      if (!writeTimer) writeTimer = setTimeout(() => { writeTimer = null; void pump() }, 15)
    }
    const tick = async () => {
      if (disposed || document.hidden || inFlight) return
      const current = sessionRef.current
      if (!current) return
      inFlight = true
      try {
        const result = await postRef.current(url('terminal_poll'), { session_id: current, since })
        if (disposed || !result || sessionRef.current !== current) return
        failures = 0
        since = Number(result.next) || since
        const chunk = terminalBytes(result.data)
        if (readAuthLink) {
          const link = authPaneActive.current && !result.closed
            ? readAuthLink(chunk, result.reset)
            : readAuthLink(undefined, true)
          if (link || result.reset || result.closed) setAntigravityLink(link)
        }
        if (chunk.length) {
          if (ptyRef.current) term.write(chunk)
          else setLegacyOutput((text) => (result.reset ? '' : text) + decoder.decode(chunk, { stream: true }))
        }
        if (result.closed) {
          if (sessionRef.current === current) {
            sessionRef.current = ''
            setStatus('ended')
            if (ptyRef.current) term.write('\r\n\x1b[90m[进程已退出]\x1b[0m\r\n')
          }
        }
      } catch (cause) {
        failures += 1
        if (failures >= 3 && !disposed) {
          sessionRef.current = ''
          if (readAuthLink) setAntigravityLink('')
          setStatus('error')
          setError(String((cause && (cause.message || cause.code)) || '终端输出读取失败'))
        }
      } finally {
        inFlight = false
      }
    }
    let herdrResizeInFlight = false
    let nextHerdrSize
    let lastHerdrSize
    const flushHerdrResize = async () => {
      if (herdrResizeInFlight || disposed) return
      herdrResizeInFlight = true
      try {
        while (!disposed && nextHerdrSize) {
          const size = nextHerdrSize
          nextHerdrSize = undefined
          if (size.session_id !== sessionRef.current) continue
          if (lastHerdrSize?.session_id === size.session_id &&
              lastHerdrSize.cols === size.cols && lastHerdrSize.rows === size.rows) continue
          try {
            await postRef.current(url('terminal_resize'), size)
            lastHerdrSize = size
          } catch (_) { /* A detached workspace has no size to update. */ }
        }
      } finally {
        herdrResizeInFlight = false
      }
    }
    const applyResize = () => {
      const isHerdr = initialHerdrAgentType || (initialHerdrProject && shellRef.current === 'herdr')
      if (isHerdr) {
        if (resizeTimer) clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => {
          const current = sessionRef.current
          if (!current || disposed) return
          fitNow()
          nextHerdrSize = { session_id: current, cols: term.cols, rows: term.rows }
          void flushHerdrResize()
        }, 60)
        return
      }
      fitNow()
      if (resizeTimer) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        const current = sessionRef.current
        if (!current || disposed) return
        void postRef.current(url('terminal_resize'), {
          session_id: current, cols: term.cols, rows: term.rows
        }).catch(() => {})
      }, 120)
    }
    const dataSub = term.onData(queueInput)
    const clickFocus = () => term.focus()
    const host = hostRef.current
    host.addEventListener('pointerdown', clickFocus)
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey) return true
      if (event.code === 'KeyC') {
        const selection = term.getSelection()
        if (selection && navigator.clipboard) void navigator.clipboard.writeText(selection).catch(() => {})
        return false
      }
      if (event.code === 'KeyV' && navigator.clipboard) {
        void navigator.clipboard.readText().then((text) => { if (text) term.paste(text) }).catch(() => {})
        return false
      }
      return true
    })
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(applyResize) : null
    if (observer) observer.observe(host)

    let splitting = false
    actionsRef.current = {
      restart: () => {
        const current = shellRef.current
        void stopSession().then(() => startSession(current, initialAgent || undefined))
      },
      changeShell: (next) => {
        runtimeAgentTypeRef.current = ''
        setShell(next)
        shellRef.current = next
        void stopSession().then(() => startSession(next))
      },
      splitHerdr: async () => {
        const current = sessionRef.current
        if (!current || splitting) return
        splitting = true
        setSplittingHerdr(true)
        setError('')
        try {
          await postRef.current(url('terminal_start'), {
            herdr_codeg: 1, herdr_agent_type: initialHerdrAgentType,
            herdr_session_id: current, cwd
          })
          if (!disposed) term.focus()
        } catch (cause) {
          if (!disposed) setError(String(cause?.message || '新建 Herdr 窗格失败'))
        } finally {
          splitting = false
          if (!disposed) setSplittingHerdr(false)
        }
      },
      stop: () => { void stopSession() }
    }

    const boot = async () => {
      try {
        if (initialSessionId) {
          sessionRef.current = initialSessionId
          setStatus('ready')
          applyResize()
          return
        }
        const catalog = await postRef.current(url('terminal_shells'), {})
        if (disposed) return
        const list = (catalog && Array.isArray(catalog.shells) ? catalog.shells : [])
          .filter((item) => item && item.available && (initialHerdrProject || item.id !== 'herdr'))
        if (initialRuntimeAgentType && (!catalog || catalog.runtime_agent_start !== true)) {
          throw new Error('目标 Node 尚不支持使用 Agents Runtime 配置启动 CLI，请更新 Node 后重试。')
        }
        if (initialRuntimeAgentType && (initialAgent || initialHerdrAgentType || initialCommand || initialArgv)) {
          throw new Error('所选 Agent CLI 启动参数冲突')
        }
        if (initialHerdrAgentType) {
          requireManagedHerdr(catalog)
          setShell('herdr')
          shellRef.current = 'herdr'
          await startSession('herdr')
          return
        }
        setShells(list)
        if (initialRuntimeAgentType) {
          const preferred = (catalog && catalog.default && list.some((item) => item.id === catalog.default)
            ? catalog.default : ((list[0] || {}).id || ''))
          setShell(preferred)
          shellRef.current = preferred
          await startSession(preferred, undefined, list)
        } else if (initialAgent) {
          setShell(initialAgent)
          shellRef.current = initialAgent
          await startSession(initialAgent, initialAgent)
        } else if (Array.isArray(initialArgv) && initialArgv.length) {
          setShell('')
          shellRef.current = ''
          await startSession('', '')
        } else {
          const preferred = initialHerdrAgentType || initialHerdrProject ? 'herdr' : (initialShell && list.some((item) => item.id === initialShell)
            ? initialShell : ((list.find((item) => item.default) || list[0] || {}).id || ''))
          setShell(preferred)
          shellRef.current = preferred
          await startSession(preferred, undefined, list)
        }
        if (initialCommand && !(Array.isArray(initialArgv) && initialArgv.length)) {
          setTimeout(() => {
            const current = sessionRef.current
            if (disposed || !current) return
            void postRef.current(url('terminal_write'), {
              session_id: current, data: terminalBase64(initialCommand + String.fromCharCode(13))
            }).catch(() => {})
          }, 1200)
        }
      } catch (cause) {
        if (!disposed) {
          setStatus('error')
          setError(String((cause && (cause.message || cause.code)) || '无法读取终端类型'))
        }
      }
    }
    void boot()
    timer = setInterval(tick, 60)
    void tick()

    return () => {
      disposed = true
      if (timer) clearInterval(timer)
      if (writeTimer) clearTimeout(writeTimer)
      if (resizeTimer) clearTimeout(resizeTimer)
      if (observer) observer.disconnect()
      dataSub.dispose()
      host.removeEventListener('pointerdown', clickFocus)
      const current = sessionRef.current
      sessionRef.current = ''
      if (current && !initialSessionId) void postRef.current(url('terminal_stop'), { session_id: current }).catch(() => {})
      termRef.current = null
      try { term.dispose() } catch (_) {}
    }
  }, [device, cwd, initialSessionId])

  const openAntigravityLink = async () => {
    if (!authPaneActive.current || !sessionRef.current || !antigravityLink) return
    try {
      if (typeof window.tetherApp?.openExternal === 'function') await window.tetherApp.openExternal(antigravityLink)
      else window.open(antigravityLink, '_blank', 'noopener,noreferrer')
    } catch (_) {
      setError('无法打开网页，请从终端复制登录链接。')
    }
  }

  const sendLegacy = async (event) => {
    event.preventDefault()
    const current = sessionRef.current
    const command = legacyInput
    if (!current || !command.trim()) return
    setLegacyInput('')
    const name = (shells.find((item) => item.id === shell) || {}).name || shell || 'shell'
    setLegacyOutput((text) => text + name + '> ' + command + '\n')
    try {
      await post('/api/devices/' + encodeURIComponent(deviceRef.current) + '/fs/terminal_write', {
        session_id: current, data: terminalBase64(command + '\n')
      })
    } catch (cause) {
      setStatus('error')
      setError(String((cause && (cause.message || cause.code)) || '命令发送失败'))
    }
  }

  const beginResize = (event) => {
    if (!onHeight || event.button !== 0) return
    event.preventDefault()
    const handle = event.currentTarget
    handle.setAttribute('data-active', 'true')
    const startY = event.clientY
    const startHeight = height
    const move = (ev) => onHeight(Math.max(160, Math.min(window.innerHeight * 0.7, startHeight + (startY - ev.clientY))))
    const done = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', done)
      window.removeEventListener('pointercancel', done)
      handle.removeAttribute('data-active')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', done)
    window.addEventListener('pointercancel', done)
  }

  const shellLabel = label || (shells.find((item) => item.id === shell) || {}).name || shell || '终端'
  const openShellMenu = (event) => {
    if (!shells.length) return
    const rect = event.currentTarget.getBoundingClientRect()
    const width = Math.max(176, Math.ceil(rect.width))
    const height = shells.length * 30 + 8
    const openUp = window.innerHeight - rect.bottom < height + 8
    setShellMenu({
      x: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      y: Math.max(8, openUp ? rect.top - height - 4 : rect.bottom + 4),
      width
    })
  }

  const palette = useDark
    ? { term: '#1e1e1e', chrome: '#252526', ink: '#d4d4d4', mute: '#9da0a6', line: 'rgba(255,255,255,.07)', hover: 'rgba(255,255,255,.08)' }
    : { term: '#ffffff', chrome: '#f4f4f5', ink: '#2f3033', mute: '#77787c', line: 'rgba(0,0,0,.07)', hover: 'rgba(0,0,0,.06)' }
  const headerBg = useDark && !dark ? palette.chrome : (C.panel || palette.chrome)
  const dot = status === 'ready' ? (C.green || '#16a34a')
    : status === 'starting' ? (C.amber || '#b54708')
      : (status === 'ended' ? (C.mute || '#667085') : (C.red || '#b42318'))
  const statusLabel = status === 'ready' ? '已连接' : status === 'starting' ? '正在启动' : status === 'ended' ? '已退出' : '连接失败'
  const iconButton = {
    width: 22, height: 22, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6,
    background: 'transparent', color: palette.mute, cursor: 'pointer', padding: 0, flex: '0 0 auto'
  }

  return h('div', {
    className: fill ? undefined : 'tether-dock-enter', 'data-terminal-dock': '',
    style: {
      flex: fill ? '1 1 auto' : '0 0 auto', height: fill ? '100%' : height, minHeight: 0, display: 'flex', flexDirection: 'column',
      position: 'relative', overflow: 'hidden', borderTopLeftRadius: 10, borderTopRightRadius: 10,
      background: palette.term
    }
  },
    h('style', null, `
      .tether-dock-grip > span { opacity: .36; }
      .tether-dock-grip:hover > span, .tether-dock-grip[data-active="true"] > span { opacity: .9; }
    `),
    onHeight ? h('div', {
      className: 'tether-dock-grip', role: 'separator', 'aria-orientation': 'horizontal',
      onPointerDown: beginResize, title: '拖动调整高度', 'aria-label': '调整终端高度',
      style: { height: 8, flex: '0 0 auto', cursor: 'row-resize', display: 'grid', placeItems: 'center', touchAction: 'none', background: headerBg, color: palette.mute }
    }, h('span', { 'aria-hidden': true, style: { width: 32, height: 2, borderRadius: 999, background: 'currentColor', pointerEvents: 'none' } })) : null,
    h('div', {
      style: { display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 6px 0 8px', flex: '0 0 auto', background: headerBg, color: palette.ink }
    },
      h('span', { style: { display: 'grid', placeItems: 'center', color: palette.mute, flex: '0 0 auto' } },
        h(Glyph, { name: 'terminal', size: 13 })),
      initialAgent || initialHerdrAgentType || initialSessionId ? h('span', {
        style: { height: 20, maxWidth: 160, display: 'flex', alignItems: 'center', color: palette.ink, fontSize: 11.5, flex: '0 0 auto' }
      }, label || initialAgent || 'Herdr') : h('button', {
        type: 'button', 'aria-label': '终端类型', 'aria-haspopup': 'menu', 'aria-expanded': !!shellMenu,
        title: '目标机可用的终端类型', disabled: !shells.length,
        onClick: openShellMenu, className: 'tether-hover',
        style: {
          height: 20, maxWidth: 160, border: 0, borderRadius: 6, padding: '0 3px',
          background: 'transparent', color: palette.ink, fontSize: 11.5,
          cursor: shells.length ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: 2, flex: '0 0 auto'
        }
      },
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, shellLabel),
        h(Glyph, { name: 'chevronDown', size: 10 })),
      terminalUser || privileged !== null ? h('span', {
        title: '终端运行身份',
        style: {
          fontSize: 10, flex: '0 0 auto', padding: '1px 6px', borderRadius: 999,
          color: privileged ? (C.green || '#16a34a') : (C.amber || '#b54708'),
          background: privileged ? 'color-mix(in srgb, ' + (C.green || '#16a34a') + ' 12%, transparent)' : 'color-mix(in srgb, ' + (C.amber || '#b54708') + ' 12%, transparent)'
        }
      }, (terminalUser || 'user') + (privileged ? ' · 管理员' : ' · 普通用户')) : null,
      ptyMode === false ? h('span', { style: { fontSize: 10, color: C.amber || '#b54708', flex: '0 0 auto' } }, '兼容模式') : null,
      h('span', {
        title: cwd,
        style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11, color: palette.mute }
      }, cwd || ''),
      active && status === 'ready' && antigravityLink ? h('button', {
        type: 'button', className: 'tether-hover',
        onClick: () => void openAntigravityLink(),
        style: { ...iconButton, width: 'auto', padding: '0 8px', color: palette.ink, fontSize: 11.5 }
      }, antigravityBrowserLogin === 'local_cli' ? '重新打开验证网页' : '打开验证网页') : null,
      h('span', { title: statusLabel, 'aria-label': statusLabel, style: { width: 6, height: 6, borderRadius: 99, background: dot, flex: '0 0 auto' } }),
      initialHerdrAgentType ? h('button', {
        type: 'button', title: '新建 CodeG Agent 窗格（Herdr 原生 Agent 设置未接入）',
        'aria-label': '新建 CodeG Agent 窗格',
        disabled: status !== 'ready' || splittingHerdr,
        onClick: () => actionsRef.current.splitHerdr(),
        className: 'tether-hover', style: iconButton
      }, h(Glyph, { name: 'plus', size: 13 })) : null,
      !initialSessionId ? h('button', {
        type: 'button', title: '在此目录重启终端', 'aria-label': '在此目录重启终端',
        onClick: () => actionsRef.current.restart(),
        className: 'tether-hover',
        style: iconButton
      }, h(Glyph, { name: 'refresh', size: 13 })) : null,
      h('button', {
        type: 'button', title: initialSessionId ? '关闭视图' : '关闭终端',
        'aria-label': initialSessionId ? '关闭视图' : '关闭终端',
        onClick: () => { if (!initialSessionId) actionsRef.current.stop(); if (onClose) onClose() },
        className: 'tether-hover',
        style: { ...iconButton, color: palette.ink, fontSize: 16, lineHeight: 1 }
      }, '×')
    ),
    shellMenu ? h('div', {
      onPointerDown: () => setShellMenu(null),
      style: { position: 'fixed', inset: 0, zIndex: 2147482999 }
    }) : null,
    h(TetherMenu, {
      menu: shellMenu,
      onClose: () => setShellMenu(null),
      label: '终端类型'
    }, (activeMenu) => h('div', { style: { width: activeMenu.width, userSelect: 'none' } },
      shells.map((item) => h('button', {
        key: item.id, type: 'button', role: 'menuitemradio', 'aria-checked': item.id === shell,
        className: 'tether-hover',
        onClick: () => { setShellMenu(null); if (item.id !== shell) actionsRef.current.changeShell(item.id) },
        style: {
          display: 'flex', alignItems: 'center', gap: 6, width: '100%', height: 30,
          padding: '0 8px', border: 0, borderRadius: 6, fontSize: 12.5, textAlign: 'left', cursor: 'pointer',
          background: item.id === shell ? (useDark ? 'rgba(255,255,255,.06)' : 'rgba(21,112,239,.08)') : 'transparent',
          color: item.id === shell ? (C.blue || '#1570ef') : palette.ink
        }
      },
        h('span', { style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.name),
        item.id === shell ? h('span', { style: { fontSize: 11, color: C.blue || '#1570ef' } }, '✓') : null
      )))),
    error ? h('div', {
      style: { flex: '0 0 auto', padding: '3px 10px', fontSize: 11, color: C.red || '#b42318', background: useDark ? 'rgba(244,63,94,.10)' : 'rgba(180,35,24,.06)' }
    }, error) : null,
    h('div', { className: 'tether-term-body', style: { flex: '1 1 auto', minHeight: 0, padding: '4px 6px 4px', background: palette.term } },
      h('div', { ref: hostRef, className: 'tether-term', style: { width: '100%', height: '100%' } })
    ),
    ptyMode === false ? h('div', { style: { flex: '0 0 auto', background: palette.term, color: useDark ? '#cccccc' : '#333333' } },
      h('pre', {
        style: {
          margin: 0, padding: '0 10px 4px', maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          fontFamily: TERM_FONT, fontSize: 12, lineHeight: 1.5
        }
      }, legacyOutput || '兼容模式：节点尚未提供交互式伪终端。'),
      h('form', { onSubmit: sendLegacy, style: { display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px 6px' } },
        h('span', { style: { color: palette.mute, fontFamily: TERM_FONT, fontSize: 12 } }, '>'),
        h('input', {
          value: legacyInput, spellCheck: false, 'aria-label': '终端命令', placeholder: '输入命令，Enter 执行',
          onChange: (event) => setLegacyInput(event.target.value),
          style: {
            flex: '1 1 auto', minWidth: 0, height: 26, border: 0, outline: 'none', padding: '0 4px',
            background: 'transparent', color: 'inherit', fontFamily: TERM_FONT, fontSize: 12
          }
        })
      )
    ) : null
  )
}
