export const DEFAULT_REMOTE_FLAGS = Object.freeze({
  update_notes_modal_enabled: true,
})

export const DEFAULT_RELEASES_URL = 'https://github.com/qi001007/tether-harness/releases/latest'

const RETIRED_REMOTE_FLAGS = new Set(['dsh_surface_bridge_enabled', 'codeg_herdr_enabled'])
const VALID_KINDS = new Set(['banner', 'modal', 'toast'])
const VALID_LEVELS = new Set(['info', 'warning', 'urgent'])

function normalizeServerTime(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

export function parseClientVersion(value) {
  const raw = String(value || '').trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw)
  if (!match) return null
  const pre = match[4] ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : []
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre }
}

export function compareClientVersions(a, b) {
  const pa = parseClientVersion(a)
  const pb = parseClientVersion(b)
  if (!pa && !pb) return 0
  if (!pa) return -1
  if (!pb) return 1
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.pre.length) return -1
    if (i >= pb.pre.length) return 1
    const xa = pa.pre[i]
    const xb = pb.pre[i]
    if (xa === xb) continue
    if (typeof xa === 'number' && typeof xb === 'number') return xa > xb ? 1 : -1
    if (typeof xa === 'number') return -1
    if (typeof xb === 'number') return 1
    return String(xa) > String(xb) ? 1 : -1
  }
  return 0
}

export function safeNoticeActionUrl(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (text.startsWith('#') && !/[\r\n]/.test(text)) return text
  try {
    const parsed = new URL(text)
    if (parsed.protocol === 'https:') return parsed.href
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) return parsed.href
  } catch (_) { /* reject malformed URLs */ }
  return ''
}

export function buildClientBootstrapPath({ app = 'tether', version = '', channel = '', platform = '', deviceId = '' } = {}) {
  const query = new URLSearchParams()
  query.set('app', String(app || 'tether'))
  if (version) query.set('version', String(version))
  if (channel) query.set('channel', String(channel))
  if (platform) query.set('platform', String(platform))
  if (deviceId) query.set('device_id', String(deviceId))
  return `/api/client/bootstrap?${query.toString()}`
}

export function buildClientBootstrapUrl(baseUrl, opts = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '')
  if (!base) return ''
  return `${base}${buildClientBootstrapPath(opts)}`
}

export function isUpdateActionHash(actionUrl) {
  return actionUrl === '#update' || actionUrl === '#open-updates'
}

export function noticeDismissKey(notice) {
  if (!notice || !notice.id) return ''
  return `${notice.id}:${notice.updated_at || notice.created_at || ''}`
}

export function normalizeClientBootstrapPayload(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {}
  const flags = { ...DEFAULT_REMOTE_FLAGS }
  if (raw.flags && typeof raw.flags === 'object' && !Array.isArray(raw.flags)) {
    for (const [k, v] of Object.entries(raw.flags)) {
      if (typeof k === 'string' && k && !RETIRED_REMOTE_FLAGS.has(k)) flags[k] = v
    }
  }
  const notices = (Array.isArray(raw.notices) ? raw.notices : [])
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id)
    .map((item) => ({
      id: String(item.id),
      title: String(item.title || ''),
      body: String(item.body || ''),
      kind: VALID_KINDS.has(item.kind) ? item.kind : 'banner',
      level: VALID_LEVELS.has(item.level) ? item.level : 'info',
      action_label: String(item.action_label || ''),
      action_url: safeNoticeActionUrl(item.action_url),
      dismissible: item.dismissible !== false,
      updated_at: String(item.updated_at || ''),
      created_at: String(item.created_at || ''),
    }))
    .filter((item) => item.title || item.body)
  const releaseMeta = raw.release_meta && typeof raw.release_meta === 'object' ? raw.release_meta : null
  return {
    app_id: typeof raw.app_id === 'string' && raw.app_id ? raw.app_id : 'tether',
    server_time: normalizeServerTime(raw.server_time),
    notices,
    flags,
    release_meta: releaseMeta,
  }
}

