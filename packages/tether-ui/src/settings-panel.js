import { createFloatingWindow } from './floating-window.js'
import { createUiControls } from './ui-controls.js'

const CROP_VIEW = 240
const AVATAR_OUTPUT = 256
const AGENT_SETTINGS_LABELS = {
  preferences: '多 Agent 提及与提醒', editor: '字体与排版', delegation: '多 Agent 委派', terminal: '默认终端与命令着色',
}

export function readCodegPreferenceOverrides(storage) {
  const result = {}
  try {
    storage = storage || window.localStorage
    const shell = storage.getItem('tether.defaultShell')?.trim()
    if (shell) result.defaultShell = shell === 'system' || shell === 'auto' ? null : shell
    const color = storage.getItem('tether.colorizeCommandOutput')
    if (color === '0' || color === '1') result.colorizeCommandOutput = color === '1'
    const target = storage.getItem('tether.linkTarget')
    if (target === 'system' || target === 'builtin') result.linkTarget = target
    const notifications = storage.getItem('tether.notifications')
    if (notifications === '0' || notifications === '1') result.desktopNotifications = notifications === '1'
  } catch (_) { /* unavailable storage does not override a target */ }
  return result
}
// Herdr 0.9.5's runtime diagnostics list the presets and their light variants.
const HERDR_THEMES = [
  'catppuccin', 'catppuccin-latte', 'terminal', 'tokyo-night', 'tokyo-night-day',
  'dracula', 'nord', 'gruvbox', 'gruvbox-light', 'one-dark', 'one-light',
  'solarized', 'solarized-light', 'kanagawa', 'kanagawa-lotus', 'rose-pine',
  'rose-pine-dawn', 'vesper'
]

