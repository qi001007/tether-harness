import { AGENT_ICONS } from './agent-icons.js'
import { readAccount, writeAccount } from './agent-account-cache.js'
import { createUiOverlays, TETHER_DIALOG_Z_INDEX } from './ui-overlays.js'

const PLAN_LABELS = { plus: 'Plus', pro: 'Pro', free: 'Free', team: 'Team', business: 'Business' }
const CODEX_AUTH_TIMEOUT_MS = 300_000

function retryableAccountRead(error) {
  if ([401, 403].includes(error?.status)) return false
  return [408, 429, 502, 503, 504].includes(error?.status)
    || ['device_offline', 'node_timeout', 'hub_unavailable'].includes(error?.code)
    || (error?.status === 409 && /device offline/i.test(error.message || ''))
    || error?.name === 'TimeoutError'
    || /failed to fetch|fetch failed|network error|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ERR_CONNECTION|ERR_TIMED_OUT/i.test(error?.message || '')
}

function planLabel(plan) {
  const key = String(plan || '').toLowerCase()
  return PLAN_LABELS[key] || (key ? key.charAt(0).toUpperCase() + key.slice(1) : '')
}

function resetText(resetsAt) {
  if (!resetsAt) return ''
  const seconds = Math.max(0, Number(resetsAt) - Math.floor(Date.now() / 1000))
  if (seconds < 60) return '即将重置'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + 'm 后重置'
  if (minutes >= 1440) {
    const days = Math.floor(minutes / 1440)
    const hours = Math.floor((minutes % 1440) / 60)
    return days + 'd' + (hours ? hours + 'h' : '') + ' 后重置'
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours + 'h' + (rest ? rest + 'm' : '') + ' 后重置'
}

function windowLabel(mins) {
  const value = Number(mins) || 0
  if (value === 300) return '5 小时'
  if (value === 10080) return '7 天'
  if (value >= 1440) return Math.round(value / 1440) + ' 天'
  return Math.round(value / 60) + ' 小时'
}

function quotaColor(percent) {
  if (percent >= 80) return 'var(--dsw-alias-state-error-primary, #dc2626)'
  if (percent >= 50) return 'var(--dsw-alias-state-warning-primary, #d97706)'
  return 'var(--dsw-alias-state-success-primary, #16a34a)'
}

export function AgentAccountsPanel(props) {
  const { React, agent, device } = props
  if (agent?.id === 'qoder') return React.createElement(QoderAccountCard, { ...props, key: device })
  if (agent?.id === 'codex') return React.createElement(AgentProfilesPanel, props)
  return React.createElement(TargetAccountCard, { ...props, key: device + ':' + agent?.id })
}

function TargetAccountCard({ React, Glyph, post, C, device, agent }) {
  const h = React.createElement
  const [state, setState] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const active = React.useRef(false)
  const postRef = React.useRef(post)
  postRef.current = post
  const refresh = React.useCallback(async () => {
    setLoading(true)
    try {
      const result = await postRef.current('/api/devices/' + encodeURIComponent(device) + '/fs/agents_account_status', { id: agent.id })
      if (active.current) setState(result?.device_id === device && result?.agent_id === agent.id ? result : null)
    } catch (_) {
      if (active.current) setState(null)
    } finally {
      if (active.current) setLoading(false)
    }
  }, [device, agent.id])
  React.useEffect(() => {
    active.current = true
    void refresh()
    return () => { active.current = false }
  }, [refresh])
  const dshKey = state?.login_mode === 'dsh' && state.api_key_configured === true
  const label = { logged_in: '已登录', logged_out: '未登录', configured: dshKey ? 'API Key 已配置' : '已配置，登录未验证',
    unknown: '登录未验证', not_installed: '目标未安装' }
  const login = { dsh: '在目标 DSH 登录', provider_settings: '在目标 CodeG 账号设置连接',
    vendor: '使用目标 Agent 的官方登录' }
  return h('div', { style: { display: 'grid', gap: 8 } },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
      h('span', { role: 'status', style: { color: C.sub, fontSize: 12 } }, loading ? '检测中…' : label[state?.state] || '登录未验证'),
      h('button', { type: 'button', 'aria-label': '刷新账号状态', disabled: loading, onClick: () => void refresh(),
        className: 'tether-hover',
        style: { width: 24, height: 24, padding: 0, border: 0, borderRadius: 6,
          color: C.sub, background: 'transparent', cursor: loading ? 'default' : 'pointer' }
      }, h(Glyph, { name: 'refresh', size: 14 }))),
    !loading && !dshKey && state?.installed && state.state !== 'logged_in' && login[state.login_mode]
      ? h('span', { style: { color: C.mute, fontSize: 11 } }, login[state.login_mode]) : null)
}

