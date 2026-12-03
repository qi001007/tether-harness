import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_REMOTE_FLAGS,
  buildClientBootstrapPath,
  buildClientBootstrapUrl,
  compareClientVersions,
  createClientNoticesComponents,
  isUpdateActionHash,
  normalizeClientBootstrapPayload,
  noticeDismissKey,
  resolveUpdateNotesModalState,
  settingsReleaseNotes,
  safeNoticeActionUrl,
  selectVisibleNotices,
} from '../packages/tether-ui/src/client-notices.js'

test('settings keeps matching release notes after install and excludes stale or cross-channel updates', () => {
  const meta = { channel: 'stable', latest_version: '1.0.1', release_notes: '  节点更新  ' }
  const app = { channel: 'stable', current_version: '1.0.0', latest_version: '1.0.1', update_available: true }
  const expected = { version: '1.0.1', notes: '节点更新' }
  assert.deepEqual(settingsReleaseNotes(app, meta), expected)
  assert.deepEqual(settingsReleaseNotes(null, meta, '1.0.1'), expected)
  assert.equal(settingsReleaseNotes({ ...app, from_cache: true }, meta), null)
  assert.equal(settingsReleaseNotes({ ...app, channel: 'beta' }, meta), null)
  assert.equal(settingsReleaseNotes(app, { ...meta, latest_version: '1.0.2' }), null)
  assert.deepEqual(settingsReleaseNotes({ ...app, release_notes: '安装包说明' }, null), { version: '1.0.1', notes: '安装包说明' })
})

test('compareClientVersions orders releases and prereleases accurately', () => {
  assert.equal(compareClientVersions('0.5.19', '0.5.18'), 1)
  assert.equal(compareClientVersions('0.5.18', '0.5.18'), 0)
  assert.equal(compareClientVersions('0.5.18-rc.2', '0.5.18-rc.1'), 1)
  assert.equal(compareClientVersions('0.5.18', '0.5.18-rc.9'), 1)
  assert.equal(compareClientVersions('0.2.2-rc.5', '0.2.1-rc.5'), 1)
})

test('safeNoticeActionUrl allows https, loopback http, and hash actions while blocking XSS', () => {
  assert.equal(safeNoticeActionUrl('#update'), '#update')
  assert.equal(safeNoticeActionUrl('https://8-220-198-26.sslip.io/notes'), 'https://8-220-198-26.sslip.io/notes')
  assert.equal(safeNoticeActionUrl('http://127.0.0.1:18894/help'), 'http://127.0.0.1:18894/help')
  assert.equal(safeNoticeActionUrl('javascript:alert(1)'), '')
  assert.equal(safeNoticeActionUrl('data:text/html,boom'), '')
})

test('normalizeClientBootstrapPayload keeps only active flags, drops retired switches, and normalizes server time', () => {
  const empty = normalizeClientBootstrapPayload(null)
  assert.equal(empty.app_id, 'tether')
  assert.deepEqual(DEFAULT_REMOTE_FLAGS, { update_notes_modal_enabled: true })
  assert.deepEqual(empty.flags, DEFAULT_REMOTE_FLAGS)
  assert.deepEqual(empty.notices, [])
  assert.equal(empty.server_time, '')

  const custom = normalizeClientBootstrapPayload({
    app_id: 'tether',
    server_time: 1700000000,
    flags: {
      dsh_surface_bridge_enabled: false,
      codeg_herdr_enabled: false,
      update_notes_modal_enabled: false,
      rollout_hint: 'b',
    },
    notices: [
      { id: 'n1', title: 'DSH 更新提示', body: '0.2.2 适配中', kind: 'banner', level: 'warning', action_label: '查看', action_url: 'javascript:evil()', updated_at: 't1' },
      { id: 'n2', title: '', body: '', kind: 'modal' }
    ]
  })
  assert.equal(custom.flags.dsh_surface_bridge_enabled, undefined)
  assert.equal(custom.flags.codeg_herdr_enabled, undefined)
  assert.equal(custom.flags.update_notes_modal_enabled, false)
  assert.equal(custom.flags.rollout_hint, 'b')
  assert.equal(custom.server_time, '1700000000')
  assert.equal(custom.notices.length, 1)
  assert.equal(custom.notices[0].action_url, '')

  assert.equal(normalizeClientBootstrapPayload({ server_time: ' 2026-12-02T00:00:00Z ' }).server_time, '2026-12-02T00:00:00Z')
  assert.equal(normalizeClientBootstrapPayload({ server_time: { bad: true } }).server_time, '')
  assert.equal(normalizeClientBootstrapPayload({ server_time: NaN }).server_time, '')
})