export function selectVisibleNotices(notices, dismissedKeys) {
  const dismissed = dismissedKeys instanceof Set
    ? dismissedKeys
    : new Set(Array.isArray(dismissedKeys) ? dismissedKeys : [])
  const banners = []
  const modals = []
  const toasts = []
  for (const notice of notices || []) {
    if (!notice) continue
    const key = noticeDismissKey(notice)
    if (notice.dismissible !== false && key && dismissed.has(key)) continue
    if (notice.kind === 'modal') modals.push(notice)
    else if (notice.kind === 'toast') toasts.push(notice)
    else banners.push(notice)
  }
  return { banners, modals, toasts }
}

export function settingsReleaseNotes(app, meta, installedVersion) {
  const current = String(installedVersion || app?.current_version || '').trim()
  const confirmed = app?.update_available && !app.check_error && !app.stale && !app.from_cache
  const version = String((confirmed && app.latest_version) || current).trim()
  if (!version) return null
  const sameChannel = !app?.channel || !meta?.channel || app.channel === meta.channel
  const matching = sameChannel && version === String(meta?.latest_version || meta?.version || '').trim()
  const installerNotes = confirmed && app.latest_version === version ? String(app.release_notes || '').trim() : ''
  const metaNotes = matching ? String(meta?.release_notes || '').trim() : ''
  const notes = matching && meta?.updated_at ? (metaNotes || installerNotes) : (installerNotes || metaNotes)
  return notes ? { version, notes } : null
}

export function resolveUpdateNotesModalState({
  updateInfo = null,
  releaseMeta = null,
  flags = DEFAULT_REMOTE_FLAGS,
  currentVersion = '',
  skippedVersion = '',
  sessionDismissedVersions = [],
  hostKind = 'app',
  updateError = '',
} = {}) {
  const appUpdate = updateInfo && updateInfo.app ? updateInfo.app : null
  const updateErrorMessage = String(updateError || '').trim()
  const checkFailed = !!((appUpdate && appUpdate.check_error) || updateErrorMessage)
  const hidden = (extra = {}) => ({
    visible: false,
    version: '',
    severity: 'recommended',
    releaseNotes: '',
    highlights: [],
    canSkip: true,
    canDismiss: true,
    appAvailable: false,
    checkFailed,
    downloadUrl: '',
    ...extra,
  })
  if (flags && flags.update_notes_modal_enabled === false) return hidden()
  const activeVersion = String(currentVersion || appUpdate?.current_version || '').trim()
  const appVersion = String(appUpdate?.latest_version || '').trim()
  const metaVersion = String(releaseMeta?.latest_version || releaseMeta?.version || '').trim()
  const metaChannelMatches = !appUpdate?.channel || !releaseMeta?.channel || appUpdate.channel === releaseMeta.channel
  const installerConfirmed = appUpdate?.update_available === true && !checkFailed && !appUpdate.stale
    && !appUpdate.from_cache && !!appVersion && (!activeVersion || compareClientVersions(appVersion, activeVersion) > 0)
  const metaNewer = !!(metaChannelMatches && metaVersion && activeVersion && compareClientVersions(metaVersion, activeVersion) > 0)
  if (!installerConfirmed && !metaNewer) return hidden()
  const candidateVersion = metaNewer ? metaVersion : appVersion
  const metaDetails = metaChannelMatches && metaVersion === candidateVersion ? releaseMeta : null
  const appAvailable = !!(installerConfirmed && appVersion === candidateVersion)
  const installerDetails = appAvailable ? appUpdate : null
  const officialOverride = !!metaDetails?.updated_at
  const severityRaw = officialOverride
    ? (metaDetails.severity || 'recommended')
    : (installerDetails?.severity || metaDetails?.severity || 'recommended')
  const minSupported = officialOverride
    ? (metaDetails.min_supported_version || '')
    : (installerDetails?.min_supported_version || metaDetails?.min_supported_version || '')
  const belowMinSupported = !!(minSupported && activeVersion && compareClientVersions(activeVersion, minSupported) < 0)
  const severity = (severityRaw === 'required' || belowMinSupported) ? 'required' : 'recommended'
  const releaseNotes = officialOverride
    ? String(metaDetails.release_notes || '').trim()
    : (String(installerDetails?.release_notes || '').trim() || String(metaDetails?.release_notes || '').trim())
  const highlightsRaw = officialOverride
    ? metaDetails.highlights
    : (installerDetails?.highlights?.length ? installerDetails.highlights : metaDetails?.highlights)
  const highlights = Array.isArray(highlightsRaw) ? highlightsRaw.map((x) => String(x || '').trim()).filter(Boolean) : []
  if (!releaseNotes && highlights.length === 0 && severity !== 'required') {
    return hidden({ version: candidateVersion, severity, appAvailable })
  }
  // Only a local installer that confirmed the exact announced version on the same
  // channel may lock the UI. Web/DSH hosts and unconfirmed packages stay escapable.
  const lockRequired = hostKind === 'app' && severity === 'required' && appAvailable
  const canSkip = !lockRequired
  const canDismiss = !lockRequired
  const state = {
    visible: hostKind === 'app' || hostKind === 'web' || hostKind === 'dsh',
    version: candidateVersion,
    severity,
    releaseNotes,
    highlights,
    canSkip,
    canDismiss,
    appAvailable,
    checkFailed,
    downloadUrl: safeNoticeActionUrl(metaDetails?.download_url || metaDetails?.downloadUrl),
  }
  if (canSkip && skippedVersion && skippedVersion === candidateVersion) {
    return { ...state, visible: false }
  }
  if (canDismiss && sessionDismissedVersions.includes(candidateVersion)) {
    return { ...state, visible: false }
  }
  return state
}