function QoderAccountCard({ React, Glyph, post, C, device }) {
  const h = React.createElement
  const canLogin = typeof window !== 'undefined' && typeof window.tetherApp?.startQoderAccountLogin === 'function'
  const [status, setStatus] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [failed, setFailed] = React.useState(false)
  const [pending, setPending] = React.useState('')
  const [starting, setStarting] = React.useState(false)
  const attempt = React.useRef(null)
  const alive = React.useRef(false)
  const postRef = React.useRef(post)
  postRef.current = post
  const fsBase = '/api/devices/' + encodeURIComponent(device) + '/fs/'
  const call = React.useCallback((body) => postRef.current(
    fsBase + 'agents_qoder_auth', body
  ), [fsBase])
  const cancel = React.useCallback(() => {
    const requestId = attempt.current
    attempt.current = null
    if (requestId) void window.tetherApp?.cancelQoderAccountLogin?.(device, requestId)?.catch(() => {})
  }, [device])
  const refresh = React.useCallback(async () => {
    setLoading(true)
    try {
      const result = await call({ action: 'probe' })
      if (alive.current) setStatus(result?.device_id === device ? result : null)
    } catch (error) {
      const runtime = error?.code === 'qoder_auth' && canLogin && alive.current
        ? await postRef.current(fsBase + 'agents_runtime_status', {}).catch(() => null) : null
      if (alive.current) {
        const stopped = runtime?.device_id === device && runtime.installed === true && runtime.running === false
          && runtime.installing !== true && runtime.policy_blocked !== true
        setStatus(stopped ? { runtimeStopped: true } : error?.code === 'bad_op' ? { unsupported: true } : null)
      }
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [call, canLogin, device, fsBase])
  React.useEffect(() => {
    alive.current = true
    void refresh()
    return () => { alive.current = false; cancel() }
  }, [cancel, refresh])
  React.useEffect(() => {
    if (!pending || starting) return undefined
    let reading = false
    const timer = setInterval(async () => {
      if (reading || attempt.current !== pending) return
      reading = true
      try {
        const result = await call({ action: 'status', login_id: pending })
        if (!alive.current || attempt.current !== pending || result?.device_id !== device || result.status === 'pending') return
        cancel()
        setPending('')
        setFailed(result.status !== 'success' && result.status !== 'cancelled')
        void refresh()
      } catch (_) {
        // The target can reconnect while authorization is still in progress.
      } finally { reading = false }
    }, 1500)
    return () => clearInterval(timer)
  }, [pending, starting, call, cancel, device, refresh])
  const start = async () => {
    if (!canLogin || attempt.current) return
    const requestId = crypto.randomUUID()
    attempt.current = requestId
    setPending(requestId)
    setStarting(true)
    setFailed(false)
    try {
      const result = await window.tetherApp.startQoderAccountLogin(device, requestId)
      if (!alive.current || attempt.current !== requestId) return
      if (result?.device_id !== device || result.loginId !== requestId) throw new Error('Qoder receipt mismatch')
      if (result.status === 'pending') return
      cancel()
      setPending('')
      setFailed(result.status !== 'success' && result.status !== 'cancelled')
      void refresh()
    } catch (_) {
      if (!alive.current || attempt.current !== requestId) return
      cancel()
      setPending('')
      setFailed(true)
    } finally {
      if (alive.current && (!attempt.current || attempt.current === requestId)) setStarting(false)
    }
  }
  const startRuntime = async () => {
    if (!canLogin || !status?.runtimeStopped || starting || loading) return
    setStarting(true)
    try {
      const runtime = await postRef.current(fsBase + 'agents_runtime_start', {})
      if (runtime?.device_id !== device || runtime.running !== true) throw new Error('工作台未就绪')
      if (alive.current) await refresh()
    } catch (_) {
      if (alive.current) setStatus({ runtimeStopped: true, runtimeStartFailed: true })
    } finally {
      if (alive.current) setStarting(false)
    }
  }
  const action = (label, onClick, disabled = false, title) => h('button', {
    type: 'button', disabled, onClick, title, 'aria-label': title, className: 'tether-hover',
    style: { height: 28, padding: '0 8px', border: '1px solid ' + C.line, borderRadius: 6,
      background: 'transparent', color: C.sub, cursor: disabled ? 'default' : 'pointer' }
  }, label)
  const label = pending ? '等待授权' : starting ? '正在启动工作台…' : loading ? '检测中…'
    : status?.runtimeStartFailed ? '工作台启动失败' : status?.runtimeStopped ? '工作台尚未启动'
    : status?.unsupported ? '暂不支持 Qoder 网页登录' : !status || status.error ? '无法检测登录状态'
    : !status.installed ? '目标未安装' : status.logged_in ? '已登录' : '未登录'
  return h('div', { style: { display: 'grid', gap: 8 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' } },
      h('span', { style: { color: C.sub, fontSize: 12, fontWeight: 600 } }, status?.region === 'cn' ? 'Qoder CN' : 'Qoder'),
      h('span', { role: 'status', style: { color: C.mute, fontSize: 11 } }, label)),
    h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 4 } },
      action(h(Glyph, { name: 'refresh', size: 14 }), () => { setFailed(false); void refresh() }, loading || starting || !!pending, '刷新'),
      pending ? action('取消', () => { cancel(); setPending(''); setStarting(false) })
        : canLogin && status?.runtimeStopped ? action('启动工作台', startRuntime, starting || loading)
        : canLogin && status?.installed && !status.logged_in && !status.error ? action('网页登录', start) : null),
    !canLogin && !loading && !status?.logged_in ? h('span', { style: { fontSize: 11, color: C.mute } }, '请在新版 Tether APP 中登录') : null,
    failed ? h('span', { role: 'status', style: { fontSize: 11, color: C.mute } }, '授权未完成') : null)
}