test('selectVisibleNotices honors id+updated_at dismissal while preserving non-dismissible notices', () => {
  const n1 = { id: 'n1', title: 'A', body: 'B', kind: 'banner', dismissible: true, updated_at: '2026-12-01' }
  const n2 = { id: 'n2', title: 'Force', body: 'Msg', kind: 'modal', dismissible: false, updated_at: '2026-12-01' }
  const dismissed = new Set([noticeDismissKey(n1), noticeDismissKey(n2)])
  const vis = selectVisibleNotices([n1, n2], dismissed)
  assert.equal(vis.banners.length, 0)
  assert.equal(vis.modals.length, 1)

  const edited = { ...n1, updated_at: '2026-12-02' }
  const visEdited = selectVisibleNotices([edited], dismissed)
  assert.equal(visEdited.banners.length, 1)
})

test('resolveUpdateNotesModalState respects remote kill-switch, skip version, and required updates', () => {
  const base = {
    updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: true } },
    releaseMeta: { latest_version: '0.5.19', highlights: ['修复 DSH 0.2.2', '玻璃弹窗统一'], severity: 'recommended' },
    currentVersion: '0.5.18',
    hostKind: 'app',
  }
  const shown = resolveUpdateNotesModalState(base)
  assert.equal(shown.visible, true)
  assert.equal(shown.canSkip, true)
  assert.deepEqual(shown.highlights, ['修复 DSH 0.2.2', '玻璃弹窗统一'])

  const skipped = resolveUpdateNotesModalState({ ...base, skippedVersion: '0.5.19' })
  assert.equal(skipped.visible, false)

  const disabledFlag = resolveUpdateNotesModalState({ ...base, flags: { ...DEFAULT_REMOTE_FLAGS, update_notes_modal_enabled: false } })
  assert.equal(disabledFlag.visible, false)

  const required = resolveUpdateNotesModalState({
    ...base,
    skippedVersion: '0.5.19',
    sessionDismissedVersion: '0.5.19',
    releaseMeta: { latest_version: '0.5.19', highlights: ['紧急安全修复'], severity: 'required' },
  })
  assert.equal(required.visible, true)
  assert.equal(required.canSkip, false)
  assert.equal(required.canDismiss, false)

  assert.equal(
    buildClientBootstrapUrl('https://8-220-198-26.sslip.io/', { app: 'tether', version: '0.5.18', channel: 'preview', platform: 'win32' }),
    'https://8-220-198-26.sslip.io/api/client/bootstrap?app=tether&version=0.5.18&channel=preview&platform=win32'
  )
  assert.equal(
    buildClientBootstrapPath({ app: 'tether', version: '0.5.18', channel: 'preview', platform: 'win32' }),
    '/api/client/bootstrap?app=tether&version=0.5.18&channel=preview&platform=win32'
  )
  assert.equal(isUpdateActionHash('#update'), true)
  assert.equal(isUpdateActionHash('#open-updates'), true)
  assert.equal(isUpdateActionHash('#settings'), false)
})

test('resolveUpdateNotesModalState never locks web or dsh hosts behind a required update', () => {
  const base = {
    updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: true, channel: 'stable' } },
    releaseMeta: { latest_version: '0.5.19', highlights: ['紧急安全修复'], severity: 'required', channel: 'stable' },
    currentVersion: '0.5.18',
  }
  for (const hostKind of ['web', 'dsh']) {
    const state = resolveUpdateNotesModalState({ ...base, hostKind })
    assert.equal(state.visible, true, hostKind)
    assert.equal(state.severity, 'required', hostKind)
    assert.equal(state.canSkip, true, hostKind)
    assert.equal(state.canDismiss, true, hostKind)
  }
})

test('resolveUpdateNotesModalState degrades an app required update when no installable package is confirmed', () => {
  const releaseMeta = { latest_version: '0.5.19', highlights: ['紧急安全修复'], severity: 'required', channel: 'stable' }
  const currentVersion = '0.5.18'
  const cases = [
    { name: 'not available', updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: false } } },
    { name: 'check error', updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: true, check_error: 'hub unreachable' } } },
    { name: 'version mismatch', updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: true, channel: 'stable' } }, releaseMeta: { ...releaseMeta, latest_version: '0.5.20' } },
    { name: 'channel mismatch', updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: true, channel: 'preview' } } },
  ]
  for (const item of cases) {
    const state = resolveUpdateNotesModalState({
      updateInfo: item.updateInfo,
      releaseMeta: item.releaseMeta || releaseMeta,
      currentVersion,
      hostKind: 'app',
    })
    assert.equal(state.visible, true, item.name)
    assert.equal(state.canSkip, true, item.name)
    assert.equal(state.canDismiss, true, item.name)
  }
})

