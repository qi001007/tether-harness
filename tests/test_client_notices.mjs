import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettingsPanel } from '../packages/tether-ui/src/settings-panel.js'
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
  assert.deepEqual(settingsReleaseNotes({ ...app, release_notes: '安装包旧说明' }, {
    ...meta, release_notes: '管理台新说明', updated_at: '2026-12-13T10:00:00Z'
  }), { version: '1.0.1', notes: '管理台新说明' })
  assert.deepEqual(settingsReleaseNotes({ ...app, release_notes: '安装包说明' }, {
    ...meta, channel: 'preview', release_notes: '其它渠道说明', updated_at: '2026-12-13T10:00:00Z'
  }), { version: '1.0.1', notes: '安装包说明' })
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
    sessionDismissedVersions: ['0.5.19'],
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
    assert.equal(state.visible, item.name !== 'channel mismatch', item.name)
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

test('the installed release does not notify, and opening the next release in settings dismisses the same automatic reminder', () => {
  const base = { currentVersion: '1.0.1', hostKind: 'app' }
  const releaseMeta = { latest_version: '1.0.2', channel: 'stable', release_notes: '修复更新提示' }
  const installed = {
    ...releaseMeta, latest_version: '1.0.1', updated_at: '2026-12-13T10:00:00Z',
    severity: 'required', min_supported_version: '2.0.0'
  }
  assert.equal(resolveUpdateNotesModalState({ ...base, releaseMeta: installed }).visible, false)
  assert.equal(resolveUpdateNotesModalState({ ...base, releaseMeta }).visible, true)
  assert.equal(resolveUpdateNotesModalState({ ...base, releaseMeta, sessionDismissedVersions: ['1.0.2', '1.0.1'] }).visible, false)
  assert.equal(resolveUpdateNotesModalState({ ...base, releaseMeta, sessionDismissedVersions: ['1.0.1'] }).visible, true)
  assert.deepEqual(settingsReleaseNotes(null, installed, base.currentVersion), { version: '1.0.1', notes: installed.release_notes })
})

test('the notification displays the announced version and only offers the matching installer', () => {
  const app = { current_version: '1.0.1', latest_version: '1.0.2', update_available: true, channel: 'stable', release_notes: '1.0.2 说明' }
  const releaseMeta = { latest_version: '1.0.3', channel: 'stable', release_notes: '1.0.3 说明', download_url: 'https://example.com/releases/1.0.3' }
  const base = { updateInfo: { app }, releaseMeta }
  const announced = resolveUpdateNotesModalState(base)
  assert.equal(announced.version, '1.0.3')
  assert.equal(announced.releaseNotes, '1.0.3 说明')
  assert.equal(announced.appAvailable, false)
  assert.equal(announced.downloadUrl, releaseMeta.download_url)
  const confirmed = resolveUpdateNotesModalState({ ...base, releaseMeta: { ...releaseMeta, latest_version: '1.0.1' } })
  assert.equal(confirmed.version, '1.0.2')
  assert.equal(confirmed.releaseNotes, '1.0.2 说明')
  assert.equal(confirmed.appAvailable, true)
  assert.equal(confirmed.downloadUrl, '')
})

test('a same-version same-channel management override wins without changing installability', () => {
  const state = resolveUpdateNotesModalState({
    updateInfo: { app: {
      current_version: '1.0.1', latest_version: '1.0.2', update_available: true,
      channel: 'stable', release_notes: '安装器旧说明', severity: 'required',
      min_supported_version: '1.0.2', highlights: ['旧策略']
    } },
    releaseMeta: {
      latest_version: '1.0.2', channel: 'stable', updated_at: '2026-12-13T10:00:00Z',
      release_notes: '管理台正式说明', severity: 'recommended',
      min_supported_version: '', highlights: ['新策略']
    },
    currentVersion: '1.0.1', hostKind: 'app'
  })
  assert.equal(state.visible, true)
  assert.equal(state.releaseNotes, '管理台正式说明')
  assert.deepEqual(state.highlights, ['新策略'])
  assert.equal(state.severity, 'recommended')
  assert.equal(state.appAvailable, true)
  assert.equal(state.canSkip, true)
})

test('cross-channel management metadata cannot replace notes or force an update', () => {
  const state = resolveUpdateNotesModalState({
    updateInfo: { app: {
      current_version: '1.0.1', latest_version: '1.0.2', update_available: true,
      channel: 'stable', release_notes: '稳定版安装说明', severity: 'recommended'
    } },
    releaseMeta: {
      latest_version: '1.0.2', channel: 'preview', updated_at: '2026-12-13T10:00:00Z',
      release_notes: '预览版说明', severity: 'required', min_supported_version: '9.0.0'
    },
    currentVersion: '1.0.1', hostKind: 'app'
  })
  assert.equal(state.visible, true)
  assert.equal(state.releaseNotes, '稳定版安装说明')
  assert.equal(state.severity, 'recommended')
  assert.equal(state.canSkip, true)
  assert.equal(state.appAvailable, true)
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

test('settings can open published notes for the installed release without an update action', () => {
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useCallback: (callback) => callback,
    useEffect: () => {},
    useRef: (value) => ({ current: value })
  }
  const release = { version: '1.0.1', notes: '已发布的完整说明\n下一行' }
  const { SettingsPanel } = createSettingsPanel(React)
  let openedVersion
  const settings = SettingsPanel({
    open: true,
    section: 'update',
    standalone: true,
    update: { release, onReadRelease: (version) => { openedVersion = version } }
  })
  assert.match(flattenVNodeText(settings), /已发布的完整说明\n下一行/)
  collectButtons(settings).find((button) => button.props['aria-label'] === '查看更新说明').props.onClick()
  assert.equal(openedVersion, release.version)
  const { PublishedReleaseNotesModal } = createClientNoticesComponents(React, {
    C: {}, ModalDialog: function ModalDialog() {}, DIALOG_TOKENS: { controlRadius: 6 }
  })
  let dismissed = false
  const dialog = PublishedReleaseNotesModal({
    release,
    open: true,
    onClose: () => { dismissed = true }
  })
  assert.equal(dialog.props.label, '1.0.1 更新说明')
  assert.equal(dialog.props.open, true)
  assert.match(flattenVNodeText(dialog), /已发布的完整说明\n下一行/)
  const buttons = collectButtons(dialog)
  assert.deepEqual(buttons.map(flattenVNodeText), ['关闭'])
  buttons[0].props.onClick()
  assert.equal(dismissed, true)
})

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