function AgentProfilesPanel({ React, Glyph, post, C, device, agent }) {
  const h = React.createElement
  const [data, setData] = React.useState(() => agent && agent.accounts ? readAccount(device, agent.id) : null)
  const [busy, setBusy] = React.useState('')
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [open, setOpen] = React.useState(false)
  const [login, setLogin] = React.useState(null)
  const [deleteId, setDeleteId] = React.useState('')
  const { ModalDialog } = React.useMemo(() => createUiOverlays(React), [React])
  const loginSnapshotRef = React.useRef(null)
  const codexAttempt = React.useRef(null)
  const closeCodexAttempt = React.useCallback(async () => {
    const attempt = codexAttempt.current
    if (!attempt) return
    codexAttempt.current = null
    await window.tetherApp?.cancelCodexAccountLogin?.(attempt.device, attempt.requestId)?.catch(() => {})
  }, [])
  if (login) loginSnapshotRef.current = login
  const enabled = !!(agent && agent.accounts)
  const iconSrc = agent ? AGENT_ICONS[agent.icon] : ''
  const field = {
    height: 30, boxSizing: 'border-box', border: '1px solid var(--tether-dialog-border, rgba(9,30,66,.14))',
    borderRadius: 6, padding: '0 9px', background: C.bg, color: C.ink, fontSize: 12, outline: 'none'
  }

  const load = React.useCallback(async (fresh) => {
    if (!enabled) { setData(null); return null }
    try {
      const result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_accounts',
        { id: agent.id, fresh: fresh === true })
      setData(result || null)
      writeAccount(device, agent.id, result)
      setError('')
      return result
    } catch (cause) {
      setError(String((cause && (cause.message || cause.code)) || '读取失败'))
      return null
    }
  }, [device, agent && agent.id, enabled, post])

  React.useEffect(() => {
    const cached = agent && agent.accounts ? readAccount(device, agent.id) : null
    setData(cached || null)
    setError('')
    setNotice('')
    setOpen(false)
    setLogin(null)
    void load(false)
    const timer = setTimeout(() => { void load(true) }, 350)
    return () => {
      clearTimeout(timer)
      void closeCodexAttempt()
    }
  }, [device, agent && agent.id, enabled])

  React.useEffect(() => {
    if (!login || login.status !== 'pending' || !login.loginId) return undefined
    let polling = false
    let active = true
    const timer = setInterval(async () => {
      if (polling) return
      if (login.expiresAt && Date.now() >= login.expiresAt) {
        void closeCodexAttempt()
        setLogin({ ...login, status: 'error', error: '授权已超时，请重新登录' })
        return
      }
      polling = true
      try {
        const status = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_account_login_status',
          { login_id: login.loginId })
        if (!active) return
        if (!status || !status.status) return
        if (status.status !== 'pending' && agent.id === 'codex') void closeCodexAttempt()
        if (status.status === 'success') {
          setLogin(null)
          setNotice('账号已添加')
          await load()
        } else if (status.status === 'cancelled') {
          setLogin(null)
        } else if (status.status !== 'pending') {
          setLogin({ ...login, ...status })
        }
      } catch (cause) {
        if (!active || (agent.id === 'codex' && retryableAccountRead(cause))) return
        if (agent.id === 'codex') void closeCodexAttempt()
        setLogin({ ...login, status: 'error', error: String((cause && cause.message) || cause) })
      } finally {
        polling = false
      }
    }, 1200)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [login && login.loginId, login && login.status, device, agent?.id, post, load, closeCodexAttempt])

  const call = async (op, body, tag) => {
    setBusy(tag)
    setError('')
    try {
      const result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/' + op, { id: agent.id, ...body })
      if (result) { setData(result); writeAccount(device, agent.id, result) }
      return result
    } catch (cause) {
      setError(String((cause && (cause.message || cause.code)) || cause || '操作失败'))
      return null
    } finally {
      setBusy('')
    }
  }

  const startLogin = async (profileId, mode = 'loopback') => {
    if (codexAttempt.current) return
    setBusy('login')
    setError('')
    let attempt
    try {
      let result
      if (agent.id === 'codex') {
        const start = window.tetherApp?.startCodexAccountLogin
        if (!start) throw new Error('请在 Tether APP 内添加 Codex 账号')
        attempt = { device, requestId: crypto.randomUUID() }
        codexAttempt.current = attempt
        result = await start(device, profileId || '', mode, attempt.requestId)
        if (codexAttempt.current !== attempt) return
      } else {
        result = await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_account_login_start',
          { id: agent.id, profile: profileId || '' })
      }
      if (!result) return
      if (result.mode === 'device' || result.mode === 'loopback' || result.loginId) {
        setLogin({ ...result, status: 'pending', ...(attempt && { expiresAt: Date.now() + CODEX_AUTH_TIMEOUT_MS }) })
      } else if (result.mode === 'command') {
        setLogin({ ...result, status: 'command' })
      }
    } catch (cause) {
      if (attempt) {
        if (codexAttempt.current !== attempt) return
        void closeCodexAttempt()
      }
      setError(String((cause && (cause.message || cause.code)) || cause || '登录启动失败'))
    } finally {
      setBusy('')
    }
  }

  const cancelLogin = async () => {
    if (agent.id === 'codex') {
      void closeCodexAttempt()
    } else if (login && login.loginId) {
      try {
        await post('/api/devices/' + encodeURIComponent(device) + '/fs/agents_account_login_cancel',
          { login_id: login.loginId })
      } catch (_) { /* already cancelled */ }
    }
    setLogin(null)
  }

  const switchProfile = async (profile) => {
    const result = await call('agents_account_switch', { profile: profile.id }, 'switch')
    if (result) setNotice('已切换到 ' + (profile.email || profile.name) + '，重启当前 Agent 会话后生效')
  }

  const removeProfile = async (profile) => {
    if (deleteId !== profile.id) { setDeleteId(profile.id); return }
    setDeleteId('')
    await call('agents_account_delete', { profile: profile.id }, 'delete')
  }

  const logout = async () => {
    await call('agents_account_logout', {}, 'logout')
    setNotice('已退出当前登录，存档账号仍保留')
  }

  if (!enabled) return null
  const profiles = (data && data.profiles) || []
  const current = profiles.find((profile) => profile.current) || null
  const title = (data && data.title) || (agent.id === 'codex' ? 'ChatGPT (Codex OAuth)' : '账号')
  const count = profiles.length
  const loginMode = (data && data.loginMode) || 'snapshot'

  const avatar = (size) => iconSrc
    ? h('img', { src: iconSrc, alt: '', draggable: false, style: { width: size, height: size, objectFit: 'contain' } })
    : h('span', { style: { width: size, height: size, display: 'grid', placeItems: 'center', borderRadius: Math.round(size / 3),
      background: agent.color || C.soft, color: '#fff', fontSize: Math.round(size * 0.45) } },
      h(Glyph, { name: 'bot', size: Math.round(size * 0.55) }))

  const quotaBar = (profile, key, label) => {
    const usage = profile.usage || {}
    const window = usage[key]
    if (!window || typeof window.usedPercent !== 'number') return null
    const percent = Math.max(0, Math.min(100, window.usedPercent))
    return h('div', { key, style: { display: 'grid', gridTemplateColumns: '52px minmax(0, 1fr) 132px', alignItems: 'center', gap: 8 } },
      h('span', { style: { fontSize: 10.5, color: C.mute } }, label || windowLabel(window.windowMins)),
      h('div', { style: { height: 5, borderRadius: 3, background: C.soft, overflow: 'hidden' } },
        h('div', { style: { height: '100%', width: Math.max(2, percent) + '%', borderRadius: 3, background: quotaColor(percent) } })),
      h('span', { style: { fontSize: 10.5, color: C.sub, textAlign: 'right', whiteSpace: 'nowrap' } },
        Math.round(percent) + '% · ' + resetText(window.resetsAt)))
  }

  const quotaLines = (profile) => {
    const usage = profile.usage || {}
    const primary = quotaBar(profile, 'primary')
    const secondary = quotaBar(profile, 'secondary')
    if (!primary && !secondary) return null
    return h('div', { style: { display: 'grid', gap: 6, padding: '8px 10px', border: '1px solid ' + C.line,
      borderRadius: 9, background: C.bg } },
      primary, secondary)
  }

  const badge = (text, color, bg) => h('span', { style: { fontSize: 10, padding: '1px 6px', borderRadius: 999,
    color, background: bg, whiteSpace: 'nowrap' } }, text)

  const accountRow = (profile) => h('div', { key: profile.id, style: { display: 'grid', gap: 9, padding: 12,
    borderRadius: 12, border: '1px solid ' + (profile.current ? 'rgba(21,112,239,.32)' : C.line),
    background: profile.current ? 'rgba(21,112,239,.045)' : C.bg } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 } },
      h('span', { style: { width: 30, height: 30, flex: '0 0 auto', display: 'grid', placeItems: 'center', borderRadius: 8,
        background: C.soft } }, avatar(22)),
      h('div', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: 2 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
          h('span', { style: { fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            profile.email || profile.name || profile.id),
          profile.current ? badge('当前', C.blue, 'rgba(21,112,239,.10)') : null,
          profile.plan ? badge(planLabel(profile.plan), C.sub, C.soft) : null),
        profile.email && profile.name && profile.name !== profile.email
          ? h('span', { style: { fontSize: 10.5, color: C.mute } }, profile.name) : null),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flex: '0 0 auto' } },
        !profile.current ? h('button', {
          type: 'button', disabled: !!busy, onClick: () => switchProfile(profile), className: 'tether-hover',
          style: { ...field, height: 26, padding: '0 9px', cursor: 'pointer', background: 'transparent', color: C.blue }
        }, busy === 'switch' ? '…' : '切换') : null,
        h('button', {
          type: 'button', disabled: !!busy || login?.status === 'pending', title: '重新登录', 'aria-label': '重新登录',
          onClick: () => startLogin(profile.id), className: 'tether-hover',
          style: { height: 26, padding: '0 8px', border: '1px solid ' + C.line, borderRadius: 7,
            background: 'transparent', color: C.sub, fontSize: 11, cursor: 'pointer' }
        }, busy === 'login' ? '…' : '重新登录'),
        h('button', {
          type: 'button', title: deleteId === profile.id ? '确认删除' : '删除账号', 'aria-label': '删除账号',
          disabled: !!busy, onClick: () => removeProfile(profile), className: 'tether-hover',
          style: { height: 26, minWidth: deleteId === profile.id ? 56 : 26, padding: '0 7px', border: 0, borderRadius: 6,
            background: deleteId === profile.id ? 'rgba(220,38,38,.08)' : 'transparent',
            color: deleteId === profile.id ? C.red : C.mute, fontSize: 11, cursor: 'pointer' }
        }, deleteId === profile.id ? '确认' : '×'))),
    quotaLines(profile))

  const modal = h(ModalDialog, {
    open: !!open,
    onClose: () => setOpen(false),
    label: '账号管理',
    width: 'min(780px, 94vw)',
    maxHeight: 'min(84vh, 820px)',
    panelStyle: { padding: '16px 20px', display: 'grid', gap: 12, alignContent: 'start' }
  },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
      h('span', { style: { width: 34, height: 34, display: 'grid', placeItems: 'center', borderRadius: 10, background: C.soft } }, avatar(24)),
      h('div', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: 1 } },
        h('div', { style: { fontSize: 15, fontWeight: 600 } }, title),
        h('div', { style: { fontSize: 11, color: C.mute } }, agent.id === 'codex' ? '管理 ChatGPT 账号' : '管理登录账号')),
      count ? badge(count + ' 个账号', '#15803d', 'rgba(22,163,74,.10)') : null,
      h('button', { type: 'button', title: '关闭', 'aria-label': '关闭账号管理', onClick: () => setOpen(false),
        className: 'tether-hover',
        style: { width: 28, height: 28, border: 0, borderRadius: 6, background: 'transparent', color: C.mute,
          cursor: 'pointer', fontSize: 18, display: 'grid', placeItems: 'center' } }, '×')),
    h('div', { style: { display: 'grid', gap: 8 } }, ...profiles.map(accountRow)),
    profiles.length ? null : h('div', { style: { padding: '26px 0', textAlign: 'center', color: C.mute, fontSize: 12 } },
      '还没有登录账号'),
    loginMode === 'snapshot' ? h('button', {
      type: 'button', disabled: !!busy, onClick: () => call('agents_account_save', {}, 'save'), className: 'tether-hover',
      style: { height: 38, border: '1px dashed rgba(21,112,239,.45)', borderRadius: 10, background: 'transparent',
        color: C.blue, fontSize: 12.5, cursor: 'pointer' }
    }, busy === 'save' ? '正在保存…' : '+ 保存当前账号') : h('button', {
      type: 'button', disabled: !!busy || login?.status === 'pending', onClick: () => startLogin(''), className: 'tether-hover',
      style: { height: 38, border: '1px dashed rgba(21,112,239,.45)', borderRadius: 10, background: 'transparent',
        color: C.blue, fontSize: 12.5, cursor: 'pointer' }
    }, busy === 'login' ? '正在启动登录…' : '+ 添加其他账号'),
    loginMode === 'command' ? h('button', {
      type: 'button', disabled: !!busy, onClick: () => call('agents_account_save', {}, 'save'), className: 'tether-hover',
      style: { height: 32, border: '1px solid ' + C.line, borderRadius: 6, background: 'transparent',
        color: C.sub, cursor: 'pointer' }
    }, busy === 'save' ? '正在保存…' : '保存当前账号') : null,
    agent.id === 'codex' && loginMode === 'device' ? h('button', {
      type: 'button', disabled: !!busy || login?.status === 'pending',
      onClick: () => startLogin('', 'device'), className: 'tether-hover',
      style: { height: 32, border: 0, borderRadius: 6, background: 'transparent', color: C.sub, cursor: 'pointer' }
    }, '设备码') : null,
    count && agent.id === 'codex' ? h('button', {
      type: 'button', disabled: !!busy, onClick: logout, className: 'tether-hover',
      style: { height: 32, border: 0, borderRadius: 6, background: 'transparent', color: C.red,
        fontSize: 11.5, cursor: 'pointer', justifySelf: 'start' }
    }, '退出当前登录') : null,
    error ? h('div', { style: { fontSize: 11, color: C.red } }, error) : null,
    notice ? h('div', { style: { fontSize: 11, color: C.sub } }, notice) : null)

  function loginOverlay() {
    const activeLogin = login || loginSnapshotRef.current
    const device = !!(activeLogin && activeLogin.status !== 'command')
    return h(ModalDialog, {
      open: !!login,
      onClose: () => { if (device) void cancelLogin(); else setLogin(null) },
      onExited: () => { loginSnapshotRef.current = null },
      label: device ? '登录 ChatGPT 账号' : '在终端完成登录',
      width: 'min(430px, 92vw)',
      zIndex: TETHER_DIALOG_Z_INDEX + 10,
      panelStyle: { padding: 16, display: 'grid', gap: 12 }
    }, activeLogin ? h(React.Fragment, null,
      h('div', { style: { fontSize: 15, fontWeight: 600 } }, device ? '登录 ChatGPT 账号' : '在终端完成登录'),
      device && !activeLogin.url && !activeLogin.code && activeLogin.status === 'pending'
        ? h('div', { style: { fontSize: 12, color: C.sub } }, '等待授权…') : null,
      device && activeLogin.url ? h('div', { style: { fontSize: 12, color: C.sub, lineHeight: 1.6 } },
        '在浏览器打开下面的地址，输入设备码完成登录：') : null,
      device && activeLogin.url ? h('input', { readOnly: true, value: activeLogin.url, onFocus: (event) => event.target.select(),
        style: { ...field, height: 32, width: '100%', fontFamily: 'Consolas, monospace', fontSize: 11 } }) : null,
      device && activeLogin.code ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
        h('span', { style: { flex: '1 1 auto', padding: '10px 12px', borderRadius: 10, background: C.soft,
          fontFamily: 'Consolas, monospace', fontSize: 20, letterSpacing: 3, textAlign: 'center' } }, activeLogin.code || ''),
        h('button', { type: 'button', onClick: () => copyText(activeLogin.code || ''), className: 'tether-hover',
          style: { ...field, height: 32, cursor: 'pointer', background: 'transparent' } }, '复制')) : null,
      device ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
        h('button', { type: 'button', onClick: cancelLogin, className: 'tether-dialog-btn-cancel',
          style: { height: 32, borderRadius: 6, cursor: 'pointer' } }, '取消'),
        activeLogin.url ? h('button', { type: 'button', onClick: () => openUrl(activeLogin.url), className: 'tether-hover',
          style: { height: 32, padding: '0 14px', border: 0, borderRadius: 6, background: C.blue, color: '#fff',
            fontSize: 12.5, cursor: 'pointer' } }, '在浏览器打开') : null) : null,
      !device ? h('div', { style: { fontSize: 12, color: C.sub, lineHeight: 1.6 } },
        '在终端执行下面的命令，完成后回到这里点“保存当前账号”。') : null,
      !device ? h('div', { style: { ...field, height: 'auto', padding: '8px 10px', fontFamily: 'Consolas, monospace',
        fontSize: 11, wordBreak: 'break-all' } }, activeLogin.command || '') : null,
      device && activeLogin.status === 'pending' ? h('div', { style: { fontSize: 11, color: C.sub } }, '等待浏览器完成登录…') : null,
      activeLogin.status === 'error' ? h('div', { style: { fontSize: 11, color: C.red } }, activeLogin.error || '登录失败') : null,
      !device ? h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
        h('button', { type: 'button', onClick: () => setLogin(null), className: 'tether-dialog-btn-cancel',
          style: { height: 32, borderRadius: 6, cursor: 'pointer' } }, '关闭')) : null) : null)
  }

  const compactCard = () => h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
      h('div', { style: { fontSize: 12, fontWeight: 600, color: C.sub, flex: '1 1 auto' } }, '账号'),
      count ? h('span', { style: { fontSize: 10.5, color: C.mute } }, count + ' 个') : null,
      h('button', { type: 'button', onClick: () => setOpen(true), className: 'tether-hover',
        style: { ...field, height: 26, padding: '0 9px', cursor: 'pointer', background: 'transparent', color: C.blue } }, '管理')),
    current ? h('div', { style: { display: 'grid', gap: 7, padding: '9px 10px', borderRadius: 9, background: C.soft } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 } },
        h('span', { style: { width: 24, height: 24, display: 'grid', placeItems: 'center', borderRadius: 7, background: C.bg } }, avatar(17)),
        h('span', { style: { minWidth: 0, flex: '1 1 auto', fontSize: 12, fontWeight: 500, overflow: 'hidden',
          textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, current.email || current.name),
        current.plan ? badge(planLabel(current.plan), C.sub, C.bg) : null),
      (current.usage && (current.usage.primary || current.usage.secondary))
        ? h('div', { style: { display: 'flex', gap: 10, fontSize: 10.5, color: C.mute } },
          current.usage.primary ? h('span', null, '5h ' + Math.round(current.usage.primary.usedPercent) + '%') : null,
          current.usage.secondary ? h('span', null, '7d ' + Math.round(current.usage.secondary.usedPercent) + '%') : null) : null)
      : h('div', { style: { fontSize: 11.5, color: C.mute } }, '未登录'),
    h('div', { style: { display: 'flex', gap: 6 } },
      loginMode === 'snapshot'
        ? h('button', { type: 'button', disabled: !!busy, onClick: () => call('agents_account_save', {}, 'save'),
            className: 'tether-hover tether-press',
            style: { flex: '1 1 auto', height: 30, border: 0, borderRadius: 8, background: C.blue, color: '#fff',
              fontSize: 11.5, cursor: 'pointer' } }, busy === 'save' ? '…' : '保存当前')
        : h('button', { type: 'button', disabled: !!busy || login?.status === 'pending', onClick: () => startLogin(''), className: 'tether-hover tether-press',
            style: { flex: '1 1 auto', height: 30, border: 0, borderRadius: 8, background: C.blue, color: '#fff',
              fontSize: 11.5, cursor: 'pointer' } }, busy === 'login' ? '…' : '添加账号'),
      loginMode === 'command' ? h('button', { type: 'button', disabled: !!busy, onClick: () => call('agents_account_save', {}, 'save'),
        className: 'tether-hover', style: { ...field, height: 30, cursor: 'pointer', background: 'transparent' } },
        busy === 'save' ? '…' : '保存当前') : null),
    error ? h('div', { style: { fontSize: 10.5, color: C.red } }, error) : null,
    notice ? h('div', { style: { fontSize: 10.5, color: C.sub } }, notice) : null)

  return h(React.Fragment, null, compactCard(), modal, loginOverlay())
}

function copyText(text) {
  try {
    if (navigator.clipboard && text) navigator.clipboard.writeText(text)
  } catch (_) { /* clipboard unavailable */ }
}

function openUrl(url) {
  if (!url) return
  try {
    if (window.tetherApp && typeof window.tetherApp.openExternal === 'function') {
      window.tetherApp.openExternal(url)
      return
    }
  } catch (_) { /* fall through */ }
  try { window.open(url, '_blank', 'noopener,noreferrer') } catch (_) { /* blocked */ }
}