test('resolveUpdateNotesModalState only locks an app required update when the installer confirms the same version and channel', () => {
  const state = resolveUpdateNotesModalState({
    updateInfo: { app: { current_version: '0.5.18', latest_version: '0.5.19', update_available: true, channel: 'stable' } },
    releaseMeta: { latest_version: '0.5.19', highlights: ['紧急安全修复'], severity: 'required', channel: 'stable' },
    currentVersion: '0.5.18',
    hostKind: 'app',
  })
  assert.equal(state.visible, true)
  assert.equal(state.canSkip, false)
  assert.equal(state.canDismiss, false)
})

function collectButtons(vnode, out = []) {
  if (vnode == null || vnode === false) return out
  if (Array.isArray(vnode)) {
    for (const child of vnode) collectButtons(child, out)
    return out
  }
  if (typeof vnode !== 'object' || !vnode.props) return out
  if (vnode.type === 'button') out.push(vnode)
  const children = vnode.props.children
  if (Array.isArray(children)) for (const child of children) collectButtons(child, out)
  else collectButtons(children, out)
  return out
}

function flattenVNodeText(vnode) {
  if (vnode == null || vnode === false) return ''
  if (typeof vnode === 'string' || typeof vnode === 'number') return String(vnode)
  if (Array.isArray(vnode)) return vnode.map(flattenVNodeText).join('')
  if (typeof vnode === 'object' && vnode.props) return flattenVNodeText(vnode.props.children)
  return ''
}

test('ServerNoticeModal still offers a confirmation exit for a non-dismissible notice with no action', () => {
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } })
  }
  const { ServerNoticeModal } = createClientNoticesComponents(fakeReact, {
    C: { ink: '#101828', sub: '#475467', mute: '#667085', line: '#e5e7eb', panel: '#ffffff', bg: '#ffffff', red: '#b42318', amber: '#b45309', blue: '#1570ef', primary: '#101828', onPrimary: '#ffffff', shadow: '0 8px 24px rgba(0,0,0,0.12)' },
    Glyph: ({ name }) => fakeReact.createElement('span', null, name),
    ModalDialog: ({ children }) => fakeReact.createElement('div', null, children),
    DIALOG_TOKENS: { radius: 14, controlRadius: 8 },
  })
  let dismissed = 0
  const vnode = ServerNoticeModal({
    notice: { id: 'm1', title: '维护通知', body: '今晚维护', kind: 'modal', level: 'urgent', dismissible: false, action_label: '', action_url: '' },
    onDismiss: () => { dismissed += 1 },
    onAction: () => {},
  })
  const acknowledge = collectButtons(vnode).find((button) => flattenVNodeText(button).includes('知道了'))
  assert.ok(acknowledge, 'expected an acknowledge button for the locked notice')
  acknowledge.props.onClick()
  assert.equal(dismissed, 1)
})

test('selectVisibleNotices filters toasts and NoticeToastCard renders liquid-glass card', () => {
  const t1 = { id: 't1', title: '热更提醒', body: '服务端刚完成切换', kind: 'toast', level: 'info', action_label: '更新', action_url: '#open-updates', dismissible: true, updated_at: '2026-12-02' }
  const t2 = { id: 't2', title: '次要提醒', body: '已关闭过的提示', kind: 'toast', level: 'warning', dismissible: true, updated_at: '2026-12-02' }
  const dismissed = new Set([noticeDismissKey(t2)])
  const vis = selectVisibleNotices([t1, t2], dismissed)
  assert.equal(vis.toasts.length, 1)
  assert.equal(vis.toasts[0].id, 't1')

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } })
  }
  const { NoticeToastCard } = createClientNoticesComponents(fakeReact, {
    C: { ink: '#101828', sub: '#475467', mute: '#667085', line: '#e5e7eb', panel: '#ffffff', bg: '#ffffff', red: '#b42318', amber: '#b45309', blue: '#1570ef', primary: '#101828', onPrimary: '#ffffff', shadow: '0 8px 24px rgba(0,0,0,0.12)' },
    Glyph: ({ name }) => fakeReact.createElement('span', null, name),
    ModalDialog: ({ children }) => fakeReact.createElement('div', null, children),
    DIALOG_TOKENS: { radius: 14, controlRadius: 8 },
  })
  assert.equal(typeof NoticeToastCard, 'function')
  const vnode = NoticeToastCard({ notice: vis.toasts[0], onDismiss: () => {}, onAction: () => {} })
  assert.ok(vnode)
  assert.equal(vnode.props.role, 'status')
  assert.equal(vnode.props['aria-label'], '热更提醒')
  assert.ok(String(vnode.props.style.backdropFilter || '').includes('blur('))
})