export function createSettingsPanel(React) {
  const h = React.createElement
  const { FloatingWindow, MotionDialog } = createFloatingWindow(React)
  const { StyledSelect, SegmentedControl, updateSlidingHighlight } = createUiControls(React)
  const ink = 'var(--dsw-alias-label-primary, #101828)'
  const sub = 'var(--dsw-alias-label-secondary, #475467)'
  const mute = 'var(--dsw-alias-label-tertiary, #667085)'
  const bg = 'var(--dsw-alias-bg-base, #ffffff)'
  const panel = 'var(--dsw-specific-sidebar-fill, #f9fafb)'
  const line = 'var(--dsw-alias-border-secondary, #e4e7ec)'
  const blue = 'var(--dsw-alias-state-business-primary, #1570ef)'
  const danger = 'var(--dsw-alias-state-error-primary, #b42318)'
  const success = 'var(--dsw-alias-state-success-primary, #15803d)'
  const field = { width: '100%', height: 32, boxSizing: 'border-box', border: '1px solid ' + line, borderRadius: 6, padding: '0 9px', background: bg, color: ink, fontSize: 12.5, font: 'inherit', outline: 'none' }
  const primary = { height: 30, padding: '0 12px', border: 0, borderRadius: 6, color: 'var(--dsw-alias-label-primary-inverted, #ffffff)', background: 'var(--dsw-alias-button-primary-fill, #101828)', cursor: 'pointer', fontSize: 12, font: 'inherit' }
  const secondary = { height: 30, padding: '0 12px', border: '1px solid ' + line, borderRadius: 6, color: sub, background: 'transparent', cursor: 'pointer', fontSize: 12, font: 'inherit' }
  const timeText = (value) => {
    if (!value) return '—'
    try { const date = new Date(value); return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':') } catch (_) { return '—' }
  }
  const card = (rows) => h('div', { style: { border: '1px solid ' + line, borderRadius: 10, overflow: 'hidden', background: bg } },
    rows.filter(Boolean).map((row, index) => h('div', {
      key: index,
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 18, minHeight: 40, padding: '0 14px', borderTop: index ? '1px solid ' + line : 0, fontSize: 12.5 }
    },
      h('span', { style: { color: mute, flex: '0 0 auto' } }, row[0]),
      h('span', { style: { color: ink, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' } }, row[1] || '—'))))
  const toggle = (checked, onChange, label) => h('button', {
    type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, onClick: () => onChange(!checked),
    style: {
      width: 36, height: 20, flex: '0 0 auto', border: 0, borderRadius: 999, padding: 2,
      background: checked ? blue : 'var(--dsw-alias-border-secondary, #d0d5dd)', cursor: 'pointer',
      display: 'flex', alignItems: 'center', justifyContent: checked ? 'flex-end' : 'flex-start',
      transition: 'background 140ms ease'
    }
  }, h('span', {
    'aria-hidden': true,
    style: { width: 16, height: 16, borderRadius: 999, background: '#fff', boxShadow: '0 1px 2px rgba(16,24,40,.24)', transition: 'transform 140ms ease' }
  }))

  function AgentSettingsPane({ kind, target, openAgentSettings, editorPreferences, onEditorPreferences }) {
    const frame = React.useRef(null)
    const loadTimeout = React.useRef(null)
    const [retry, setRetry] = React.useState(0)
    const [surface, setSurface] = React.useState(null)
    const [ready, setReady] = React.useState(false)
    const [error, setError] = React.useState('')
    const connect = React.useRef(openAgentSettings)
    connect.current = openAgentSettings
    React.useEffect(() => {
      let active = true
      setSurface(null)
      setError('')
      setReady(false)
      if (!target) {
        setError('请选择目标设备。')
        return undefined
      }
      loadTimeout.current = setTimeout(() => {
        if (active) setError('设置加载超时，请检查目标设备及客户端版本。')
      }, 20000)
      Promise.resolve().then(() => connect.current(target, kind)).then((next) => {
        if (active) setSurface(next)
      }, () => {
        if (active) setError('无法打开所选设备的多 Agent 设置。')
      })
      return () => { active = false; clearTimeout(loadTimeout.current) }
    }, [kind, target, retry])
    React.useEffect(() => {
      if (!surface || !frame.current) return undefined
      const element = frame.current
      const origin = new URL(surface.src).origin
      const hostSettings = { type: 'tether:settings-pane-host',
        editorPreferences: kind === 'editor' ? editorPreferences() : null,
        ...readCodegPreferenceOverrides() }
      try {
        hostSettings.theme = localStorage.getItem('tether.theme') || 'system'
        hostSettings.locale = localStorage.getItem('tether.locale') || 'zh_cn'
      } catch (_) {}
      const markReady = () => { clearTimeout(loadTimeout.current); setReady(true); setError('') }
      if (surface.partition) {
        const receive = (href) => {
          let url
          try { url = new URL(href) } catch (_) { return }
          if (url.origin !== origin || url.pathname !== '/tether-preferences') return
          if (url.hash === '#tether-settings-ready') {
            const script = 'location.origin === ' + JSON.stringify(origin)
              + ' && window.postMessage(' + JSON.stringify(hostSettings) + ', location.origin)'
            void element.executeJavaScript(script).then(markReady, () => {})
          } else if (kind === 'editor' && url.hash.startsWith('#tether-settings-editor=')) {
            try { onEditorPreferences(JSON.parse(decodeURIComponent(url.hash.split('=')[1]))) } catch (_) {}
          }
        }
        const onNavigation = (event) => { if (event.isMainFrame) receive(event.url) }
        const onLoad = () => { try { receive(element.getURL()) } catch (_) {} }
        element.addEventListener('did-navigate-in-page', onNavigation)
        element.addEventListener('did-finish-load', onLoad)
        onLoad()
        return () => {
          element.removeEventListener('did-navigate-in-page', onNavigation)
          element.removeEventListener('did-finish-load', onLoad)
        }
      }
      const onMessage = (event) => {
        if (event.source !== element.contentWindow || event.origin !== origin) return
        const data = event.data
        if (data?.type === 'tether:settings-pane-ready') {
          element.contentWindow.postMessage(hostSettings, origin)
          markReady()
        } else if (kind === 'editor' && data?.type === 'tether:settings-pane-editor') {
          onEditorPreferences(data.prefs)
        }
      }
      window.addEventListener('message', onMessage)
      return () => window.removeEventListener('message', onMessage)
    }, [surface, kind])
    return h('div', { style: { position: 'relative', display: 'flex', flex: 1, minHeight: 0 } },
      surface && h(surface.partition ? 'webview' : 'iframe', {
        ref: frame, title: AGENT_SETTINGS_LABELS[kind], src: surface.src,
        ...(surface.partition ? { partition: surface.partition }
          : { sandbox: 'allow-scripts allow-same-origin allow-forms' }),
        style: { display: 'flex', width: '100%', flex: 1, minHeight: 0, border: 0,
          visibility: ready && !error ? 'visible' : 'hidden', background: bg },
      }),
      (!ready || error) && h('div', { role: error ? 'alert' : 'status',
        style: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center',
          justifyItems: 'center', gap: 8, background: bg, color: sub, fontSize: 13 } },
        error || '正在读取设置…',
        error && target && h('button', { type: 'button', style: secondary, onClick: () => setRetry(retry + 1) }, '重试')))
  }

  function SettingsPanel({ open, onClose, Glyph, accountEmail = '', accountRole = '', accountName = '',
    accountAvatar = '', accountStats = null, onAvatarChange, onAccountNameChange, section = 'general', onSectionChange,
    server = '', adminPortalUrl = '', onOpenAdminConsole, connection = {}, device = {}, versions = {}, update = null, dsh = null, dshBusy = '',
    onDshStart, onDshInstall, extraSections = [],
    onRefreshConnection, onConfigureConnection, onOpenNetworkLinks, onOpenRelay,
    openAgentSettings, editorPreferences, onEditorPreferences, terminalPreferencesTarget, terminalPreferencesPost,
    onRestartNode, onLogin, loginBusy = false, onLogout, onPasswordChanged, passwordChangeAvailable = true,
    accountSignedIn = true, uninstallAvailable = false, onOpenInstalledApps, permissionsDevicePicker,
    renderDevicePermissions = null, standalone = false, closeRequested = false, windowControls = null }) {
    const [agentSettings, setAgentSettings] = React.useState(null)
    const agentSettingsScroll = React.useRef(0)
    const detail = agentSettings?.section === section && agentSettings?.target === terminalPreferencesTarget
      ? agentSettings.kind : null
    const openAgentDetail = (kind) => {
      agentSettingsScroll.current = layoutRef.current?.querySelector('[data-settings-section]')?.scrollTop || 0
      setAgentSettings({ kind, section, target: terminalPreferencesTarget })
    }
    const returnFromAgentDetail = () => {
      setAgentSettings(null)
      requestAnimationFrame(() => {
        const pane = layoutRef.current?.querySelector('[data-settings-section]')
        if (!pane) return
        pane.scrollTop = agentSettingsScroll.current
        pane.querySelector('[data-agent-settings-kind="' + detail + '"]')?.focus({ preventScroll: true })
      })
    }
    const [currentPassword, setCurrentPassword] = React.useState('')
    const [newPassword, setNewPassword] = React.useState('')
    const [confirmPassword, setConfirmPassword] = React.useState('')
    const [showCurrentPassword, setShowCurrentPassword] = React.useState(false)
    const [showNewPassword, setShowNewPassword] = React.useState(false)
    const [showConfirmPassword, setShowConfirmPassword] = React.useState(false)
    const [passwordTouched, setPasswordTouched] = React.useState({ current: false, next: false, confirm: false })
    const [capsLock, setCapsLock] = React.useState(false)
    const [busy, setBusy] = React.useState('')
    const [message, setMessage] = React.useState('')
    const [avatar, setAvatar] = React.useState(accountAvatar || '')
    const [avatarError, setAvatarError] = React.useState('')
    const [nameDraft, setNameDraft] = React.useState(accountName || '')
    const [nameError, setNameError] = React.useState('')
    const [editModal, setEditModal] = React.useState('')
    const [refreshing, setRefreshing] = React.useState(false)
    const [crop, setCrop] = React.useState(null)
    const [cropError, setCropError] = React.useState('')
    const avatarInputRef = React.useRef(null)
    const cropImageRef = React.useRef(null)
    const cropDragRef = React.useRef(null)
    const cropUrlRef = React.useRef('')
    const [uninstallBusy, setUninstallBusy] = React.useState(false)
    const [uninstallNotice, setUninstallNotice] = React.useState(null)
    const [linkTarget, setLinkTarget] = React.useState(() => readCodegPreferenceOverrides().linkTarget || 'builtin')
    const [keepSurfaces, setKeepSurfaces] = React.useState(() => {
      try { return localStorage.getItem('tether.keepSurfaces') !== '0' } catch (_) { return true }
    })
    const [themeMode, setThemeMode] = React.useState(() => {
      try { return localStorage.getItem('tether.theme') || 'system' } catch (_) { return 'system' }
    })
    React.useEffect(() => {
      const onStoredTheme = (event) => {
        if (event.key === 'tether.theme' || event.key === null) setThemeMode(event.newValue || 'system')
      }
      window.addEventListener('storage', onStoredTheme)
      return () => window.removeEventListener('storage', onStoredTheme)
    }, [])
    const [localePref, setLocalePref] = React.useState(() => {
      try { return localStorage.getItem('tether.locale') || 'zh_cn' } catch (_) { return 'zh_cn' }
    })
    const [accentPref, setAccentPref] = React.useState(() => {
      try { return localStorage.getItem('tether.accent') || 'neutral' } catch (_) { return 'neutral' }
    })
    const [herdrTheme, setHerdrTheme] = React.useState(() => {
      try {
        const value = localStorage.getItem('tether.herdrTheme')
        return HERDR_THEMES.includes(value) ? value : 'catppuccin'
      } catch (_) { return 'catppuccin' }
    })
    const [zoomPref, setZoomPref] = React.useState(() => {
      try { const v = Number(localStorage.getItem('tether.zoom')); return Number.isFinite(v) && v >= 80 ? v : 100 } catch (_) { return 100 }
    })
    const [chatAnimationsPref, setChatAnimationsPref] = React.useState(() => {
      try { return localStorage.getItem('tether.chatAnimations') !== '0' } catch (_) { return true }
    })
    const [chatWidthPref, setChatWidthPref] = React.useState(() => {
      try { const v = Number(localStorage.getItem('tether.chatWidth')); return Number.isFinite(v) && v >= 480 ? v : 768 } catch (_) { return 768 }
    })
    const [fontScalePref, setFontScalePref] = React.useState(() => {
      try { const v = Number(localStorage.getItem('tether.fontScale')); return Number.isFinite(v) && v >= 80 ? v : 100 } catch (_) { return 100 }
    })
    const [desktopNotifications, setDesktopNotifications] = React.useState(
      () => readCodegPreferenceOverrides().desktopNotifications)
    const [closeBehavior, setCloseBehavior] = React.useState(() => {
      try {
        const raw = localStorage.getItem('tether.closeBehavior') || 'minimize'
        return raw === 'tray' ? 'minimize' : raw === 'quit' ? 'exit' : raw
      } catch (_) { return 'minimize' }
    })
    const [targetTerminalPrefs, setTargetTerminalPrefs] = React.useState(null)
    React.useEffect(() => {
      if (!open || section !== 'general' || detail || !terminalPreferencesTarget || !terminalPreferencesPost) return
      let active = true
      const target = terminalPreferencesTarget
      terminalPreferencesPost('/api/devices/' + encodeURIComponent(target) + '/fs/agents_terminal_preferences', {})
        .then((receipt) => {
          if (!active) return
          if (receipt?.device_id === target && typeof receipt.colorize_command_output === 'boolean') {
            setTargetTerminalPrefs(receipt)
          } else {
            setTargetTerminalPrefs({ device_id: target, unavailable: true })
          }
        }).catch(() => {
          if (active) setTargetTerminalPrefs({ device_id: target, unavailable: true })
        })
      return () => { active = false }
    }, [open, section, detail, terminalPreferencesTarget, terminalPreferencesPost])
    const targetRead = targetTerminalPrefs?.device_id === terminalPreferencesTarget ? targetTerminalPrefs : null
    const targetTerminal = targetRead?.unavailable ? null : targetRead
    const [adminOpening, setAdminOpening] = React.useState(false)
    const [adminError, setAdminError] = React.useState('')
    const navRef = React.useRef(null)
    const emitSettingsSync = React.useCallback((patch) => {
      if (typeof window === 'undefined') return
      try {
        window.dispatchEvent(new CustomEvent('tether-settings-sync', { detail: patch }))
        if (patch && Object.prototype.hasOwnProperty.call(patch, 'theme')) {
          window.dispatchEvent(new Event('tether-theme-pref'))
        }
        if (patch && Object.prototype.hasOwnProperty.call(patch, 'keepSurfaces')) {
          window.dispatchEvent(new Event('tether-surfaces-pref'))
        }
        if (typeof BroadcastChannel === 'function') {
          const ch = new BroadcastChannel('tether-ui-sync')
          ch.postMessage({ type: 'settings-sync', detail: patch })
          ch.close()
        }
      } catch (_) { /* ignore sync errors */ }
    }, [])
    const saveCodegBooleanPreference = (next, setter, storageKey, payloadKey) => {
      const enabled = next === 'inherit' ? undefined : next === 'on'
      setter(enabled)
      try {
        if (enabled === undefined) localStorage.removeItem(storageKey)
        else localStorage.setItem(storageKey, enabled ? '1' : '0')
      } catch (_) { /* storage unavailable */ }
      emitSettingsSync(enabled === undefined ? {} : { [payloadKey]: enabled })
    }
    const layoutRef = React.useRef(null)
    const [narrowLayout, setNarrowLayout] = React.useState(false)
    React.useEffect(() => {
      const el = layoutRef.current
      if (!open || !el || typeof ResizeObserver !== 'function') return undefined
      const ro = new ResizeObserver((entries) => {
        const w = entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 800
        setNarrowLayout(w < 480)
        el.style.setProperty('--settings-rail', Math.round(Math.min(216, Math.max(128, w * 0.2))) + 'px')
        el.style.setProperty('--settings-body', Math.round(Math.min(768, 448 + w * 0.16)) + 'px')
      })
      ro.observe(el)
      return () => ro.disconnect()
    }, [open])
    React.useEffect(() => {
      if (!open) return
      setEditModal('')
      setMessage('')
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('')
      setPasswordTouched({ current: false, next: false, confirm: false })
      setUninstallBusy(false)
      setUninstallNotice(null)
    }, [open, section])
    React.useEffect(() => { setAvatar(accountAvatar || '') }, [accountAvatar])
    React.useEffect(() => {
      if (editModal !== 'name') setNameDraft(accountName || '')
    }, [accountName, editModal])
    React.useEffect(() => {
      if (open) return
      setEditModal('')
      setCrop(null); setCropError('')
      setUninstallNotice(null)
      if (cropUrlRef.current) { URL.revokeObjectURL(cropUrlRef.current); cropUrlRef.current = '' }
    }, [open])
    React.useEffect(() => () => {
      if (cropUrlRef.current) URL.revokeObjectURL(cropUrlRef.current)
    }, [])
    const updateRef = React.useRef(update)
    updateRef.current = update
    React.useEffect(() => {
      if (!open || section !== 'update') return undefined
      const refresh = (reason) => {
        const handler = updateRef.current && updateRef.current.onRefresh
        if (typeof handler === 'function') handler(reason === 'open' ? 'open' : 'refresh')
      }
      // Buttons fetch their own summaries when the section mounts.
      refresh('open')
      window.addEventListener('focus', refresh)
      return () => window.removeEventListener('focus', refresh)
    }, [open, section])
    React.useEffect(() => {
      if (!crop) return undefined
      const onKey = (event) => {
        if (event.key === 'Escape') closeCrop()
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [crop])
    const releaseCropUrl = React.useCallback(() => {
      if (cropUrlRef.current) { URL.revokeObjectURL(cropUrlRef.current); cropUrlRef.current = '' }
    }, [])
    React.useEffect(() => {
      if (editModal !== 'password' || message !== '密码已更新') return undefined
      const timer = setTimeout(() => {
        setEditModal('')
        setMessage('')
      }, 900)
      return () => clearTimeout(timer)
    }, [editModal, message])
    const useIsoLayoutEffect = React.useLayoutEffect || React.useEffect
    useIsoLayoutEffect(() => {
      const el = navRef.current
      if (!open || !el || typeof updateSlidingHighlight !== 'function') return undefined
      const sync = () => {
        if (updateSlidingHighlight(el, '[data-nav-item="true"]', '[aria-current="page"]')) {
          el.setAttribute('data-sliding', 'true')
        }
      }
      sync()
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(sync)
        ro.observe(el)
        return () => ro.disconnect()
      }
      return undefined
    }, [open, section, narrowLayout])
    if (!open) return null
    const status = connection.status || 'unknown'
    const roleLabel = accountRole === 'owner' ? '所有者' : accountRole === 'member' ? '成员' : accountRole === 'admin' ? '管理员' : accountRole || ''
    const dotColor = status === 'online' ? success : status === 'offline' ? danger : status === 'checking' ? 'var(--dsw-alias-state-warn-primary, #b54708)' : mute
    const statusLabel = status === 'online' ? '已连接' : status === 'offline' ? '不可达' : status === 'checking' ? '检测中' : '未知'

    const closeCrop = () => {
      setCrop(null)
      setCropError('')
    }
    const chooseAvatar = () => { try { if (avatarInputRef.current) avatarInputRef.current.click() } catch (_) { /* input unavailable */ } }
    const loadAvatar = (event) => {
      const file = event.target.files && event.target.files[0]
      event.target.value = ''
      setAvatarError('')
      if (!file) return
      if (!/^image\//.test(file.type) || file.size > 8 * 1024 * 1024) {
        setAvatarError('请选择 8 MB 以内的图片')
        return
      }
      if (cropUrlRef.current) URL.revokeObjectURL(cropUrlRef.current)
      const url = URL.createObjectURL(file)
      cropUrlRef.current = url
      setCropError('')
      setCrop({ url, name: file.name, ready: false, imageW: 0, imageH: 0, baseScale: 1, zoom: 1, x: 0, y: 0 })
    }
    const onCropLoad = () => {
      const image = cropImageRef.current
      if (!image) return
      const width = image.naturalWidth || image.width
      const height = image.naturalHeight || image.height
      if (!width || !height) { setCropError('无法读取这张图片'); return }
      const baseScale = Math.max(CROP_VIEW / width, CROP_VIEW / height)
      setCrop((current) => current ? {
        ...current, ready: true, imageW: width, imageH: height, baseScale, zoom: 1,
        x: (CROP_VIEW - width * baseScale) / 2, y: (CROP_VIEW - height * baseScale) / 2
      } : current)
    }
    const clampCrop = (current, x, y, zoom = current.zoom) => {
      const scale = current.baseScale * zoom
      return {
        x: Math.min(0, Math.max(CROP_VIEW - current.imageW * scale, x)),
        y: Math.min(0, Math.max(CROP_VIEW - current.imageH * scale, y))
      }
    }
    const setCropZoom = (value) => {
      setCrop((current) => {
        if (!current || !current.ready) return current
        const zoom = Math.max(1, Math.min(3, Number(value) || 1))
        const ratio = zoom / current.zoom
        const center = CROP_VIEW / 2
        const x = center - (center - current.x) * ratio
        const y = center - (center - current.y) * ratio
        return { ...current, zoom, ...clampCrop(current, x, y, zoom) }
      })
    }
    const resetCrop = () => {
      setCrop((current) => current && current.ready ? {
        ...current, zoom: 1,
        x: (CROP_VIEW - current.imageW * current.baseScale) / 2,
        y: (CROP_VIEW - current.imageH * current.baseScale) / 2
      } : current)
    }
    const cropPointerDown = (event) => {
      if (!crop || !crop.ready) return
      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      cropDragRef.current = { pointerX: event.clientX, pointerY: event.clientY, originX: crop.x, originY: crop.y }
    }
    const cropPointerMove = (event) => {
      const drag = cropDragRef.current
      if (!drag) return
      setCrop((current) => {
        if (!current) return current
        return {
          ...current,
          ...clampCrop(current, drag.originX + event.clientX - drag.pointerX, drag.originY + event.clientY - drag.pointerY)
        }
      })
    }
    const cropPointerUp = () => { cropDragRef.current = null }
    const saveCrop = () => {
      const image = cropImageRef.current
      if (!crop || !crop.ready || !image) return
      const scale = crop.baseScale * crop.zoom
      const sourceSize = CROP_VIEW / scale
      const canvas = document.createElement('canvas')
      canvas.width = AVATAR_OUTPUT; canvas.height = AVATAR_OUTPUT
      const context = canvas.getContext('2d')
      if (!context) { setCropError('无法保存这张图片'); return }
      context.drawImage(image, -crop.x / scale, -crop.y / scale, sourceSize, sourceSize, 0, 0, AVATAR_OUTPUT, AVATAR_OUTPUT)
      let dataUrl
      try { dataUrl = canvas.toDataURL('image/jpeg', 0.9) } catch (_) { setCropError('无法保存这张图片'); return }
      setAvatar(dataUrl)
      if (typeof onAvatarChange === 'function') onAvatarChange(dataUrl)
      closeCrop()
    }
    const removeAvatar = () => {
      setAvatar('')
      if (typeof onAvatarChange === 'function') onAvatarChange('')
      closeCrop()
    }
    const startNameEdit = () => {
      setNameDraft(accountName || '')
      setNameError('')
      setEditModal('name')
    }
    const saveName = () => {
      const value = nameDraft.trim()
      if (value.length > 32) { setNameError('最多 32 个字符'); return }
      if (typeof onAccountNameChange === 'function') onAccountNameChange(value)
      setEditModal('')
      setNameError('')
    }
    const cancelName = () => {
      setNameDraft(accountName || '')
      setEditModal('')
      setNameError('')
    }
    const openPassword = () => {
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('')
      setPasswordTouched({ current: false, next: false, confirm: false })
      setMessage('')
      setCapsLock(false)
      setEditModal('password')
    }
    const closePassword = () => {
      if (busy === 'password') return
      setEditModal('')
      setMessage('')
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('')
      setPasswordTouched({ current: false, next: false, confirm: false })
    }

    const passwordRules = {
      current: !currentPassword ? '请输入当前密码' : '',
      next: !newPassword ? '请输入新密码' : newPassword.length < 10 ? '新密码至少 10 位' : newPassword === currentPassword ? '新密码不能与当前密码相同' : '',
      confirm: !confirmPassword ? '请再次输入新密码' : confirmPassword !== newPassword ? '两次输入的新密码不一致' : ''
    }
    const passwordValid = !passwordRules.current && !passwordRules.next && !passwordRules.confirm
    const changePassword = async () => {
      setPasswordTouched({ current: true, next: true, confirm: true })
      if (!passwordValid) return
      if (!server) { setMessage('未配置服务器地址'); return }
      setMessage('')
      setBusy('password')
      try {
        const response = await fetch(server.replace(/\/+$/, '') + '/api/auth/password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (connection.token || '') },
          body: JSON.stringify({ current_password: currentPassword, new_password: newPassword })
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          const detail = data.detail && (data.detail.error || data.detail.code) || data.error
          throw new Error(response.status === 401 ? '当前密码不正确' : detail || ('HTTP ' + response.status))
        }
        setCurrentPassword(''); setNewPassword(''); setConfirmPassword('')
        setPasswordTouched({ current: false, next: false, confirm: false })
        if (typeof onPasswordChanged === 'function') onPasswordChanged(data)
        setMessage('密码已更新')
      } catch (error) {
        setMessage(String(error && error.message || error))
      } finally {
        setBusy('')
      }
    }
    const refreshConnection = async () => {
      if (refreshing || typeof onRefreshConnection !== 'function') return
      setRefreshing(true)
      try { await onRefreshConnection() } finally { setRefreshing(false) }
    }
    const openInstalledApps = async () => {
      if (uninstallBusy || typeof onOpenInstalledApps !== 'function') return
      setUninstallBusy(true)
      setUninstallNotice(null)
      try {
        const result = await onOpenInstalledApps()
        if (result && result.ok === false) throw new Error(result.error || '未能打开 Windows 设置')
        setUninstallNotice({ tone: 'ok', text: '已请求打开 Windows 设置，请在列表中选择 Tether。' })
      } catch (error) {
        setUninstallNotice({ tone: 'error', text: String(error && error.message || error || '未能打开 Windows 设置') })
      } finally {
        setUninstallBusy(false)
      }
    }

    const textAction = (label, onClick, color = blue) => h('button', {
      type: 'button', onClick, className: 'tether-hover',
      style: { border: 0, background: 'transparent', padding: 0, color, fontSize: 11.5, cursor: 'pointer', font: 'inherit' }
    }, label)
    const groupTitle = (label) => h('div', { style: { fontSize: 12, fontWeight: 600, color: sub, letterSpacing: 0.2 } }, label)
    const cardStyle = { border: '1px solid ' + line, borderRadius: 10, background: bg, padding: 16 }
    const avatarView = h('button', {
      type: 'button', onClick: chooseAvatar, title: '更换头像', 'aria-label': '更换头像',
      style: {
        position: 'relative', width: 64, height: 64, flex: '0 0 auto', padding: 0, border: 0,
        borderRadius: 999, overflow: 'hidden', cursor: 'pointer',
        background: 'color-mix(in srgb, ' + blue + ' 14%, transparent)', color: blue
      }
    },
      avatar
        ? h('img', { src: avatar, alt: '', style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' } })
        : h('span', { 'aria-hidden': true, style: { display: 'grid', placeItems: 'center', width: '100%', height: '100%', fontSize: 21, fontWeight: 600 } },
          String(accountName || accountEmail || '?').trim().charAt(0).toUpperCase()),
      h('span', {
        'aria-hidden': true,
        style: {
          position: 'absolute', right: 0, bottom: 0, width: 22, height: 22, borderRadius: 999,
          display: 'grid', placeItems: 'center', background: bg, color: sub,
          boxShadow: '0 0 0 1px ' + line
        }
      }, Glyph ? h(Glyph, { name: 'camera', size: 12 }) : '✎'))
    const isOwner = accountRole === 'owner'
    const openOwnerConsole = async () => {
      if (!isOwner || adminOpening) return
      setAdminError('')
      if (typeof onOpenAdminConsole === 'function') {
        setAdminOpening(true)
        try {
          await onOpenAdminConsole()
        } catch (error) {
          setAdminError(String((error && error.message) || error || '控制台打开失败'))
        } finally {
          setAdminOpening(false)
        }
        return
      }
      if (adminPortalUrl && typeof window !== 'undefined') {
        window.open(adminPortalUrl, '_blank', 'noopener,noreferrer')
      }
    }
    const profileCard = h('div', { style: { ...cardStyle, position: 'relative' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 } },
        avatarView,
        h('div', { style: { minWidth: 0, display: 'grid', gap: 4, flex: '1 1 auto' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
            h('span', { style: { fontSize: 14.5, fontWeight: 600, color: ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, accountName || accountEmail || '未登录'),
            h('button', {
              type: 'button', onClick: startNameEdit, title: '编辑显示名称', 'aria-label': '编辑显示名称', className: 'tether-hover',
              style: { width: 24, height: 24, flex: '0 0 auto', display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'transparent', color: mute, cursor: 'pointer' }
            }, Glyph ? h(Glyph, { name: 'pencil', size: 13 }) : '✎')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' } },
            accountName && accountEmail ? h('span', { style: { fontSize: 12, color: mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, accountEmail) : null,
            roleLabel ? h('span', {
              style: {
                display: 'inline-flex', alignItems: 'center', gap: 4, height: 20, padding: '0 8px', borderRadius: 999,
                fontSize: 11, fontWeight: 500,
                background: isOwner ? 'color-mix(in srgb, ' + blue + ' 12%, transparent)' : panel,
                color: isOwner ? blue : sub
              }
            }, Glyph ? h(Glyph, { name: isOwner ? 'shield' : 'user', size: 11 }) : null, roleLabel) : null)),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flex: '0 0 auto' } },
          isOwner && (typeof onOpenAdminConsole === 'function' || adminPortalUrl) ? h('button', {
            type: 'button', onClick: openOwnerConsole, disabled: adminOpening,
            title: '控制台', 'aria-label': '控制台', className: 'tether-hover',
            style: { ...primary, height: 30, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6, opacity: adminOpening ? 0.6 : 1, cursor: adminOpening ? 'default' : 'pointer' }
          },
            adminOpening && Glyph ? h('span', { className: 'tether-spin', style: { display: 'grid', placeItems: 'center' } }, h(Glyph, { name: 'refresh', size: 13 }))
              : (Glyph ? h(Glyph, { name: 'globe', size: 13 }) : null),
            '控制台') : null,
          avatar ? h('button', {
            type: 'button', onClick: removeAvatar, title: '移除头像', 'aria-label': '移除头像', className: 'tether-hover',
            style: { width: 28, height: 28, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'transparent', color: mute, cursor: 'pointer' }
          }, Glyph ? h(Glyph, { name: 'trash', size: 14 }) : '×') : null)),
      avatarError ? h('div', { role: 'alert', style: { marginTop: 8, color: danger, fontSize: 11.5 } }, avatarError) : null,
      adminError ? h('div', { role: 'alert', style: { marginTop: 8, color: danger, fontSize: 11.5 } }, adminError) : null)
    const passwordInput = (key, label, value, onChange, visible, onToggle, autoComplete) => {
      const error = passwordTouched[key] ? passwordRules[key] : ''
      return h('label', { style: { display: 'grid', gap: 6, fontSize: 12, color: sub } },
        label,
        h('div', { style: { position: 'relative' } },
          h('input', {
            type: visible ? 'text' : 'password', value, onChange: (event) => onChange(event.target.value),
            onBlur: () => { setPasswordTouched((current) => ({ ...current, [key]: true })); setCapsLock(false) },
            onKeyUp: (event) => { if (event.getModifierState) setCapsLock(event.getModifierState('CapsLock')) },
            name: autoComplete, autoComplete, 'aria-invalid': error ? 'true' : undefined,
            'aria-describedby': error ? 'pw-' + key + '-error' : undefined,
            style: { ...field, height: 34, paddingRight: 34 }
          }),
          h('button', {
            type: 'button', onMouseDown: (event) => event.preventDefault(), onClick: onToggle,
            title: visible ? '隐藏密码' : '显示密码', 'aria-label': visible ? '隐藏密码' : '显示密码',
            'aria-pressed': visible, className: 'tether-hover',
            style: { position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)', width: 26, height: 26, border: 0, borderRadius: 5, background: 'transparent', color: visible ? blue : mute, display: 'grid', placeItems: 'center', cursor: 'pointer' }
          }, Glyph ? h(Glyph, { name: 'eye', size: 14 }) : null)),
        error ? h('div', { id: 'pw-' + key + '-error', role: 'alert', style: { color: danger, fontSize: 11.5 } }, error) : null)
    }
    const iconRowLabel = (iconName, label) => h('span', {
      style: { display: 'inline-flex', alignItems: 'center', gap: 8, color: mute }
    }, Glyph ? h(Glyph, { name: iconName, size: 14 }) : null, label)
    const identityCard = card([
      [iconRowLabel('shield', '身份'), passwordChangeAvailable ? '本地凭据' : 'Casdoor SSO'],
      [iconRowLabel('monitor', '本机'), device && device.device_id ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h('span', { style: { width: 7, height: 7, borderRadius: 999, background: device.online ? success : mute } }),
        device.name || device.device_id) : '未绑定'],
      [iconRowLabel('devices', '在线设备'), accountStats ? h('span', { className: 'tether-num' }, String(accountStats.online || 0) + ' / ' + String(accountStats.total || 0)) : '—']
    ])
    const accountSection = h('div', { style: { display: 'grid', gap: 14 } },
      h('input', { ref: avatarInputRef, type: 'file', accept: 'image/*', onChange: loadAvatar, style: { display: 'none' } }),
      profileCard,
      identityCard,
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 2 } },
        passwordChangeAvailable ? h('button', {
          type: 'button', onClick: openPassword, className: 'tether-hover',
          style: { ...secondary, height: 30, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6 }
        }, Glyph ? h(Glyph, { name: 'pencil', size: 13 }) : null, '修改密码') : null,
        accountSignedIn && typeof onLogout === 'function' ? h(React.Fragment, null,
          h('button', {
            type: 'button', onClick: onLogout, className: 'tether-hover',
            style: { ...secondary, height: 30, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6 }
          }, Glyph ? h(Glyph, { name: 'swap', size: 13 }) : null, '切换账号'),
          h('button', {
            type: 'button', onClick: onLogout, className: 'tether-hover',
            style: { marginLeft: 'auto', border: 0, background: 'transparent', padding: '0 6px', height: 30, color: danger, fontSize: 12.5, cursor: 'pointer' }
          }, '安全退出登录'))
          : typeof onLogin === 'function'
            ? h('button', { type: 'button', onClick: onLogin, disabled: loginBusy, className: 'tether-hover',
              style: { ...secondary, height: 30, padding: '0 12px' } }, loginBusy ? '正在登录…' : '登录 Tether')
            : h('span', { style: { color: mute, fontSize: 12 } }, '尚未登录')))
    const cropModal = crop ? h('div', {
      onPointerDown: (event) => { if (event.target === event.currentTarget) closeCrop() },
      style: { position: 'absolute', inset: 0, zIndex: 80, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(16,24,40,.42)' }
    },
      h('section', {
        role: 'dialog', 'aria-modal': 'true', 'aria-label': '更换头像', onPointerDown: (event) => event.stopPropagation(),
        onKeyDown: (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCrop() } },
        style: { width: 'min(440px, 100%)', maxHeight: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: bg, color: ink, borderRadius: 16, boxShadow: 'var(--dsw-elevation-panel, 0 18px 50px rgba(16,24,40,.22))' }
      },
        h('header', { style: { height: 44, padding: '0 14px', display: 'flex', alignItems: 'center', borderBottom: '1px solid ' + line, flex: '0 0 auto' } },
          h('strong', { style: { fontSize: 14 } }, '更换头像'),
          h('button', { type: 'button', onClick: closeCrop, title: '关闭', 'aria-label': '关闭', className: 'tether-hover', style: { marginLeft: 'auto', width: 28, height: 28, border: 0, borderRadius: 6, background: 'transparent', color: mute, fontSize: 18, cursor: 'pointer' } }, '×')),
        h('div', { style: { padding: 20, display: 'grid', gap: 14, justifyItems: 'center' } },
          h('div', {
            onPointerDown: cropPointerDown, onPointerMove: cropPointerMove, onPointerUp: cropPointerUp, onPointerCancel: cropPointerUp,
            onWheel: (event) => { if (crop.ready) { event.preventDefault(); setCropZoom(crop.zoom - event.deltaY * 0.0015) } },
            style: {
              position: 'relative', width: CROP_VIEW, height: CROP_VIEW, borderRadius: '50%', overflow: 'hidden',
              background: '#111318', cursor: crop.ready ? 'grab' : 'default', touchAction: 'none', flex: '0 0 auto'
            }
          },
            h('img', {
              ref: cropImageRef, src: crop.url, alt: '', draggable: false, onLoad: onCropLoad,
              onDragStart: (event) => event.preventDefault(),
              style: {
                position: 'absolute', left: 0, top: 0, maxWidth: 'none', userSelect: 'none', pointerEvents: 'none',
                opacity: crop.ready ? 1 : 0, transformOrigin: '0 0',
                transform: 'translate(' + crop.x + 'px,' + crop.y + 'px) scale(' + (crop.baseScale * crop.zoom) + ')'
              }
            }),
            h('div', { 'aria-hidden': true, style: { position: 'absolute', inset: 0, borderRadius: '50%', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.55)', pointerEvents: 'none' } }),
            !crop.ready && !cropError ? h('div', { style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#98a2b3', fontSize: 12 } }, '读取图片…') : null),
          crop.ready ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, width: '100%' } },
            h('span', { 'aria-hidden': true, style: { color: mute, fontSize: 14 } }, '−'),
            h('input', {
              type: 'range', min: 1, max: 3, step: 0.01, value: crop.zoom, 'aria-label': '缩放头像',
              onChange: (event) => setCropZoom(event.target.value),
              style: { flex: '1 1 auto', accentColor: blue }
            }),
            h('span', { 'aria-hidden': true, style: { color: mute, fontSize: 14 } }, '+'),
            h('button', {
              type: 'button', onClick: resetCrop, title: '重置', 'aria-label': '重置', className: 'tether-hover',
              style: { width: 24, height: 24, flex: '0 0 auto', display: 'grid', placeItems: 'center', border: 0, borderRadius: 5, background: 'transparent', color: mute, cursor: 'pointer' }
            }, Glyph ? h(Glyph, { name: 'refresh', size: 13 }) : '↺')) : null,
          cropError ? h('div', { role: 'alert', style: { color: danger, fontSize: 11.5 } }, cropError) : null),
        h('footer', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + line, flex: '0 0 auto' } },
          avatar ? textAction('移除头像', removeAvatar, danger) : h('span', { style: { flex: '1 1 auto' } }),
          h('button', { type: 'button', onClick: closeCrop, style: { ...secondary, height: 28, padding: '0 10px', marginLeft: 'auto' } }, '取消'),
          h('button', { type: 'button', onClick: saveCrop, disabled: !crop.ready, style: { ...primary, height: 28, padding: '0 12px', opacity: crop.ready ? 1 : 0.5 } }, '保存'))))
      : null
    const nameModal = editModal === 'name' ? h('div', {
      onPointerDown: (event) => { if (event.target === event.currentTarget) cancelName() },
      style: { position: 'absolute', inset: 0, zIndex: 86, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(16,24,40,.42)' }
    },
      h('section', {
        role: 'dialog', 'aria-modal': 'true', 'aria-label': '修改昵称', onPointerDown: (event) => event.stopPropagation(),
        style: { width: 'min(360px, 100%)', background: bg, color: ink, borderRadius: 16, boxShadow: 'var(--dsw-elevation-panel, 0 18px 50px rgba(16,24,40,.22))', overflow: 'hidden' }
      },
        h('header', { style: { height: 44, padding: '0 14px', display: 'flex', alignItems: 'center', borderBottom: '1px solid ' + line } },
          h('strong', { style: { fontSize: 14 } }, '修改昵称'),
          h('button', { type: 'button', onClick: cancelName, title: '关闭', 'aria-label': '关闭', className: 'tether-hover', style: { marginLeft: 'auto', width: 28, height: 28, border: 0, borderRadius: 6, background: 'transparent', color: mute, fontSize: 18, cursor: 'pointer' } }, '×')),
        h('div', { style: { padding: 18, display: 'grid', gap: 10 } },
          h('label', { style: { display: 'grid', gap: 6, fontSize: 12, color: sub } }, '显示名称',
            h('input', {
              value: nameDraft, onChange: (event) => setNameDraft(event.target.value), maxLength: 32,
              autoComplete: 'nickname', autoFocus: true, 'aria-label': '显示名称',
              onKeyDown: (event) => {
                if (event.key === 'Enter') { event.preventDefault(); saveName() }
                if (event.key === 'Escape') { event.preventDefault(); cancelName() }
              },
              style: field
            })),
          nameError ? h('div', { role: 'alert', style: { color: danger, fontSize: 11.5 } }, nameError) : null),
        h('footer', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + line } },
          h('button', { type: 'button', onClick: cancelName, style: { ...secondary, height: 28, padding: '0 10px' } }, '取消'),
          h('button', {
            type: 'button', onClick: saveName,
            disabled: nameDraft.trim() === String(accountName || '').trim(),
            style: { ...primary, height: 28, padding: '0 12px', opacity: nameDraft.trim() === String(accountName || '').trim() ? 0.5 : 1 }
          }, '保存'))))
      : null
    const passwordModal = editModal === 'password' ? h('div', {
      onPointerDown: (event) => { if (event.target === event.currentTarget) closePassword() },
      style: { position: 'absolute', inset: 0, zIndex: 86, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(16,24,40,.42)' }
    },
      h('section', {
        role: 'dialog', 'aria-modal': 'true', 'aria-label': '修改密码', onPointerDown: (event) => event.stopPropagation(),
        onKeyDown: (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          closePassword()
        },
        style: { width: 'min(380px, 100%)', maxHeight: 'calc(100vh - 48px)', background: bg, color: ink, borderRadius: 16, boxShadow: 'var(--dsw-elevation-panel, 0 18px 50px rgba(16,24,40,.22))', overflow: 'hidden', display: 'flex', flexDirection: 'column' }
      },
        h('header', { style: { height: 44, padding: '0 14px', display: 'flex', alignItems: 'center', borderBottom: '1px solid ' + line, flex: '0 0 auto' } },
          h('strong', { style: { fontSize: 14 } }, '修改密码'),
          h('button', { type: 'button', onClick: closePassword, title: '关闭', 'aria-label': '关闭', className: 'tether-hover', style: { marginLeft: 'auto', width: 28, height: 28, border: 0, borderRadius: 6, background: 'transparent', color: mute, fontSize: 18, cursor: 'pointer' } }, '×')),
        h('form', { onSubmit: (event) => { event.preventDefault(); void changePassword() }, style: { display: 'flex', flexDirection: 'column', minHeight: 0 } },
          h('div', { className: 'tether-scroll', style: { padding: 18, display: 'grid', gap: 12, overflowY: 'auto' } },
            passwordInput('current', '当前密码', currentPassword, setCurrentPassword, showCurrentPassword, () => setShowCurrentPassword((value) => !value), 'current-password'),
            passwordInput('next', '新密码', newPassword, setNewPassword, showNewPassword, () => setShowNewPassword((value) => !value), 'new-password'),
            passwordInput('confirm', '确认新密码', confirmPassword, setConfirmPassword, showConfirmPassword, () => setShowConfirmPassword((value) => !value), 'new-password'),
            capsLock ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary, #b54708)', fontSize: 11.5 } }, 'Caps Lock 已开启') : null,
            message ? h('div', { role: 'status', style: { color: message === '密码已更新' ? success : danger, fontSize: 12 } }, message) : null),
          h('footer', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '10px 14px', borderTop: '1px solid ' + line, flex: '0 0 auto' } },
            h('button', { type: 'button', onClick: closePassword, style: { ...secondary, height: 28, padding: '0 10px' } }, '取消'),
            h('button', {
              type: 'submit', disabled: busy === 'password',
              style: { ...primary, height: 28, padding: '0 12px', opacity: busy === 'password' ? 0.5 : 1, cursor: busy === 'password' ? 'default' : 'pointer' }
            }, busy === 'password' ? '更新中…' : '更新密码')))))
      : null
    const scopeHeader = (title) => h('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 4 }
    },
      h('strong', { style: { fontSize: 15, color: ink, fontWeight: 'var(--tether-strong, 600)' } }, title))
    const ACCENT_CHOICES = [
      { id: 'neutral', label: '中性灰', swatch: '#334155' },
      { id: 'blue', label: '钴蓝', swatch: '#2563eb' },
      { id: 'violet', label: '紫罗兰', swatch: '#7c3aed' },
      { id: 'green', label: '翠绿', swatch: '#16a34a' },
      { id: 'orange', label: '琥珀橙', swatch: '#ea580c' },
      { id: 'rose', label: '玫红', swatch: '#e11d48' }
    ]
    const activeAccentSwatch = (ACCENT_CHOICES.find((choice) => choice.id === accentPref) || ACCENT_CHOICES[1]).swatch
    const themePreviewSvg = (mode) => {
      const palette = (isDark) => ({
        shell: isDark ? '#121418' : '#ECEFF4',
        canvas: isDark ? '#1F242D' : '#FFFFFF',
        bar: isDark ? '#2F3643' : '#DCE2EC',
        line: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(16,24,40,0.10)',
        mute: isDark ? '#475569' : '#CBD5E1'
      })
      if (mode === 'system') {
        const l = palette(false)
        const d = palette(true)
        const clipBase = 'tether-theme-split-' + (accentPref || 'blue')
        return h('svg', { width: '100%', height: 58, viewBox: '0 0 112 58', fill: 'none', 'aria-hidden': true, style: { display: 'block', borderRadius: 7 } },
          h('defs', null,
            h('clipPath', { id: clipBase + '-l' }, h('rect', { x: 0, y: 0, width: 56, height: 58 })),
            h('clipPath', { id: clipBase + '-r' }, h('rect', { x: 56, y: 0, width: 56, height: 58 }))),
          h('g', { clipPath: 'url(#' + clipBase + '-l)' },
            h('rect', { x: 0, y: 0, width: 112, height: 58, rx: 7, fill: l.shell }),
            h('rect', { x: 24, y: 12, width: 84, height: 42, rx: 5, fill: l.canvas }),
            h('rect', { x: 6, y: 14, width: 12, height: 4, rx: 2, fill: activeAccentSwatch }),
            h('rect', { x: 6, y: 22, width: 10, height: 3, rx: 1.5, fill: l.bar }),
            h('rect', { x: 32, y: 20, width: 32, height: 5, rx: 2.5, fill: activeAccentSwatch }),
            h('rect', { x: 32, y: 30, width: 48, height: 4, rx: 2, fill: l.bar })),
          h('g', { clipPath: 'url(#' + clipBase + '-r)' },
            h('rect', { x: 0, y: 0, width: 112, height: 58, rx: 7, fill: d.shell }),
            h('rect', { x: 24, y: 12, width: 84, height: 42, rx: 5, fill: d.canvas }),
            h('rect', { x: 32, y: 20, width: 32, height: 5, rx: 2.5, fill: activeAccentSwatch }),
            h('rect', { x: 32, y: 30, width: 56, height: 4, rx: 2, fill: d.bar }),
            h('rect', { x: 32, y: 39, width: 40, height: 4, rx: 2, fill: d.mute })),
          h('line', { x1: 56, y1: 2, x2: 56, y2: 56, stroke: 'rgba(148,163,184,0.35)', strokeWidth: 1 }),
          h('rect', { x: 0.5, y: 0.5, width: 111, height: 57, rx: 6.5, stroke: 'rgba(148,163,184,0.28)' }))
      }
      const p = palette(mode === 'dark')
      return h('svg', { width: '100%', height: 58, viewBox: '0 0 112 58', fill: 'none', 'aria-hidden': true, style: { display: 'block', borderRadius: 7 } },
        h('rect', { x: 0, y: 0, width: 112, height: 58, rx: 7, fill: p.shell }),
        h('circle', { cx: 10, cy: 7, r: 2, fill: p.mute }),
        h('circle', { cx: 16, cy: 7, r: 2, fill: p.mute }),
        h('rect', { x: 24, y: 12, width: 84, height: 42, rx: 5, fill: p.canvas }),
        h('rect', { x: 6, y: 14, width: 12, height: 4, rx: 2, fill: activeAccentSwatch }),
        h('rect', { x: 6, y: 22, width: 10, height: 3, rx: 1.5, fill: p.bar }),
        h('rect', { x: 6, y: 28, width: 11, height: 3, rx: 1.5, fill: p.bar }),
        h('rect', { x: 32, y: 20, width: 34, height: 5, rx: 2.5, fill: activeAccentSwatch }),
        h('rect', { x: 32, y: 30, width: 60, height: 4, rx: 2, fill: p.bar }),
        h('rect', { x: 32, y: 39, width: 42, height: 4, rx: 2, fill: p.mute }),
        h('rect', { x: 0.5, y: 0.5, width: 111, height: 57, rx: 6.5, stroke: p.line }))
    }
    const THEME_CARDS = [
      { value: 'light', label: '浅色' },
      { value: 'dark', label: '暗色' },
      { value: 'system', label: '跟随系统' }
    ]
    const settingGroupStyle = { borderRadius: 10, padding: '12px 16px', minWidth: 0, background: panel, display: 'grid', gap: 12 }
    const settingRowStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px 12px', minHeight: 32 }
    const settingsGridStyle = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16 }
    const generalSection = h('div', { style: { display: 'grid', gap: 16 } },
      scopeHeader('常规与外观'),
      h('div', { 'data-settings-general-grid': true, style: settingsGridStyle },
      h('div', { style: settingGroupStyle },
        h('div', { style: { display: 'grid', gap: 8 } },
          h('span', { style: { fontSize: 13, color: ink } }, '外观'),
          h('div', { role: 'radiogroup', 'aria-label': '外观主题', style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 } },
            THEME_CARDS.map((cardItem) => {
              const selected = themeMode === cardItem.value
              return h('button', {
                key: cardItem.value,
                type: 'button',
                role: 'radio',
                'aria-checked': selected,
                'aria-label': cardItem.label,
                onClick: () => {
                  setThemeMode(cardItem.value)
                  try { localStorage.setItem('tether.theme', cardItem.value) } catch (_) { /* storage unavailable */ }
                  emitSettingsSync({ theme: cardItem.value })
                },
                style: {
                  display: 'grid', gap: 6, padding: 6, borderRadius: 10, cursor: 'pointer', font: 'inherit',
                  border: '1.5px solid ' + (selected ? blue : line),
                  background: selected ? 'color-mix(in srgb, ' + blue + ' 6%, ' + bg + ')' : bg,
                  boxShadow: selected ? '0 0 0 2px color-mix(in srgb, ' + blue + ' 18%, transparent)' : 'none',
                  transition: 'border-color 150ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 150ms cubic-bezier(0.22, 1, 0.36, 1), background-color 150ms'
                }
              },
                themePreviewSvg(cardItem.value),
                h('span', { style: { fontSize: 12, fontWeight: selected ? 600 : 400, color: selected ? blue : sub, textAlign: 'center' } }, cardItem.label))
            }))),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, 'Herdr 主题'),
          h(StyledSelect, {
            value: herdrTheme,
            ariaLabel: 'Herdr 主题',
            options: HERDR_THEMES.map((value) => ({ value, label: value })),
            onChange: (next) => {
              setHerdrTheme(next)
              try { localStorage.setItem('tether.herdrTheme', next) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ herdrTheme: next })
            }
          })),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '界面语言'),
          h(SegmentedControl, {
            value: localePref,
            ariaLabel: '界面语言',
            options: [
              { value: 'zh_cn', label: '简体中文' },
              { value: 'en', label: 'English' }
            ],
            onChange: (next) => {
              setLocalePref(next)
              try { localStorage.setItem('tether.locale', next) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ locale: next })
            }
          })),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '强调色'),
          h('div', { role: 'radiogroup', 'aria-label': '强调色', style: { display: 'flex', alignItems: 'center', gap: 8 } },
            ACCENT_CHOICES.map((choice) => {
              const selected = accentPref === choice.id
              return h('button', {
                key: choice.id, type: 'button', title: choice.label, 'aria-label': choice.label,
                role: 'radio', 'aria-checked': selected,
                onClick: () => {
                  setAccentPref(choice.id)
                  try { localStorage.setItem('tether.accent', choice.id) } catch (_) { /* storage unavailable */ }
                  emitSettingsSync({ themeColor: choice.id })
                },
                style: {
                  width: 20, height: 20, padding: 0, borderRadius: 999, cursor: 'pointer',
                  background: choice.swatch, border: '2px solid ' + (selected ? ink : 'transparent'),
                  boxShadow: selected ? '0 0 0 2px ' + bg + ' inset' : 'none',
                  transition: 'transform 120ms cubic-bezier(0.22, 1, 0.36, 1)'
                }
              })
            }))),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '界面缩放'),
          h(SegmentedControl, {
            value: String(zoomPref),
            ariaLabel: '界面缩放',
            options: [
              { value: '90', label: '90%' },
              { value: '100', label: '100%' },
              { value: '110', label: '110%' },
              { value: '125', label: '125%' }
            ],
            onChange: (next) => {
              const num = Number(next) || 100
              setZoomPref(num)
              try { localStorage.setItem('tether.zoom', String(num)) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ zoomLevel: num })
            }
          })),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '界面字号'),
          h(SegmentedControl, {
            value: String(fontScalePref),
            ariaLabel: '界面字号',
            options: [
              { value: '90', label: '90%' },
              { value: '100', label: '100%' },
              { value: '110', label: '110%' },
              { value: '120', label: '120%' }
            ],
            onChange: (next) => {
              const num = Number(next) || 100
              setFontScalePref(num)
              try { localStorage.setItem('tether.fontScale', String(num)) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ fontScale: num })
            }
          }))),
      h('div', { style: settingGroupStyle },
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '桌面通知提醒'),
          h(StyledSelect, {
            value: desktopNotifications === undefined ? 'inherit' : desktopNotifications ? 'on' : 'off',
            ariaLabel: '桌面通知提醒',
            options: [
              { value: 'inherit', label: '沿用工作台设置' },
              { value: 'on', label: '开启' },
              { value: 'off', label: '关闭' }
            ],
            onChange: (next) => saveCodegBooleanPreference(next, setDesktopNotifications, 'tether.notifications', 'desktopNotifications')
          })),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink }, title: 'Google 等账号授权使用系统浏览器' }, '多 Agent 网页链接'),
          h(SegmentedControl, {
            value: linkTarget, ariaLabel: '多 Agent 网页链接',
            options: [{ value: 'builtin', label: '内置浏览器' }, { value: 'system', label: '系统浏览器' }],
            onChange: (next) => {
              setLinkTarget(next)
              try { localStorage.setItem('tether.linkTarget', next) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ linkTarget: next })
            }
          })),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '关闭窗口行为'),
          h(SegmentedControl, {
            value: closeBehavior,
            ariaLabel: '关闭窗口行为',
            options: [
              { value: 'minimize', label: '最小化托盘' },
              { value: 'exit', label: '直接退出' },
              { value: 'ask', label: '询问' }
            ],
            onChange: (next) => {
              setCloseBehavior(next)
              try { localStorage.setItem('tether.closeBehavior', next) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ closeBehavior: next })
            }
          })),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, AGENT_SETTINGS_LABELS.terminal),
          h('button', { type: 'button', 'data-agent-settings-kind': 'terminal', 'aria-label': AGENT_SETTINGS_LABELS.terminal,
            onClick: () => openAgentDetail('terminal'), disabled: !openAgentSettings,
            style: secondary }, targetTerminal ? (targetTerminal.default_shell || '系统默认') : '设置')),
        openAgentSettings && h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '多 Agent 提及与提醒'),
          h('button', {
            type: 'button', 'data-agent-settings-kind': 'preferences', onClick: () => openAgentDetail('preferences'), style: secondary
          }, '设置')),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '终端与编辑器 · 本机显示偏好'),
          h('button', {
            type: 'button', 'data-agent-settings-kind': 'editor', onClick: () => openAgentDetail('editor'), disabled: !openAgentSettings,
            style: secondary
          }, '字体与排版')))))
    const connectionSection = h('div', { style: { display: 'grid', gap: 12 } },
      scopeHeader('连接与网络'),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 24 } },
        h('span', { style: { flex: '1 1 auto', fontSize: 12, color: mute } }, '服务器'),
        h('button', {
          type: 'button', onClick: refreshConnection, disabled: refreshing, title: '重新检测', 'aria-label': '重新检测',
          className: 'tether-hover',
          style: { width: 26, height: 26, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'transparent', color: sub, cursor: refreshing ? 'default' : 'pointer' }
        }, Glyph ? h('span', { className: refreshing ? 'tether-spin' : '', style: { display: 'grid', placeItems: 'center' } }, h(Glyph, { name: 'refresh', size: 15 })) : '↻')),
      card([
        ['地址', server || '未配置'],
        ['状态', h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
          h('span', { style: { width: 7, height: 7, borderRadius: 4, background: dotColor } }), statusLabel)],
        ['最近检测', timeText(connection.checkedAt)],
        ['响应', Number.isFinite(connection.durationMs) ? connection.durationMs + ' ms' : '—']
      ]),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
        typeof onConfigureConnection === 'function' ? h('button', {
          type: 'button', onClick: onConfigureConnection, style: secondary
        }, '修改服务器连接') : null,
        typeof onOpenNetworkLinks === 'function' ? h('button', {
          type: 'button', onClick: onOpenNetworkLinks, style: { ...secondary, display: 'inline-flex', alignItems: 'center', gap: 6 }
        }, Glyph ? h(Glyph, { name: 'link', size: 13 }) : null, '连接管理') : null,
        typeof onOpenRelay === 'function' ? h('button', {
          type: 'button', onClick: onOpenRelay, style: { ...secondary, display: 'inline-flex', alignItems: 'center', gap: 6 }
        }, Glyph ? h(Glyph, { name: 'transfer', size: 13 }) : null, '自动中转') : null))
    const workspaceSection = h('div', { style: { display: 'grid', gap: 14 } },
      scopeHeader('工作区与智能体'),
      h('div', { style: settingGroupStyle },
        h('div', {
          title: '最多 3 台',
          style: settingRowStyle
        },
          h('span', { style: { fontSize: 13, color: ink } }, '保留最近设备工作区'),
          toggle(keepSurfaces, (next) => {
            setKeepSurfaces(next)
            try { localStorage.setItem('tether.keepSurfaces', next ? '1' : '0') } catch (_) { /* storage unavailable */ }
            emitSettingsSync({ keepSurfaces: next })
          }, '保留最近设备工作区')),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '对话流与切换微动效'),
          toggle(chatAnimationsPref, (next) => {
            setChatAnimationsPref(next)
            try { localStorage.setItem('tether.chatAnimations', next ? '1' : '0') } catch (_) { /* storage unavailable */ }
            emitSettingsSync({ chatAnimations: next })
          }, '对话流与切换微动效')),
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '对话阅读宽度'),
          h(SegmentedControl, {
            value: String(chatWidthPref),
            ariaLabel: '对话阅读宽度',
            options: [
              { value: '768', label: '标准' },
              { value: '960', label: '宽屏' },
              { value: '1280', label: '铺满' }
            ],
            onChange: (next) => {
              const num = Number(next) || 768
              setChatWidthPref(num)
              try { localStorage.setItem('tether.chatWidth', String(num)) } catch (_) { /* storage unavailable */ }
              emitSettingsSync({ chatContentWidth: num })
            }
          }))),
      h('div', { style: settingGroupStyle },
        h('div', { style: settingRowStyle },
          h('span', { style: { fontSize: 13, color: ink } }, '智能体委派 · 当前目标'),
          h('button', {
            type: 'button', 'data-agent-settings-kind': 'delegation', onClick: () => openAgentDetail('delegation'), disabled: !openAgentSettings,
            style: secondary
          }, '打开 CodeG 设置'))))
    const dshKnown = !!(dsh && typeof dsh.installed === 'boolean')
    const dshWaiting = !!dshBusy || !!dsh?.installing
    const dshStatus = dshKnown
      ? (dsh.installing ? '安装中 ' + (Number(dsh.progress) || 0) + '%'
        : dshBusy ? (dshBusy === 'dsh_install' && !dsh.installed ? '安装中' : '启动中')
          : dsh.running && dsh.surface === false ? '工作区未就绪' : dsh.running ? '运行中' : dsh.installed ? '未启动' : '未安装')
      : '—'
    const dshValue = dshKnown
      ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 } },
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, dsh.version || '—'),
        h('span', { role: 'status', style: { color: dsh.running && dsh.surface !== false && !dshWaiting ? success : mute, fontSize: 11, flex: '0 0 auto' } }, dshStatus))
      : '—'
    const dshAction = dshKnown && (!dsh.running || dshWaiting)
      ? h('button', {
        type: 'button', onClick: dsh.installed ? onDshStart : onDshInstall,
        disabled: dshWaiting,
        style: { ...secondary, display: 'inline-flex', alignItems: 'center', gap: 6, opacity: dshWaiting ? 0.5 : 1, cursor: dshWaiting ? 'default' : 'pointer' }
      },
        dshWaiting
          ? h('span', { className: 'tether-spin', style: { display: 'grid', placeItems: 'center' } }, Glyph ? h(Glyph, { name: 'refresh', size: 14 }) : null)
          : Glyph ? h(Glyph, { name: dsh.installed ? 'arrowUp' : 'download', size: 14 }) : null,
        dsh.installed ? '启动 DSH' : '安装 DSH')
      : null
    const deviceSection = h('div', { style: { display: 'grid', gap: 12 } },
      card([
        ['设备名', device.name || device.device_id || '—'],
        ['设备 ID', device.device_id || '—'],
        ['平台', (device.capabilities && device.capabilities.os_label) || device.platform || '—'],
        ['DSH', dshValue],
        ['Node', device.online ? '在线' : '离线']
      ]),
      dshKnown && dsh.error ? h('div', { role: 'alert', style: { color: danger, fontSize: 11.5 } }, dsh.error) : null,
      h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        dshAction,
        h('button', {
          type: 'button', onClick: onRestartNode, disabled: !device.online && !device.recovery,
          style: { ...secondary, display: 'inline-flex', alignItems: 'center', gap: 6, opacity: device.online || device.recovery ? 1 : 0.5, cursor: device.online || device.recovery ? 'pointer' : 'default' }
        }, Glyph ? h(Glyph, { name: 'refresh', size: 14 }) : null, device.online ? '重启 Node' : device.recovery === 'resume' ? '恢复本机节点' : '启动 Node')))
    const versionRows = [
      ['客户端', versions.app || '—'],
      ['Node', versions.node || '—'],
      ['DSH 插件', versions.plugin || '—']
    ]
    const aboutSection = h('div', { style: { display: 'grid', gap: 14 } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 } },
        h('div', { style: { fontSize: 17, fontWeight: 600, color: ink } }, 'Tether')),
      card(versionRows),
      h('div', { style: { display: 'grid', gap: 8 } },
        h('div', { style: { fontSize: 13, fontWeight: 600, color: ink } }, '组件来源与许可'),
        h('div', { style: { display: 'grid', gap: 0, border: '1px solid ' + line, borderRadius: 10, overflow: 'hidden', background: bg } },
          [
            { name: 'SFTPGo 核心 · 2.7.6', license: 'AGPL-3.0-only', url: 'https://github.com/drakkan/sftpgo/tree/v2.7.6', notice: 'https://github.com/drakkan/sftpgo/blob/v2.7.6/NOTICE' },
            { name: 'EasyTier · 2.6.4', license: 'LGPL-3.0-only', url: 'https://github.com/EasyTier/EasyTier/tree/v2.6.4' },
            { name: 'Caddy · 2.11.9', license: 'Apache-2.0', url: 'https://github.com/caddyserver/caddy/tree/v2.11.9' },
            { name: 'rclone · 1.76.0', license: 'MIT', url: 'https://github.com/rclone/rclone/tree/v1.76.0' }
          ].map((item, index) => h('div', { key: item.name, style: { display: 'flex', alignItems: 'center', gap: 10, minHeight: 42, padding: '7px 10px', borderTop: index ? '1px solid ' + line : 0 } },
            h('div', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: 2 } },
              h('span', { style: { color: ink, fontSize: 12 } }, item.name),
              h('span', { style: { color: mute, fontSize: 10.5 } }, item.license)),
            h('a', { href: item.url, target: '_blank', rel: 'noreferrer', style: { color: blue, fontSize: 11, flex: '0 0 auto', textDecoration: 'none' } }, '源码'),
            item.notice ? h('a', { href: item.notice, target: '_blank', rel: 'noreferrer', style: { color: blue, fontSize: 11, flex: '0 0 auto', textDecoration: 'none' } }, 'NOTICE') : null)))))
    const updateRow = (row, index) => {
      const chips = (row.products || []).map((product) => h('span', {
        key: product.label,
        title: product.latest && product.latest !== product.current ? '最新 ' + product.latest : '',
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 5, height: 22, padding: '0 7px',
          borderRadius: 6, background: panel, color: ink, fontSize: 11.5, flex: '0 0 auto'
        }
      },
        h('span', { style: { color: mute } }, product.label),
        h('span', { className: 'tether-num' }, product.current || '—')))
      const action = row.updateAction || (row.running
        ? h('span', {
          title: row.progressText || '更新中', 'aria-label': row.progressText || '更新中',
          className: 'tether-spin',
          style: { display: 'grid', placeItems: 'center', color: blue }
        }, Glyph ? h(Glyph, { name: 'refresh', size: 15 }) : null)
        : row.error
          ? h('button', {
            type: 'button', onClick: () => update && update.onUpdate(row), title: row.error, 'aria-label': '重试',
            className: 'tether-hover',
            style: { width: 28, height: 28, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'transparent', color: danger, cursor: 'pointer' }
          }, Glyph ? h(Glyph, { name: 'refresh', size: 14 }) : '!')
          : row.available && (row.online || row.local)
            ? h('button', {
              type: 'button', onClick: () => update && update.onUpdate(row), title: '更新', 'aria-label': '更新 ' + (row.name || ''),
              className: 'tether-hover',
              style: { width: 28, height: 28, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'transparent', color: sub, cursor: 'pointer' }
            }, Glyph ? h(Glyph, { name: 'download', size: 15 }) : '↓')
            : null)
      return h('div', {
        key: row.key,
        style: {
          display: 'flex', alignItems: 'center', gap: 10, minHeight: 56, padding: '8px 12px',
          borderTop: index ? '1px solid ' + line : 0, background: bg
        }
      },
        h('span', { 'aria-hidden': true, style: { width: 7, height: 7, borderRadius: 999, flex: '0 0 auto', background: row.online ? success : mute } }),
        h('div', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 13, color: ink, fontWeight: 'var(--tether-strong, 500)', flex: '0 0 auto', maxWidth: '42%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.name || '—'),
          chips,
          row.progressText || row.updateReason
            ? h('span', { style: { color: mute, fontSize: 11, flex: '1 0 100%' } }, row.progressText || row.updateReason) : null),
        h('span', { style: { width: 28, flex: '0 0 28px', display: 'grid', placeItems: 'center' } }, action))
    }
    const updateGroup = (key, label, rows) => rows.length
      ? h('div', { key, style: { display: 'grid', gap: 8 } },
        groupTitle(label),
        h('div', { style: { border: '1px solid ' + line, borderRadius: 10, overflow: 'hidden', background: bg } }, rows.map(updateRow)))
      : null
    const updateGroups = []
    if (update && update.local) updateGroups.push(updateGroup('local', '本机', [update.local]))
    const updateDevices = (update && update.devices) || []
    if (updateDevices.length) updateGroups.push(updateGroup('devices', '其他设备', updateDevices))
    const updateSection = h('div', { style: { display: 'grid', gap: 16 } },
      h('div', { style: { display: 'flex', alignItems: 'center', minHeight: 28 } },
        h('strong', { style: { fontSize: 15, color: ink, fontWeight: 'var(--tether-strong, 600)' } }, '更新'),
        h('button', {
          type: 'button', onClick: () => update && update.onRefresh && update.onRefresh(), disabled: !!(update && update.refreshing),
          title: '刷新', 'aria-label': '刷新更新状态', className: 'tether-hover',
          style: { marginLeft: 'auto', width: 28, height: 28, display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'transparent', color: sub, cursor: update && update.refreshing ? 'default' : 'pointer' }
        }, Glyph ? h('span', { className: update && update.refreshing ? 'tether-spin' : '', style: { display: 'grid', placeItems: 'center' } }, h(Glyph, { name: 'refresh', size: 16 })) : '↻')),
      updateGroups.length ? updateGroups : h('div', { style: { fontSize: 12, color: mute } }, '没有已连接的设备'),
      update?.release && h('section', { key: update.release.version, className: 'tether-view-enter', style: { display: 'grid', gap: 8 } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
          groupTitle(update.release.version + ' 更新说明'),
          update.onReadRelease && h('button', {
            type: 'button',
            'aria-label': '查看更新说明',
            'aria-haspopup': 'dialog',
            onClick: () => update.onReadRelease(update.release.version),
            className: 'tether-hover',
            style: { ...secondary, minHeight: 28, padding: '0 8px' }
          }, '查看')),
        h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12.5, lineHeight: 1.65, color: sub, background: panel, padding: 14, borderRadius: 10 } }, update.release.notes)))
    const uninstallSection = h('div', { style: { display: 'grid', gap: 10, maxWidth: 520 } },
      h('div', { style: { fontSize: 14, fontWeight: 600, color: ink } }, '卸载 Tether'),
      h('button', {
        type: 'button', onClick: () => { void openInstalledApps() },
        disabled: uninstallBusy || typeof onOpenInstalledApps !== 'function',
        style: { ...secondary, justifySelf: 'start', opacity: uninstallBusy ? 0.5 : 1, cursor: uninstallBusy ? 'default' : 'pointer' }
      }, uninstallBusy ? '正在打开…' : '系统已安装应用'))
    const teamSectionEntry = (Array.isArray(extraSections) ? extraSections : []).find((item) => item && item.id === 'teams' && typeof item.render === 'function')
    const permissionsSection = h('div', { style: { display: 'grid', gap: 16, minWidth: 0 } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
        h('strong', { style: { fontSize: 15, color: ink, fontWeight: 'var(--tether-strong, 600)' } }, '权限与共享'),
        permissionsDevicePicker),
      typeof renderDevicePermissions === 'function' ? renderDevicePermissions() : null,
      teamSectionEntry ? teamSectionEntry.render() : null)
    const sectionScopes = {
      general: '本机',
      workspace: '本机',
      connection: '私网',
      permissions: '本机 · 账号',
      device: '本机设备',
      update: '全网',
      account: '账号',
      about: '本机'
    }
    const builtIn = [
      { id: 'general', label: '常规与外观', render: () => generalSection },
      { id: 'workspace', label: '工作区与智能体', render: () => workspaceSection },
      { id: 'connection', label: '连接与网络', render: () => connectionSection },
      { id: 'permissions', label: '权限与共享', render: () => permissionsSection },
      { id: 'device', label: '设备与 DSH', render: () => deviceSection },
      { id: 'update', label: '更新', render: () => updateSection },
      { id: 'account', label: '账号', render: () => accountSection },
      { id: 'about', label: '关于', render: () => h('div', { style: { display: 'grid', gap: 20 } },
        aboutSection,
        uninstallAvailable ? h('div', { style: { marginTop: 12, padding: 16, borderRadius: 10, border: '1px solid rgba(180,35,24,0.28)', background: 'rgba(180,35,24,0.04)', display: 'grid', gap: 10, maxWidth: 520 } },
          h('div', { style: { fontSize: 13, fontWeight: 600, color: danger } }, '危险区'),
          uninstallSection) : null) }
    ]
    const sections = builtIn.concat((Array.isArray(extraSections) ? extraSections : [])
      .filter((item) => item && item.id && item.id !== 'teams' && item.label && typeof item.render === 'function'))
    const current = sections.find((item) => item.id === section) || sections[0]
    const nav = h('div', {
      ref: navRef,
      className: 'tether-scroll tether-settings-nav',
      style: narrowLayout
        ? { position: 'relative', flex: '0 0 auto', padding: '8px 12px', background: panel, display: 'flex', flexDirection: 'row', gap: 4, overflowX: 'auto' }
        : { position: 'relative', width: 'var(--settings-rail, 176px)', boxSizing: 'border-box', flex: '0 0 auto', padding: '12px 8px', background: panel, display: 'flex', flexDirection: 'column', gap: 4, overflowY: 'auto' }
    },
      sections.map((item) => h('button', {
        key: item.id, type: 'button', onClick: () => {
          if (detail) setAgentSettings(null)
          if (item.id !== current.id) onSectionChange(item.id)
        },
        className: 'tether-hover',
        'data-nav-item': 'true',
        'aria-current': current.id === item.id ? 'page' : undefined,
        style: {
          position: 'relative', zIndex: 1, height: 32, padding: '0 10px', border: 0, borderRadius: 6, textAlign: 'left', flex: narrowLayout ? '0 0 auto' : undefined, whiteSpace: 'nowrap',
          background: current.id === item.id ? 'var(--dsw-alias-interactive-bg-active, rgba(38,49,72,.10))' : 'transparent',
          color: current.id === item.id ? ink : sub, fontSize: 12.5, fontWeight: current.id === item.id ? 500 : 400, cursor: 'pointer', font: 'inherit'
        }
      }, item.label)))
    return h(React.Fragment, null,
      h('style', null, '.tether-settings-nav[data-sliding="true"] button[aria-current="page"]{background:transparent !important;} .tether-settings-nav .tether-sliding-indicator{z-index:0;border-radius:6px;background:var(--dsw-alias-interactive-bg-active, rgba(38,49,72,.10));}'),
      h(FloatingWindow, {
        title: '设置',
        onClose,
        standalone,
        closeRequested,
        closeResetKey: standalone ? section : undefined,
        windowControls,
        maximizable: false,
        width: 'min(820px, calc(100% - 32px))',
        height: 'min(580px, calc(100% - 32px))',
        ariaLabel: '设置'
      },
        h('div', { ref: layoutRef, style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: narrowLayout ? 'column' : 'row', background: panel } },
          nav,
          detail ? h('div', { key: 'pane:' + detail, className: 'tether-pane-enter', 'data-agent-settings-detail': detail,
            style: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: bg,
              borderTopLeftRadius: narrowLayout ? 0 : 12 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px' } },
              h('button', { type: 'button', autoFocus: true, style: secondary, onClick: returnFromAgentDetail }, '返回'),
              h('strong', { style: { color: ink, fontSize: 14 } }, AGENT_SETTINGS_LABELS[detail]),
              h('span', { style: { marginLeft: 'auto', color: mute, fontSize: 12 } },
                device?.name || terminalPreferencesTarget)),
            h(AgentSettingsPane, { kind: detail, target: terminalPreferencesTarget,
              openAgentSettings, editorPreferences, onEditorPreferences }))
            : h('div', { key: 'pane:' + current.id, className: 'tether-scroll tether-pane-enter', 'data-settings-section': current.id, style: { flex: '1 1 auto', minWidth: 0, overflowY: 'auto', padding: narrowLayout ? '16px' : '20px clamp(16px, 3vw, 24px)', background: bg, borderTopLeftRadius: narrowLayout ? 0 : 12 } },
              h('div', { className: 'tether-settings-content' }, current.render())))),
      h(MotionDialog, { onExited: releaseCropUrl }, cropModal),
      h(MotionDialog, null, nameModal),
      h(MotionDialog, null, passwordModal))
  }
  return { SettingsPanel }
}