export function createClientNoticesComponents(React, { C, Glyph, ModalDialog, DIALOG_TOKENS }) {
  const h = React.createElement

  function levelPalette(level) {
    if (level === 'urgent') {
      return {
        accent: C.red,
        bg: 'color-mix(in srgb, ' + C.red + ' 10%, ' + C.panel + ')',
        border: 'color-mix(in srgb, ' + C.red + ' 28%, ' + C.line + ')',
        badge: '紧急通知'
      }
    }
    if (level === 'warning') {
      return {
        accent: C.amber,
        bg: 'color-mix(in srgb, ' + C.amber + ' 10%, ' + C.panel + ')',
        border: 'color-mix(in srgb, ' + C.amber + ' 28%, ' + C.line + ')',
        badge: '提示'
      }
    }
    return {
      accent: C.blue,
      bg: 'color-mix(in srgb, ' + C.blue + ' 8%, ' + C.panel + ')',
      border: 'color-mix(in srgb, ' + C.blue + ' 24%, ' + C.line + ')',
      badge: '公告'
    }
  }

  function renderLines(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  }

  function NoticeBannerBar({ notice, onDismiss, onAction }) {
    if (!notice) return null
    const pal = levelPalette(notice.level)
    return h('div', {
      role: 'region',
      'aria-label': notice.title || '系统公告',
      style: {
        display: 'flex', alignItems: 'center', gap: 10, minHeight: 34, padding: '6px 12px',
        background: pal.bg, borderBottom: '1px solid ' + pal.border, color: C.ink, fontSize: 12.5,
        flex: '0 0 auto'
      }
    },
      h('span', {
        style: {
          padding: '1px 7px', borderRadius: 999, fontSize: 11, fontWeight: 600, flex: '0 0 auto',
          color: pal.accent, background: 'color-mix(in srgb, ' + pal.accent + ' 14%, transparent)'
        }
      }, pal.badge),
      notice.title ? h('strong', { style: { fontWeight: 600, flex: '0 0 auto' } }, notice.title) : null,
      notice.body ? h('span', {
        title: notice.body,
        style: { color: C.sub, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
      }, notice.body.replace(/\r?\n+/g, ' · ')) : h('span', { style: { flex: '1 1 auto' } }),
      notice.action_label && notice.action_url ? h('button', {
        type: 'button',
        className: 'tether-hover tether-press',
        onClick: () => { if (typeof onAction === 'function') onAction(notice.action_url, notice) },
        style: {
          height: 24, padding: '0 10px', border: 0, borderRadius: 6, cursor: 'pointer',
          background: pal.accent, color: '#fff', fontSize: 12, fontWeight: 500, flex: '0 0 auto'
        }
      }, notice.action_label) : null,
      notice.dismissible !== false ? h('button', {
        type: 'button',
        'aria-label': '关闭公告',
        title: '关闭',
        className: 'tether-hover',
        onClick: () => { if (typeof onDismiss === 'function') onDismiss(notice) },
        style: {
          width: 24, height: 24, padding: 0, border: 0, borderRadius: 6, background: 'transparent',
          color: C.mute, display: 'inline-grid', placeItems: 'center', cursor: 'pointer', flex: '0 0 auto'
        }
      }, h(Glyph, { name: 'close', size: 13 })) : null
    )
  }

  function ServerNoticeModal({ notice, onDismiss, onAction }) {
    if (!notice) return null
    const pal = levelPalette(notice.level)
    const lines = renderLines(notice.body)
    const hasAction = !!(notice.action_label && notice.action_url)
    // A locked notice without any action would have no way out; keep an
    // explicit acknowledge button so the UI can never be stranded.
    const acknowledgeOnly = notice.dismissible === false && !hasAction
    return h(ModalDialog, {
      open: !!notice,
      onClose: notice.dismissible !== false ? () => { if (typeof onDismiss === 'function') onDismiss(notice) } : undefined,
      closeOnBackdrop: notice.dismissible !== false,
      closeOnEscape: notice.dismissible !== false,
      label: notice.title || '系统公告',
      width: 'min(440px, calc(100vw - 32px))'
    },
      h('div', { style: { display: 'grid', gap: 12, padding: 20, textAlign: 'left' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', {
            style: {
              padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 600,
              color: pal.accent, background: 'color-mix(in srgb, ' + pal.accent + ' 14%, transparent)'
            }
          }, pal.badge),
          h('div', { style: { fontSize: 15.5, fontWeight: 600, color: C.ink, flex: '1 1 auto' } }, notice.title || '通知')),
        lines.length ? h('div', { style: { display: 'grid', gap: 6, color: C.sub, fontSize: 13, lineHeight: 1.6 } },
          lines.map((line, idx) => h('div', { key: idx }, line.replace(/^[-*]\s+/, '• ')))) : null,
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
          (notice.dismissible !== false || acknowledgeOnly) ? h('button', {
            type: 'button',
            className: 'tether-hover',
            onClick: () => { if (typeof onDismiss === 'function') onDismiss(notice) },
            style: {
              height: 32, padding: '0 14px', borderRadius: DIALOG_TOKENS.controlRadius,
              border: '1px solid ' + C.line, background: C.bg, color: C.sub, fontSize: 12.5, cursor: 'pointer'
            }
          }, '知道了') : null,
          notice.action_label && notice.action_url ? h('button', {
            type: 'button',
            className: 'tether-hover tether-press',
            onClick: () => { if (typeof onAction === 'function') onAction(notice.action_url, notice) },
            style: {
              height: 32, padding: '0 14px', borderRadius: DIALOG_TOKENS.controlRadius,
              border: 0, background: pal.accent, color: '#fff', fontSize: 12.5, fontWeight: 500, cursor: 'pointer'
            }
          }, notice.action_label) : null)
      )
    )
  }

  function ReleaseNotesUpdateModal({ modal, onUpdateNow, onLater, onSkip, onOpenDownload }) {
    if (!modal || !modal.visible) return null
    const required = modal.severity === 'required'
    const items = modal.highlights && modal.highlights.length
      ? modal.highlights
      : renderLines(modal.releaseNotes)
    // Without a confirmed installable package the in-app updater would dead-end;
    // offer the official download page and keep the dismiss exit available.
    const offerDownload = modal.appAvailable === false || modal.checkFailed === true
    const downloadUrl = modal.downloadUrl || DEFAULT_RELEASES_URL
    const openDownload = () => {
      if (typeof onOpenDownload === 'function') onOpenDownload(downloadUrl)
      else if (typeof window !== 'undefined' && typeof window.open === 'function') window.open(downloadUrl, '_blank', 'noopener,noreferrer')
    }
    return h(ModalDialog, {
      open: !!modal.visible,
      onClose: modal.canDismiss ? onLater : undefined,
      closeOnBackdrop: !!modal.canDismiss,
      closeOnEscape: !!modal.canDismiss,
      label: '发现新版本 ' + (modal.version || ''),
      width: 'min(460px, calc(100vw - 32px))'
    },
      h('div', { style: { display: 'grid', gap: 14, padding: 20, textAlign: 'left' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', {
            style: {
              padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 600,
              color: required ? C.red : C.blue,
              background: 'color-mix(in srgb, ' + (required ? C.red : C.blue) + ' 14%, transparent)'
            }
          }, required ? '重要更新' : '新版本可用'),
          h('div', { style: { fontSize: 16, fontWeight: 600, color: C.ink } },
            'Tether ' + (modal.version || ''))),
        items.length ? h('div', {
          style: {
            display: 'grid', gap: 6, maxHeight: 220, overflowY: 'auto', padding: '10px 12px',
            borderRadius: 10, background: 'color-mix(in srgb, ' + C.soft + ' 70%, transparent)',
            border: '1px solid ' + C.line, color: C.sub, fontSize: 12.5, lineHeight: 1.6
          }
        }, items.map((line, idx) => h('div', { key: idx }, '• ' + line.replace(/^[-*•]\s+/, '')))) : h('div', {
          style: { color: C.sub, fontSize: 13, lineHeight: 1.6 }
        }, '发现新版本，建议立即更新以获得最新修复与稳定性改进。'),
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 2 } },
          modal.canSkip ? h('button', {
            type: 'button',
            className: 'tether-hover',
            onClick: () => { if (typeof onSkip === 'function') onSkip(modal.version) },
            style: {
              marginRight: 'auto', height: 32, padding: '0 10px', border: 0, borderRadius: DIALOG_TOKENS.controlRadius,
              background: 'transparent', color: C.mute, fontSize: 12, cursor: 'pointer'
            }
          }, '跳过此版本') : null,
          modal.canDismiss ? h('button', {
            type: 'button',
            className: 'tether-hover',
            onClick: () => { if (typeof onLater === 'function') onLater(modal.version) },
            style: {
              height: 32, padding: '0 14px', borderRadius: DIALOG_TOKENS.controlRadius,
              border: '1px solid ' + C.line, background: C.bg, color: C.sub, fontSize: 12.5, cursor: 'pointer'
            }
          }, '稍后提醒') : null,
          offerDownload ? h('button', {
            type: 'button',
            className: 'tether-hover tether-press',
            onClick: openDownload,
            style: {
              height: 32, padding: '0 16px', borderRadius: DIALOG_TOKENS.controlRadius,
              border: 0, background: C.primary, color: C.onPrimary, fontSize: 12.5, fontWeight: 500, cursor: 'pointer'
            }
          }, '前往官网下载') : h('button', {
            type: 'button',
            className: 'tether-hover tether-press',
            onClick: () => { if (typeof onUpdateNow === 'function') onUpdateNow(modal.version) },
            style: {
              height: 32, padding: '0 16px', borderRadius: DIALOG_TOKENS.controlRadius,
              border: 0, background: C.primary, color: C.onPrimary, fontSize: 12.5, fontWeight: 500, cursor: 'pointer'
            }
          }, '立即更新'))
      )
    )
  }

  function PublishedReleaseNotesModal({ release, open, onClose }) {
    if (!release) return null
    const title = release.version + ' 更新说明'
    return h(ModalDialog, { open, onClose, label: title, width: 'min(460px, calc(100vw - 32px))' },
      h('div', { style: { display: 'grid', gap: 12, padding: 24, textAlign: 'left' } },
        h('strong', { style: { fontSize: 16, fontWeight: 600, color: C.ink } }, title),
        h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13, lineHeight: 1.65, color: C.sub } }, release.notes),
        h('button', {
          type: 'button',
          className: 'tether-hover',
          onClick: onClose,
          style: {
            justifySelf: 'end', height: 32, padding: '0 16px', borderRadius: DIALOG_TOKENS.controlRadius,
            border: '1px solid ' + C.line, background: C.bg, color: C.sub, cursor: 'pointer'
          }
        }, '关闭')
      ))
  }

  function NoticeToastCard({ notice, onDismiss, onAction }) {
    if (!notice) return null
    const pal = levelPalette(notice.level)
    const lines = renderLines(notice.body)
    return h('div', {
      role: 'status',
      'aria-label': notice.title || '系统提示',
      style: {
        position: 'fixed', right: 16, bottom: 16, zIndex: 75,
        width: 'min(360px, calc(100vw - 32px))',
        background: 'color-mix(in srgb, ' + C.panel + ' 76%, transparent)',
        backdropFilter: 'blur(22px) saturate(165%)',
        WebkitBackdropFilter: 'blur(22px) saturate(165%)',
        border: '1px solid ' + pal.border,
        borderRadius: DIALOG_TOKENS.radius,
        boxShadow: C.shadow,
        padding: '12px 14px',
        textAlign: 'left',
        display: 'grid',
        gap: 8
      }
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('span', {
          style: {
            padding: '1px 7px', borderRadius: 999, fontSize: 11, fontWeight: 600, flex: '0 0 auto',
            color: pal.accent, background: 'color-mix(in srgb, ' + pal.accent + ' 14%, transparent)'
          }
        }, pal.badge),
        h('strong', { style: { fontSize: 13.5, fontWeight: 600, color: C.ink, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, notice.title || '通知'),
        notice.dismissible !== false ? h('button', {
          type: 'button',
          'aria-label': '关闭提示',
          title: '关闭',
          className: 'tether-hover',
          onClick: () => { if (typeof onDismiss === 'function') onDismiss(notice) },
          style: {
            width: 22, height: 22, padding: 0, border: 0, borderRadius: 6, background: 'transparent',
            color: C.mute, display: 'inline-grid', placeItems: 'center', cursor: 'pointer', flex: '0 0 auto'
          }
        }, h(Glyph, { name: 'close', size: 12 })) : null
      ),
      lines.length ? h('div', { style: { color: C.sub, fontSize: 12.5, lineHeight: 1.55, display: 'grid', gap: 4 } },
        lines.map((line, idx) => h('div', { key: idx }, line))) : null,
      notice.action_label && notice.action_url ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 2 } },
        h('button', {
          type: 'button',
          className: 'tether-hover tether-press',
          onClick: () => { if (typeof onAction === 'function') onAction(notice.action_url, notice) },
          style: {
            height: 26, padding: '0 10px', border: 0, borderRadius: DIALOG_TOKENS.controlRadius,
            background: pal.accent, color: '#fff', fontSize: 12, fontWeight: 500, cursor: 'pointer'
          }
        }, notice.action_label)
      ) : null
    )
  }

  return { NoticeBannerBar, NoticeToastCard, ServerNoticeModal, ReleaseNotesUpdateModal, PublishedReleaseNotesModal }
}
