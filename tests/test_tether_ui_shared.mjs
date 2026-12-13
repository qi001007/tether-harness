import assert from 'node:assert/strict'
import {
  authRetryDelayMs,
  createTetherPanel,
  deviceAfterLocalIdentity,
  hubUnavailableLocalState
} from '../packages/tether-ui/src/app.js'
import { networkNodeMode, stepNetworkSprings } from '../packages/tether-ui/src/network-motion.js'
import { createWebNative } from '../packages/tether-ui/src/hosts/web.js'
import { readCodegPreferenceOverrides } from '../packages/tether-ui/src/settings-panel.js'

import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shared = fs.readFileSync(path.join(root, 'packages/tether-ui/src/app.js'), 'utf8').replace(/\r\n/g, '\n')
const plugin = fs.readFileSync(path.join(root, 'packages/dsh-plugin-tether-client/lib/client.js'), 'utf8').replace(/\r\n/g, '\n')
const connectionPanel = fs.readFileSync(path.join(root, 'packages/tether-ui/src/connection-panel.js'), 'utf8').replace(/\r\n/g, '\n')
const settingsPanel = fs.readFileSync(path.join(root, 'packages/tether-ui/src/settings-panel.js'), 'utf8').replace(/\r\n/g, '\n')
const transferPage = fs.readFileSync(path.join(root, 'packages/tether-ui/src/transfer-page.js'), 'utf8').replace(/\r\n/g, '\n')
const monacoRuntime = fs.readFileSync(path.join(root, 'packages/tether-ui/src/monaco-runtime.js'), 'utf8').replace(/\r\n/g, '\n')
const targetExplorer = fs.readFileSync(path.join(root, 'packages/tether-ui/src/target-file-explorer.js'), 'utf8').replace(/\r\n/g, '\n')
const dshHost = fs.readFileSync(path.join(root, 'packages/tether-ui/src/hosts/dsh.js'), 'utf8').replace(/\r\n/g, '\n')
const tetherGlyph = fs.readFileSync(path.join(root, 'packages/tether-ui/src/tether-glyph.js'), 'utf8').replace(/\r\n/g, '\n')
const agentsPage = fs.readFileSync(path.join(root, 'packages/tether-ui/src/agents-page.js'), 'utf8').replace(/\r\n/g, '\n')

test('CodeG preference sync sends only explicitly saved Tether values', () => {
  const saved = new Map()
  const storage = { getItem: (key) => saved.get(key) ?? null }
  assert.deepEqual(readCodegPreferenceOverrides(storage), {})
  saved.set('tether.colorizeCommandOutput', '0')
  assert.deepEqual(readCodegPreferenceOverrides(storage), { colorizeCommandOutput: false })
  saved.set('tether.defaultShell', 'system')
  saved.set('tether.notifications', '1')
  saved.set('tether.linkTarget', 'system')
  assert.deepEqual(readCodegPreferenceOverrides(storage), {
    defaultShell: null, colorizeCommandOutput: false, desktopNotifications: true, linkTarget: 'system',
  })
  assert.deepEqual(readCodegPreferenceOverrides({ getItem() { throw new Error('disabled') } }), {})
})

test('DSH plugin bundle is up to date with the shared tether-ui source', () => {
  const bundledPanel = connectionPanel.slice(connectionPanel.indexOf('export function createConnectionPanel')).replace(/^export /gm, '').trim()
  assert.ok(plugin.includes(bundledPanel), 'plugin bundle embeds the shared connection component')
  const treeStyle = fs.readFileSync(path.join(root, 'third_party/codeg/src/lib/tether-explorer-style.mjs'), 'utf8')
  assert.ok(plugin.includes(treeStyle.replace(/\r\n/g, '\n').replace(/^export /gm, '').trim()), 'plugin bundle embeds the shared file tree styles')
  assert.match(fs.readFileSync(path.join(root, 'packages/tether-ui/scripts/build.mjs'), 'utf8'), /connectionPanel/)
})

test('the shared panel body is copied byte for byte into the plugin bundle', () => {
  const start = shared.indexOf('    const C = {')
  const end = shared.indexOf('    return { App, TetherIcon, NativeSurface }')
  assert.ok(start > 0 && end > start)
  const body = shared.slice(start, end)
  assert.ok(plugin.includes(body), 'plugin bundle must embed the shared UI body unchanged')
  assert.equal((plugin.match(/function App\(\) \{/g) || []).length, 1, 'only one App implementation ships')
  assert.equal((plugin.match(/function createTetherPanel\(/g) || []).length, 1)
})

test('remote FilesPane exposes a new-file action for the current target directory', () => {
  assert.match(shared, /const makeFile = \(base\) => \{/)
  assert.match(shared, /const requestDevice = deviceIdRef\.current/)
  assert.match(shared, /deviceIdRef\.current !== requestDevice/)
  assert.match(shared, /post\('\/api\/devices\/' \+ encodeURIComponent\(requestDevice\) \+ '\/fs\/write', \{ path: target, text: '', overwrite: false \}\)/)
  assert.match(shared, /iconButton\('plus', '新建文件', \(\) => makeFile\(path\), !path \|\| dirLoading \|\| previewBusy\)/)
})

test('DSH Composer routes both file entry points to the target computer modal', () => {
  const build = fs.readFileSync(path.resolve(root, 'packages/tether-ui/scripts/build.mjs'), 'utf8')
  const dsh = fs.readFileSync(path.resolve(root, 'packages/tether-ui/src/hosts/dsh.js'), 'utf8')
  assert.doesNotMatch(build, /name: 'tether-target-file'/)
  // The 目标设备文件 command is intentional again: it must open the same target picker modal.
  assert.match(build, /label: \(\) => '目标设备文件',[\s\S]*?targetFilePicker\.open\?\.\(session\?\.sessionId\)/)
  assert.match(build, /createDshTargetExplorerBridge\(\{ getRpc: \(\) => localPluginRpc, getHost: \(\) => host \}\)/)
  assert.match(build, /createDshTargetAttachments\(React, Native, targetFiles, targetFilePicker, ctx\.uiWorkspace, ctx\.sessions\)/)
  assert.match(build, /inject: \(sessionId\) => \(\{ sessionId \}\)/)
  assert.doesNotMatch(build, /remote\.workspaceFiles/)
  assert.match(dsh, /pickerCommand\.open = openCommand/)
  assert.match(dsh, /h\(Native\.ComposerAttachments/)
  // The blanket click interceptor was replaced by composer-scoped drop interception.
  assert.match(dsh, /document\.addEventListener\('drop', onDrop, true\)/)
  assert.match(dsh, /event\.preventDefault\(\)[\s\S]*openPickerRef\.current/)
  assert.match(dsh, /createDshTargetExplorerBridge/)
  assert.match(dsh, /'\/drives'/)
  assert.match(dsh, /'\/workspaces'/)
  assert.match(dsh, /'\/fs\/list'/)
  assert.match(dsh, /'\/fs\/read'/)
  // The attachment picker is the same shared shell dialog as the Tether host
  // resource manager; DSH only injects its own target-device roots and reader.
  assert.match(dsh, /TetherFolderPickDialog/)
  assert.match(dsh, /loadRoots: \(\) => bridge\.getRoots\(\)/)
  assert.match(dsh, /listDirectory: \(path\) => bridge\.listDirectory\(path\)/)
  assert.doesNotMatch(dsh, /Native\.FileTypeIcon/)
  assert.match(dsh, /bridge\.saveDroppedFile\(file\)/)
  assert.doesNotMatch(dsh, /目标电脑文件…/)
  assert.doesNotMatch(dsh, /从目标电脑选择文件/)
  assert.doesNotMatch(dsh, /本机文件…/)
})

test('a composer drop streams to the target in 4 MiB slices with no size ceiling', () => {
  const dsh = fs.readFileSync(path.resolve(root, 'packages/tether-ui/src/hosts/dsh.js'), 'utf8')
  assert.match(dsh, /const DSH_TARGET_WRITE_CHUNK = 4 \* 1024 \* 1024/)
  assert.doesNotMatch(dsh, /256 \* 1024 \* 1024/)
  assert.doesNotMatch(dsh, /await file\.arrayBuffer\(\)/)
  assert.match(dsh, /await file\.slice\(offset, end\)\.arrayBuffer\(\)/)
  assert.match(dsh, /const end = Math\.min\(offset \+ chunkSize, size\)/)
})

test('remote editing pins device identity and file version before saving', () => {
  assert.match(shared, /const editableFile = file && file\.editable === true && !file\.truncated/)
  assert.match(shared, /expected_version: requestFile\.version/)
  assert.match(shared, /encoding: requestFile\.encoding/)
  assert.match(shared, /newline: requestFile\.newline/)
  assert.match(shared, /export function responseBelongsToDevice/)
  assert.match(shared, /responseBelongsToDevice\(result, requestDevice\)/)
  assert.match(shared, /目标设备已切换，未保存内容已保留/)
  assert.match(shared, /目标文件已被其他程序修改/)
})

test('code editing uses Monaco models scoped by device and path', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'packages/tether-ui/package.json'), 'utf8'))
  const webMain = fs.readFileSync(path.join(root, 'packages/tether-ui/web/main.js'), 'utf8')
  const pluginBuild = fs.readFileSync(path.join(root, 'packages/tether-ui/scripts/build.mjs'), 'utf8')
  assert.equal(manifest.dependencies['monaco-editor'], '0.57.0')
  assert.match(shared, /createTetherPanel\(\{ React, Native, host, EditorRuntime \}\)/)
  assert.match(shared, /monaco\.editor\.create\(containerRef\.current/)
  assert.match(shared, /const key = deviceId \+ '\\|' \+ path/)
  assert.match(shared, /EditorRuntime\.modelUri\(deviceId, path\)/)
  assert.match(shared, /id: 'tether\.save\.remote'/)
  assert.match(shared, /Monaco Editor 未加载，已禁止回落到伪代码编辑器/)
  assert.match(monacoRuntime, /__TETHER_MONACO_WORKER_SOURCE__/)
  assert.match(monacoRuntime, /function modelUri\(deviceId, path\)/)
  assert.match(webMain, /import \* as EditorRuntime from '\.\.\/src\/monaco-runtime\.js'/)
  assert.match(pluginBuild, /const EditorRuntime = TetherMonacoRuntime/)
})

test('loading spinners rotate the icon itself so the pivot is its own centre', () => {
  // The wrapper used to be a 1em box while glyphs are 14-18px, so the icon
  // overflowed its rotating parent and appeared to orbit off-centre.
  assert.match(shared, /\.tether-spin > svg \{[^}]*transform-origin: 50% 50%;[^}]*animation: tether-refresh-rotate/)
  assert.doesNotMatch(shared, /\.tether-spin \{[^}]*width: 1em/)
  assert.doesNotMatch(shared, /\.tether-spin \{[^}]*animation:/)
})

test('session restore bridge keeps the original project and stays behind the device guest', () => {
  // The host advertises the capability on both surfaces (webview injection and
  // iframe load), so the guest only opts in when Tether is really there.
  assert.equal((agentsPage.match(/sessionRestoreBridge: true/g) || []).length >= 2, true)
  // iframe channel: restricted message + reply marker.
  assert.match(agentsPage, /data\.type === 'tether:session-restore'/)
  assert.match(agentsPage, /const SESSION_RESTORE_RESULT = 'tether:session-restore-result'/)
  // webview channel: a closed hash action, no extra keys accepted.
  assert.match(agentsPage, /action === 'session_restore'/)
  assert.match(agentsPage, /payload,request_id,tether_action/)
  // Only the device fs restore op is called, with session ids alone; the Node
  // owns folder/path resolution.
  assert.match(agentsPage, /'\/fs\/agents_restore_linked_sessions', \{ sessionIds: ids \}/)
  assert.doesNotMatch(agentsPage, /agents_restore_linked_sessions[\s\S]{0,120}folderId:/)
  // Source and device/guest binding are re-checked before any write.
  assert.match(agentsPage, /const sameGuest = \(\) => codegScopeRef\.current\.isCurrentTarget/)
  assert.match(agentsPage, /source === element\?\.contentWindow/)
  assert.match(agentsPage, /guest === codegWebviewRef\.current/)
  // Only an unknown fs operation falls back; every other failure is final.
  assert.match(agentsPage, /code === 'bad_op' \|\| status === 404 \|\| status === 405 \|\| status === 501/)
  assert.match(agentsPage, /unsupported \? 'unsupported' : 'failed'/)
  // Requests are sanitized to bounded, unique ids before hitting the Node.
  assert.match(agentsPage, /const SESSION_RESTORE_MAX_IDS = 500/)
  assert.match(agentsPage, /function normalizeSessionRestoreIds\(raw\)/)
  assert.match(agentsPage, /function normalizeRestoredSessions\(raw\)/)
})

test('connection panels show service checks without duplicate device totals or credentials', async () => {
  const { hubAddressForEditor, hubProbeErrorText, hubUrlNeedsReplacement, safeServiceAddress } = await import('../packages/tether-ui/src/app.js')
  assert.equal(safeServiceAddress('https://user:secret@hub.example:8443/api?token=hidden#frag'), 'https://hub.example:8443/api')
  assert.equal(safeServiceAddress('not a url'), '未配置')
  assert.equal(hubAddressForEditor(''), '')
  assert.equal(hubAddressForEditor('https://hub.example:8443/base'), 'https://hub.example:8443/base')
  assert.equal(hubAddressForEditor('https://user:secret@hub.example/base?token=hidden'), '')
  assert.equal(hubUrlNeedsReplacement('https://user:secret@hub.example/base?token=hidden'), true)
  assert.equal(hubUrlNeedsReplacement('https://hub.example/base'), false)
  assert.equal(hubUrlNeedsReplacement('not a url'), true)
  assert.equal(hubProbeErrorText({ status: 401 }), '访问令牌无效或没有访问权限，请检查 Hub 凭据。')
  assert.equal(hubProbeErrorText({ status: 403 }), '访问令牌无效或没有访问权限，请检查 Hub 凭据。')
  assert.equal(hubProbeErrorText(new Error('secret response')), 'Hub 不可达或请求超时，请检查服务地址与网络后重试。')
  assert.equal(hubProbeErrorText({ status: undefined }), 'Hub 不可达或请求超时，请检查服务地址与网络后重试。')
  assert.doesNotMatch(shared, /\['(?:本机节点|当前目标|在线设备|目标在线)'/)
  assert.match(connectionPanel, /刷新连接状态/)
  assert.match(connectionPanel, /LoginScreen/)
  assert.match(connectionPanel, /邀请码注册/)
  assert.doesNotMatch(connectionPanel, /设备配对|设备令牌|pairing\/exchange/)
  assert.match(settingsPanel, /本机设备/)
  assert.match(settingsPanel, /role: 'switch'/)
  assert.match(settingsPanel, /onAvatarChange/)
  assert.match(settingsPanel, /extraSections/)
  assert.match(settingsPanel, /const CROP_VIEW = 240/)
  assert.match(settingsPanel, /const AVATAR_OUTPUT = 256/)
  assert.match(settingsPanel, /onPointerDown: cropPointerDown/)
  assert.match(settingsPanel, /const passwordRules =/)
  assert.match(settingsPanel, /const nameModal = editModal === 'name'/)
  assert.match(settingsPanel, /const passwordModal = editModal === 'password'/)
  assert.match(settingsPanel, /'aria-label': '修改昵称'/)
  assert.match(settingsPanel, /'修改密码'/)
  assert.doesNotMatch(settingsPanel, /textAction\('更换头像'/)
  assert.match(settingsPanel, /position: 'absolute', inset: 0, zIndex: 86/)
  assert.match(shared, /post\('\/api\/auth\/profile', patch\)/)
  assert.match(shared, /Object\.prototype\.hasOwnProperty\.call\(profile, 'display_name'\)/)
  assert.match(shared, /onAvatarChange: \(value\) => \{ void saveAccountProfile\(\{ avatar: value \}\) \}/)
  assert.match(settingsPanel, /confirmPassword/)
  assert.match(settingsPanel, /8 \* 1024 \* 1024/)
  assert.match(settingsPanel, /onSubmit: \(event\) => \{ event\.preventDefault\(\); void changePassword\(\) \}/)
  assert.match(settingsPanel, /showCurrentPassword/)
  assert.match(shared, /tether\.accountAvatar/)
  assert.match(shared, /accountAvatar/)
  assert.doesNotMatch(settingsPanel, /文件权限|刷新连接状态|切换账号 \/ 服务器/)
  assert.doesNotMatch(settingsPanel, /只影响本机显示|只表示 Hub 可达|切换几乎即时|新版本时/)
  assert.match(settingsPanel, /roleLabel/)
  assert.match(shared, /hubRole/)
  assert.match(shared, /e\.status === 401[\s\S]*?setHubLoggedIn\(false\)/)
  assert.match(connectionPanel, /服务器地址/)
  assert.doesNotMatch(transferPage, /roleLabel: '(?:来源|目标)'|交换来源与目标/)
  assert.match(transferPage, /已在另一侧/)
  assert.match(transferPage, /deviceName: \(devices\.find/)
  assert.match(transferPage, /setRoots\(\[\]\); setEntries\(null\)/)
  assert.match(transferPage, /selectionMode: 'multiple'/)
  assert.match(transferPage, /onRowPointerDown/)
  assert.match(transferPage, /Ctrl\+C/)
  assert.match(transferPage, /postFs\(device, 'mkdir'/)
  assert.match(transferPage, /postFs\(device, 'rename'/)
  assert.match(transferPage, /postFs\(dialog\.device, 'delete'/)
  assert.match(transferPage, /direct_info/)
  assert.match(transferPage, /directApplicationError/)
  assert.match(transferPage, /X-Tether-Size/)
  assert.match(transferPage, /isDirectTransportStatus\(response\.status\)/)
  // Reads/writes stay pinned to their device; relay mode swaps postFs for postHubFs.
  assert.match(transferPage, /const request = relay \? postHubFs : postFs/)
  assert.match(transferPage, /read: \(args\) => request\(sourceDevice, 'read'/)
  assert.match(transferPage, /request\(targetDevice, 'write_chunk'/)
  assert.match(transferPage, /body: args\.bytes,[\s\S]*signal: args\.signal/)
  assert.match(transferPage, /body: JSON\.stringify\(\{ path: args\.path, offset: args\.offset, limit: args\.limit \}\),[\s\S]*signal: args\.signal/)
  assert.match(transferPage, /isTransferAbort\(error, args\.signal\)/)
  assert.match(transferPage, /askConflict/)
  assert.match(transferPage, /保留两者/)
  assert.match(transferPage, /loadDirectory/)
  assert.match(shared, /peekDirectory/)
  assert.match(dshHost, /loadDirectory/)
  assert.doesNotMatch(shared, /Hub 连接配置/)
  assert.match(shared, /Hub 不可达或请求超时/)
  assert.match(shared, /url\.username \|\| url\.password \|\| url\.search \|\| url\.hash/)
  assert.match(shared, /createConnectionPanel/)
  assert.match(shared, /hubCheckedAt/)
  assert.match(shared, /host\.kind === 'dsh' \|\| host\.kind === 'app'/)
  assert.match(shared, /Connection\.Panel/)
  assert.match(shared, /errorKind === 'auth' \? 401/)
  // Login still gates every surface except the APP host running on its own device authority.
  assert.match(shared, /if \(!hubLoggedIn && !\(host && host\.kind === 'app' && !EXPLICIT_AUTHORITY\)\)/)
  assert.match(shared, /showAppSettings/)
  assert.match(shared, /Settings\.SettingsPanel/)
  assert.match(fs.readFileSync(path.join(root, 'packages/tether-ui/src/hosts/dsh.js'), 'utf8'), /probeConnection: async/)
  const webHost = fs.readFileSync(path.join(root, 'packages/tether-ui/src/hosts/web.js'), 'utf8')
  const electronHost = fs.readFileSync(path.join(root, 'packages/tether-ui/src/hosts/electron.js'), 'utf8')
  assert.match(webHost, /probeConnection: async/)
  assert.match(electronHost, /if \(webHost\.hubConfig\(\)\) return webHost\.probeConnection\(activeBase, token\)/)
  assert.match(electronHost, /window\.tetherApp\.probeServices\(\)/)
  const webMain = fs.readFileSync(path.join(root, 'packages/tether-ui/web/main.js'), 'utf8')
  assert.match(webMain, /createAppErrorBoundary\(React\)/)
  assert.match(webMain, /root\.render\(React\.createElement\(AppErrorBoundary, null, React\.createElement\(panel\.App\)\)\)/)
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'packages/tether-ui/web/main.js'), 'utf8'), /createAppServices/)
})

test('Web UI error boundary renders a retry action and recovers its children', async () => {
  const { createAppErrorBoundary } = await import('../packages/tether-ui/web/app-error-boundary.js')
  class Component {
    constructor(props) { this.props = props }
    setState(next) { this.state = { ...this.state, ...next } }
  }
  const React = { Component, createElement: (type, props, ...children) => ({ type, props: props || {}, children }) }
  const Boundary = createAppErrorBoundary(React)
  const children = { type: 'shared-panel' }
  const boundary = new Boundary({ children })
  boundary.state = Boundary.getDerivedStateFromError(new Error('render failed'))
  const fallback = boundary.render()
  assert.equal(fallback.props.role, 'alert')
  assert.match(fallback.children[0].children[0], /界面遇到错误，请重试重新加载/)
  const retry = fallback.children[1]
  assert.equal(retry.children[0], '重试')
  retry.props.onClick()
  assert.equal(boundary.render(), children)
})

test('DSH Hub probe does not treat local fallbacks as Hub connectivity', async () => {
  const { createDshHost } = await import('../packages/tether-ui/src/hosts/dsh.js')
  const previousWindow = globalThis.window
  const previousFetch = globalThis.fetch
  let stored = null
  let requests = 0
  globalThis.window = { localStorage: { getItem: () => stored } }
  globalThis.fetch = async () => { requests += 1; return new Response(JSON.stringify({ devices: [] }), { status: 200 }) }
  try {
    const host = createDshHost()
    assert.equal(await host.probeHub(), null)
    assert.equal(requests, 0)
    stored = JSON.stringify({ url: 'https://user:pass@hub.example/path?secret=1', token: 'hidden' })
    const result = await host.probeHub()
    assert.deepEqual(result.state, { devices: [] })
    assert.equal(Number.isFinite(result.durationMs), true)
    assert.equal(requests, 1)
  } finally {
    globalThis.fetch = previousFetch
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('one-click updates check, prepare, and apply only a current prepared package', async () => {
  const { runUpdateSequence } = await import('../packages/tether-ui/src/app.js')
  const calls = []
  const result = await runUpdateSequence({
    check: async () => { calls.push('check'); return { update_available: true } },
    prepare: async () => { calls.push('prepare'); return { prepared_id: 'verified-package' } },
    apply: async (id) => { calls.push('apply:' + id); return { ok: true } }
  })
  assert.deepEqual(calls, ['check', 'prepare', 'apply:verified-package'])
  assert.equal(result.updated, true)
})

test('one-click updates stop when there is no update or the selected device changes', async () => {
  const { runUpdateSequence } = await import('../packages/tether-ui/src/app.js')
  let prepared = false
  const noUpdate = await runUpdateSequence({
    check: async () => ({ update_available: false }),
    prepare: async () => { prepared = true; return { prepared_id: 'x' } }, apply: async () => ({})
  })
  assert.equal(noUpdate.updated, false)
  assert.equal(prepared, false)

  let current = true
  const stale = await runUpdateSequence({
    check: async () => ({ update_available: true }),
    prepare: async () => { current = false; return { prepared_id: 'x' } },
    apply: async () => assert.fail('stale device must not be updated'),
    isCurrent: () => current
  })
  assert.equal(stale.cancelled, true)
})

test('one-click updates stop on rejected stages and pass the fresh authority through', async () => {
  const { runUpdateSequence } = await import('../packages/tether-ui/src/app.js')
  for (const [stage, rejection] of [
    ['check', null], ['check', { ok: false, update_available: false }],
    ['prepare', null], ['prepare', { ok: false }],
    ['apply', null], ['apply', { ok: false }]
  ]) {
    const calls = []
    const result = await runUpdateSequence({
      check: async () => { calls.push('check'); return stage === 'check' ? rejection : { update_available: true, authorityBase: '' } },
      prepare: async (checked) => { calls.push('prepare:' + checked.authorityBase); return stage === 'prepare' ? rejection : { prepared_id: 'pkg' } },
      apply: async (id, checked) => { calls.push('apply:' + id + ':' + checked.authorityBase); return stage === 'apply' ? rejection : { ok: true } }
    })
    assert.deepEqual(result, { failed: true, stage })
    const lastCall = stage === 'check' ? ['check'] : stage === 'prepare' ? ['check', 'prepare:'] : ['check', 'prepare:', 'apply:pkg:']
    assert.deepEqual(calls, lastCall)
  }

  const order = []
  await runUpdateSequence({
    check: async () => ({ update_available: true, authorityBase: '' }),
    prepare: async (checked) => { order.push(checked.authorityBase); return { prepared_id: 'pkg' } },
    apply: async (_id, checked) => { order.push(checked.authorityBase); return { ok: true } }
  })
  assert.deepEqual(order, ['', ''])
})

test('local DSH update reloads the surface once and reports profiles that still need a manual restart', async () => {
  const { activateLocalDshUpdate } = await import('../packages/tether-ui/src/app.js')
  const calls = []
  const active = await activateLocalDshUpdate({
    reloadSurface: async () => { calls.push('reload'); return { application: 'applied' } },
    status: async () => { calls.push('status'); return { runtime_version: '0.2.12', current_version: '0.2.12' } }
  })
  assert.deepEqual(calls, ['reload', 'status'])
  assert.equal(active.status, 'active')

  const staleCalls = []
  const stale = await activateLocalDshUpdate({
    reloadSurface: async () => { staleCalls.push('reload'); return { application: 'applied' } },
    status: async () => { staleCalls.push('status'); return { runtime_version: '0.2.11', current_version: '0.2.12' } }
  })
  assert.deepEqual(staleCalls, ['reload', 'status'])
  assert.equal(stale.status, 'manual_restart_required')

  const noHmrCalls = []
  const noHmr = await activateLocalDshUpdate({
    reloadSurface: async () => { noHmrCalls.push('reload'); return { application: 'restart-required' } }
  })
  assert.deepEqual(noHmrCalls, ['reload'])
  assert.equal(noHmr.status, 'manual_restart_required')
  assert.deepEqual(await activateLocalDshUpdate({
    requiresHostRestart: true,
    reloadSurface: () => assert.fail('a surface hot reload cannot reload the Host UI')
  }), { status: 'manual_restart_required' })
  assert.deepEqual(await activateLocalDshUpdate({
    reloadSurface: async () => ({ application: 'applied' }),
    status: async () => ({ runtime_version: '0.2.12', current_version: '0.2.12', restart_required: true, requires_host_restart: true })
  }), { status: 'manual_restart_required' })

  assert.deepEqual(await activateLocalDshUpdate({ reloadSurface: async () => ({ application: 'failed' }) }), { status: 'reload_failed' })
  for (const status of [{ ok: true }, { ok: true, runtime_version: '', current_version: '0.2.12' },
    { ok: true, runtime_version: '0.2.12' }]) {
    assert.deepEqual(await activateLocalDshUpdate({
      reloadSurface: async () => ({ application: 'applied' }), status: async () => status
    }), { status: 'reload_failed' })
  }
})

test('automatic update checks report availability, failures, and stale targets safely', async () => {
  const { cachedUpdateCheck, checkUpdateAvailability, dedupeUpdateCheck, deviceAfterLocalIdentity, localPluginNeedsRestart, localPluginVersionSeed, orderNetworkDevices, shortUpdateError, updateAvailableFor, updateCheckKey, updateCheckCacheKey, withUpdateTimeout } = await import('../packages/tether-ui/src/app.js')
  assert.deepEqual(await checkUpdateAvailability(async () => ({ update_available: true })), {
    current: true, updateAvailable: true, from_cache: false, result: { update_available: true }
  })
  assert.equal((await checkUpdateAvailability(async () => ({ update_available: false }))).updateAvailable, false)
  assert.equal((await checkUpdateAvailability(async () => ({ ok: false, message: 'offline' }))).failed, true)
  assert.equal((await checkUpdateAvailability(async () => { throw new Error('offline') })).failed, true)
  assert.equal(shortUpdateError(Object.assign(new Error('timeout'), { code: 'update_timeout' })), '更新检查超时，请手动刷新重试')
  let now = 1000
  let checks = 0
  const cache = new Map()
  const cachedCheck = () => cachedUpdateCheck(cache, 'device:node', async () => ({ update_available: ++checks > 0 }), { now: () => now })
  await cachedCheck()
  assert.equal((await cachedCheck()).from_cache, true)
  assert.equal(checks, 1)
  now += 300_001
  await cachedCheck()
  assert.equal(checks, 2)
  await cachedUpdateCheck(cache, 'device:node', async () => ({ update_available: true, forced: true }), { force: true, now: () => now })
  assert.equal(cache.get('device:node').value.forced, true)
  const failCache = new Map()
  const failed = await cachedUpdateCheck(failCache, 'failed', async () => ({ failed: true }), { now: () => now })
  assert.equal(failed.failed, true)
  assert.equal(failCache.has('failed'), false, 'a failed check must be retried instead of cached for five minutes')
  await assert.rejects(withUpdateTimeout(new Promise(() => {}), 5), (error) => error.code === 'update_timeout')
  assert.equal(localPluginNeedsRestart({ current_version: '0.2.10', runtime_version: '0.2.5' }), true)
  assert.equal(localPluginNeedsRestart({ current_version: '0.2.10', runtime_version: '0.2.10' }), false)
  assert.equal(localPluginNeedsRestart({ current_version: '0.2.10' }), false)
  assert.deepEqual(localPluginVersionSeed({ kind: 'dsh', pluginVersion: '0.2.10' }), { current_version: '0.2.10', runtime_version: '0.2.10' })
  assert.equal(localPluginVersionSeed({ kind: 'web', pluginVersion: '0.2.10' }), null)

  let current = true
  const switched = await checkUpdateAvailability(async () => {
    current = false
    return { update_available: true }
  }, () => current)
  assert.deepEqual(switched, { cancelled: true })

  const info = { devices: {
    alpha: { node: { update_available: true } },
    beta: { plugin: { update_available: true } }
  }, app: { update_available: true }, localPlugin: { update_available: true } }
  assert.equal(updateAvailableFor(info, 'app', 'beta'), true)
  assert.equal(updateAvailableFor(info, 'dsh', 'alpha'), true)
  assert.equal(updateAvailableFor(info, 'web', 'alpha'), true)
  assert.equal(updateAvailableFor(info, 'web', 'beta'), true)
  assert.equal(updateAvailableFor(info, 'web', 'gamma'), false)
  assert.equal(updateAvailableFor({ devices: { alpha: { node: { update_available: true } } } }, 'web', 'beta'), false)

  const devices = [{ device_id: 'DESKTOP-LOCAL' }, { device_id: 'LAPTOP-01' }, { device_id: 'NODE-02' }]
  assert.deepEqual(orderNetworkDevices(devices, 'DESKTOP-LOCAL').map((item) => item.device_id), ['DESKTOP-LOCAL', 'LAPTOP-01', 'NODE-02'])
  assert.deepEqual(orderNetworkDevices(devices, 'LAPTOP-01').map((item) => item.device_id), ['LAPTOP-01', 'DESKTOP-LOCAL', 'NODE-02'])
  assert.deepEqual(orderNetworkDevices(devices, '').map((item) => item.device_id), ['DESKTOP-LOCAL', 'LAPTOP-01', 'NODE-02'])
  assert.equal(deviceAfterLocalIdentity('NODE-02', 'LAPTOP-01', false, devices), 'LAPTOP-01')
  assert.equal(deviceAfterLocalIdentity('NODE-02', 'MISSING', false, devices), 'NODE-02')
  assert.equal(deviceAfterLocalIdentity('NODE-02', 'LAPTOP-01', true, devices), 'NODE-02')
  assert.equal(deviceAfterLocalIdentity('NODE-02', '', false, devices), 'NODE-02')
  assert.match(shared, /const localId = appLocalDevice\s*\n/)
  assert.doesNotMatch(shared, /appLocalDevice\s*\|\|\s*\(state && state\.local_device\)/)
  assert.doesNotMatch(shared, /appLocalDeviceRef\.current\s*\|\|\s*data\.local_device/)

  const pending = {}
  let calls = 0
  let release
  const wait = new Promise((resolve) => { release = resolve })
  const first = dedupeUpdateCheck(pending, 'alpha:node', async () => { calls += 1; await wait; return 'checked' })
  const duplicate = dedupeUpdateCheck(pending, 'alpha:node', async () => { calls += 1; return 'duplicate' })
  const otherDevice = dedupeUpdateCheck(pending, 'beta:node', async () => { calls += 1; return 'separate-target' })
  assert.equal(first, duplicate)
  assert.equal(await otherDevice, 'separate-target')
  release()
  assert.equal(await first, 'checked')
  assert.equal(calls, 2)
  assert.deepEqual(pending, {})

  const firstEpoch = updateCheckKey('node', { deviceId: 'alpha', epoch: 1 })
  const returnedEpoch = updateCheckKey('node', { deviceId: 'alpha', epoch: 3 })
  assert.notEqual(firstEpoch, returnedEpoch)
  assert.equal(updateCheckKey('node', { deviceId: 'alpha', epoch: 3 }), returnedEpoch)
  assert.notEqual(updateCheckCacheKey(returnedEpoch, 'https://hub-a.example/base', 1),
    updateCheckCacheKey(returnedEpoch, 'https://hub-b.example/base', 1))
  assert.notEqual(updateCheckCacheKey(returnedEpoch, 'https://hub-a.example/base', 1),
    updateCheckCacheKey(returnedEpoch, 'https://hub-a.example/base', 2))
  assert.equal(updateCheckCacheKey(returnedEpoch, 'https://user:token@hub-a.example/base?secret=value', 1)
    .includes('token'), false, 'cache identity contains no credentials or query secrets')
})

test('late status responses are discarded after a newer availability check', async () => {
  const { commitLatestUpdateResponse, createUpdateResponseArbiter, mergeUpdateStatusInfo, updateInfoAfterCheck } = await import('../packages/tether-ui/src/app.js')
  const arbiter = createUpdateResponseArbiter()
  const commits = []
  let info = {}
  let resolveStatus
  const status = commitLatestUpdateResponse(
    arbiter, 'device-A:plugin', 'hub-A', 'status', () => new Promise((resolve) => { resolveStatus = resolve }),
    (value) => { info = mergeUpdateStatusInfo(info, value); commits.push('status') }
  )
  const check = commitLatestUpdateResponse(
    arbiter, 'device-A:plugin', 'hub-A', 'check', async () => ({ latest_version: '0.2.28', update_available: true }),
    (value) => {
      info = { ...info, ...value, ...updateInfoAfterCheck({}, { current: true }) }
      commits.push('check')
    }
  )
  await check
  resolveStatus({ latest_version: '0.2.27', update_available: false, restart_required: true })
  assert.deepEqual(await status, { cancelled: true })
  assert.deepEqual(commits, ['check'])
  assert.equal(info.latest_version, '0.2.28')
  assert.equal(info.update_available, true)
})

test('status after a check refreshes operational fields without replacing check truth', async () => {
  const { commitLatestUpdateResponse, createUpdateResponseArbiter, mergeUpdateStatusInfo, updateInfoAfterCheck } = await import('../packages/tether-ui/src/app.js')
  const arbiter = createUpdateResponseArbiter()
  const commits = []
  let info = {}
  let resolveStatus
  const check = commitLatestUpdateResponse(
    arbiter, 'device-A:plugin', 'hub-A', 'check', async () => ({ latest_version: '0.2.28', update_available: true }),
    (value) => { info = { ...info, ...value, ...updateInfoAfterCheck({}, { current: true }) }; commits.push('check') }
  )
  const status = commitLatestUpdateResponse(
    arbiter, 'device-A:plugin', 'hub-A', 'status', () => new Promise((resolve) => { resolveStatus = resolve }),
    (value) => { info = mergeUpdateStatusInfo(info, value); commits.push('status') }
  )
  assert.deepEqual(await check, { latest_version: '0.2.28', update_available: true })
  resolveStatus({ latest_version: '0.2.27', update_available: false })
  assert.deepEqual(await status, { latest_version: '0.2.27', update_available: false })
  assert.deepEqual(commits, ['check', 'status'])
  assert.equal(info.latest_version, '0.2.28')
  assert.equal(info.update_available, true)
})

test('a status request started before a check cannot overwrite its newer installed-version snapshot', async () => {
  const { commitLatestUpdateResponse, createUpdateResponseArbiter } = await import('../packages/tether-ui/src/app.js')
  const arbiter = createUpdateResponseArbiter()
  const commits = []
  let resolveStatus
  const status = commitLatestUpdateResponse(arbiter, 'device-A:plugin', 'hub-A', 'status',
    () => new Promise((resolve) => { resolveStatus = resolve }), (value) => commits.push(['status', value]))
  const check = commitLatestUpdateResponse(arbiter, 'device-A:plugin', 'hub-A', 'check',
    async () => ({ current_version: '0.2.28', latest_version: '0.2.28' }), (value) => commits.push(['check', value]))
  await check
  resolveStatus({ current_version: '0.2.27', restart_required: false })
  assert.deepEqual(await status, { cancelled: true })
  assert.deepEqual(commits, [['check', { current_version: '0.2.28', latest_version: '0.2.28' }]])
})

test('post-apply status narrows checked availability without granting rollout eligibility', async () => {
  const { mergeUpdateStatusInfo } = await import('../packages/tether-ui/src/app.js')
  const checked = { current_version: '0.2.27', latest_version: '0.2.28', update_available: true, stale: false }
  const applied = mergeUpdateStatusInfo(checked, {
    current_version: '0.2.28', latest_version: '0.2.27', update_available: false, restart_required: false
  })
  assert.equal(applied.latest_version, '0.2.28')
  assert.equal(applied.update_available, false)
  assert.equal(applied.current_version, '0.2.28')

  const behind = mergeUpdateStatusInfo(checked, { current_version: '0.2.27', restart_required: false })
  assert.equal(behind.update_available, true)
  const paused = mergeUpdateStatusInfo({ ...checked, rollout_paused: true }, { current_version: '0.2.27' })
  assert.equal(paused.update_available, false)
})

test('superseded failures and responses from a previous Hub cannot commit or set errors', async () => {
  const { commitLatestUpdateResponse, createUpdateResponseArbiter, commitArbitratedUpdateValue } = await import('../packages/tether-ui/src/app.js')
  const arbiter = createUpdateResponseArbiter()
  const commits = []
  let rejectOld
  const oldRequest = commitLatestUpdateResponse(
    arbiter, 'device-A:app', 'hub-A', 'check', () => new Promise((_resolve, reject) => { rejectOld = reject }),
    (value) => commits.push(value)
  )
  const newRequest = commitLatestUpdateResponse(
    arbiter, 'device-A:app', 'hub-A', 'check', async () => ({ latest_version: '0.2.29' }),
    (value) => commits.push(value)
  )
  await newRequest
  rejectOld(new Error('old Hub failed'))
  assert.deepEqual(await oldRequest, { cancelled: true })

  let activeHub = 'hub-A'
  let resolveHubRequest
  const hubRequest = commitLatestUpdateResponse(
    arbiter, 'device-A:node', 'hub-A', 'check', () => new Promise((resolve) => { resolveHubRequest = resolve }),
    (value) => commits.push(value), () => activeHub === 'hub-A'
  )
  activeHub = 'hub-B'
  resolveHubRequest({ latest_version: '0.2.30' })
  assert.deepEqual(await hubRequest, { cancelled: true }, 'same device id on a newly active Hub must reject the old response')

  let activeAuthority = 'hub-A'
  const token = arbiter.begin('check:device-A:app', activeAuthority, 'check')
  activeAuthority = 'hub-B'
  const staleMetadata = commitArbitratedUpdateValue(
    arbiter, 'check:device-A:app', token, 'hub-A', { failed: true, error: 'old Hub' },
    (value) => commits.push(value), () => activeAuthority === 'hub-A'
  )
  assert.deepEqual(staleMetadata, { cancelled: true })
  assert.deepEqual(commits, [{ latest_version: '0.2.29' }])
})

test('failed or cached component checks retain stale truth without inheriting another latest version', async () => {
  const { normalizeUpdateLatest, updateInfoAfterCheck, updateInfoAfterStatus, updateCardStateForInfos, updateAvailableFor, updateNeededFor, updateTriggerState } = await import('../packages/tether-ui/src/app.js')
  const stalePlugin = updateInfoAfterCheck({
    current_version: '0.2.27', latest_version: '0.2.27', update_available: false
  }, { failed: true, error: 'offline' })
  const normalized = normalizeUpdateLatest({
    localPlugin: stalePlugin,
    devices: { other: { app: { current_version: '0.2.27', latest_version: '0.2.29', update_available: true } } }
  })
  assert.equal(normalized.localPlugin.latest_version, '0.2.27')
  assert.equal(normalized.localPlugin.update_available, false)
  assert.equal(normalized.localPlugin.stale, true)
  assert.equal(normalized.localPlugin.check_error, 'offline')
  assert.equal(updateCardStateForInfos([stalePlugin]).pill, '检查失败')
  assert.equal(updateTriggerState({ localPlugin: stalePlugin }, {}), 'failed')
  assert.equal(updateAvailableFor({ localPlugin: stalePlugin }, 'dsh', ''), false)
  assert.equal(updateNeededFor(stalePlugin), true, 'a failed check must trigger a fresh check before deciding to skip')

  const cached = updateInfoAfterCheck({ current_version: '0.2.27', latest_version: '0.2.27', update_available: false },
    { current: true, from_cache: true })
  const normalizedCached = normalizeUpdateLatest({
    localPlugin: cached,
    devices: { other: { app: { current_version: '0.2.27', latest_version: '0.2.29', update_available: true } } }
  })
  assert.equal(normalizedCached.localPlugin.latest_version, '0.2.27')
  assert.equal(normalizedCached.localPlugin.update_available, false)
  assert.equal(normalizedCached.localPlugin.stale, true)
  assert.equal(updateCardStateForInfos([cached]).pill, '上次结果')
  assert.notEqual(updateCardStateForInfos([cached]).kind, 'current')
  assert.equal(updateTriggerState({ localPlugin: cached }, {}), 'checking')

  const backendCached = updateInfoAfterCheck({ current_version: '0.2.27', latest_version: '0.2.27', update_available: false },
    { current: true, result: { ok: true, stale: true, manifest_source: 'disk-cache' } })
  assert.equal(backendCached.stale, true)
  assert.equal(updateCardStateForInfos([backendCached]).pill, '上次结果')
  assert.equal(normalizeUpdateLatest({
    localPlugin: backendCached,
    devices: { other: { app: { current_version: '0.2.27', latest_version: '0.2.29', update_available: true } } }
  }).localPlugin.update_available, false)

  const status = updateInfoAfterStatus({ current_version: '0.2.27', latest_version: '0.2.27', update_available: false })
  assert.equal(status.from_cache, true)
  assert.equal(normalizeUpdateLatest({
    localPlugin: status,
    devices: { other: { app: { current_version: '0.2.27', latest_version: '0.2.29', update_available: true } } }
  }).localPlugin.update_available, false)
  assert.equal(updateCardStateForInfos([status]).pill, '上次结果')
  assert.equal(updateTriggerState({ localPlugin: status }, {}), 'checking')
})

test('the shared factory accepts a DSH host and a Web host without DSH globals', async () => {
  const { createTetherPanel } = await import('../packages/tether-ui/src/app.js')
  const { createDshHost } = await import('../packages/tether-ui/src/hosts/dsh.js')
  const { createWebHost, createWebNative } = await import('../packages/tether-ui/src/hosts/web.js')
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState() { return [null, () => {}] },
    useEffect() {}, useRef() { return { current: null } }, useCallback(fn) { return fn }, useId() { return 'id' }
  }
  const Native = {
    chatZh: {}, workspaceZh: {}, toolZh: {}, markdownLabels: () => ({}),
    FileEntryRow: () => null, FileTypeIcon: () => null, MarkdownText: () => null
  }
  const dsh = createTetherPanel({ React, Native, host: createDshHost() })
  assert.equal(typeof dsh.App, 'function')
  assert.equal(typeof dsh.TetherIcon, 'function')
  assert.equal(createDshHost().apiBase(), 'http://127.0.0.1:18890')
  assert.equal(createWebHost().apiBase(), '')

  const web = createTetherPanel({ React, Native: createWebNative(React), host: createWebHost({ apiBase: '/tether' }) })
  assert.equal(typeof web.App, 'function')
  const native = createWebNative(React)
  const row = native.FileEntryRow({ entry: { name: 'demo', type: 'directory' }, tree: { onToggle() {} }, expanded: false })
  assert.ok(row && row.type === 'button')
  const markdown = native.MarkdownText({ text: '# Title\n\nbody **bold**' })
  assert.ok(markdown && markdown.type === 'div')

  const ppt = native.FileTypeIcon({ path: 'demo-slides.pptx', size: 16 })
  const pdf = native.FileTypeIcon({ path: 'sample.pdf', size: 16 })
  const folder = native.FileTypeIcon({ kind: 'folder', size: 15 })
  assert.equal(ppt.type, 'svg')
  assert.equal(ppt.children[0].props.fill, '#dd6b20')
  assert.equal(pdf.children[0].props.fill, '#d64545')
  assert.equal(folder.children.find(child => child?.type === 'path').props.stroke, 'currentColor')
  assert.equal(native.FileTypeIcon({ path: 'build.PS1' }).props['data-entry-kind'], 'powershell')
  assert.equal(native.FileTypeIcon({ path: 'package-lock.json' }).props['data-entry-kind'], 'lock')
})

test('refresh indicators have a sized rotation animation and track their request state', () => {
  assert.match(shared, /\.tether-spin > svg \{[^}]*animation: tether-refresh-rotate \.8s linear infinite[^}]*\}/)
  assert.match(shared, /@keyframes tether-refresh-rotate \{ from \{ transform: rotate\(0deg\); \} to \{ transform: rotate\(360deg\); \} \}/)
  assert.match(shared, /const refreshUpdateCenter = async \(force = false, checkLocalApp = true\) => \{[\s\S]*await Promise\.allSettled\(checks\)[\s\S]*setTimeout\(\(\) => setUpdateRefreshing\(false\), 280\)/)
  assert.match(shared, /iconButton\('refresh', '刷新', refreshExplorer, !path, dirLoading \|\| previewBusy\)/)
  assert.match(shared, /onClick: refreshNetwork[\s\S]*networkRefreshing \? h\('span', \{ className: 'tether-spin'/)
  assert.match(shared, /disabled: updateRefreshing[\s\S]*updateRefreshing \? h\('span', \{ className: 'tether-spin'/)
})

test('network links are explicit and editable from canvas, node detail and manager', () => {
  assert.match(shared, /function networkEdgeKey/)
  assert.match(shared, /function networkEdgeConnected/)
  assert.match(shared, /const edgePairs = \[\]/)
  assert.match(shared, /edgePairs\.map\(\(pair\) =>/)
  assert.match(shared, /function NetworkDetailPanel/)
  assert.match(shared, /function NetworkLinksManager/)
  assert.match(shared, /role: 'switch'/)
  assert.match(shared, /post\('\/api\/edges'/)
  assert.match(shared, /setShowNetworkLinks\(true\)/)
  assert.match(shared, /name: 'link'/)
  assert.doesNotMatch(shared, /remotes\.map\(\(node\) => \{[\s\S]{0,500}?linkPoints\(/, 'lines come from explicit edges, not every remote')
  const graph = shared.slice(shared.indexOf('function NetworkGraph('), shared.indexOf('function NetworkLinkSwitch('))
  assert.doesNotMatch(graph, /\bonSelect\b|\bselectDevice\b/)
  assert.match(graph, /if \(onToggleEdge\) onToggleEdge\(\{ from: connectFrom, to: item\.device_id \}, true\)/)
  assert.match(graph, /if \(onOpenDetails\) onOpenDetails\(item\)/)
  assert.match(graph, /const selected = node\.id === selectedId/)
  assert.match(graph, /boxShadow: selected \? selectedGlow/)
  assert.match(shared, /h\(NetworkGraph, \{\s*devices, edges, localId, selectedId: deviceId,/)
  assert.match(shared, /menuItem\('link', '连接设备', \(\) => \{[^\n]*selectDevice\(item\.device_id\)/)
})

test('error toasts expire automatically and the update entry is one download action', async () => {
  const { FEEDBACK_DURATIONS } = await import('../packages/tether-ui/src/design-tokens.js')
  assert.equal(FEEDBACK_DURATIONS.error, 12000, 'error feedback stays up longer than a success flash')
  assert.match(shared, /const feedbackDuration = \(value\) => \{[\s\S]{0,200}?return FEEDBACK_DURATIONS\[level\] \|\| FEEDBACK_DURATIONS\.info/)
  assert.match(shared, /if \(!notice\) return; const t = setTimeout\(\(\) => setNotice\(''\), feedbackDuration\(notice\)\)/)
  assert.match(shared, /if \(!updateToast\) return; const t = setTimeout\(\(\) => setUpdateToast\(''\), feedbackDuration\(updateToast\)\)/)
  assert.match(shared, /if \(!projectsError\) return; const t = setTimeout\(\(\) => setProjectsError\(''\), FEEDBACK_DURATIONS\.error\)/)
  assert.match(shared, /setStateRefreshError\(''\), FEEDBACK_DURATIONS\.warning\)/)
  assert.match(shared, /function MinimalUpdateButton/)
  assert.match(shared, /update\?origin_product=/)
  assert.match(shared, /update\/apply/)
  assert.match(shared, /backdropFilter: 'blur\(18px\)'/)
  assert.doesNotMatch(shared, /'更新状态：' \+ updateStatus/)
  assert.doesNotMatch(shared, /updateHasAvailable \? '更新 · 有新版本'/)
  assert.match(shared, /setComponentUpdateError\(component, current\.failed \? shortUpdateError\(current\.error\) : '', scope, false\)/,
    'background update checks stay quiet; only explicit actions toast')
})

test('connection and update triggers share deterministic status colours', async () => {
  const { updateTriggerState, isTransientUpdateError } = await import('../packages/tether-ui/src/app.js')
  assert.equal(updateTriggerState({ devices: { d: { node: { current_version: '0.2.24', latest_version: '0.2.25', update_available: true } } } }, {}), 'available')
  assert.equal(updateTriggerState({ devices: { d: { node: { current_version: '0.2.24', latest_version: '0.2.24', update_available: false } } } }, {}), 'current')
  assert.equal(updateTriggerState({}, { app: 'offline' }), 'failed')
  assert.equal(updateTriggerState({}, {}, true), 'checking')
  assert.equal(updateTriggerState({}, {}, false), 'unknown')
  assert.equal(updateTriggerState(
    { devices: { d: { node: { current_version: '0.2.24', latest_version: '0.2.24', update_available: false } } } },
    { devices: { d: { node: 'offline' } } }
  ), 'failed', 'a stale error must not report a failed refresh as current')
  assert.equal(updateTriggerState(
    { devices: { d: { node: { current_version: '0.2.24', latest_version: '0.2.24', update_available: false } } } },
    { devices: { gone: { node: 'offline' } } },
    false,
    [{ device_id: 'd', online: true }, { device_id: 'gone', online: false }]
  ), 'current', 'offline devices do not colour the update trigger')
  assert.equal(updateTriggerState(
    { devices: { d: {} } },
    { devices: { d: { node: 'offline' } } },
    false,
    [{ device_id: 'd', online: true }]
  ), 'failed', 'an online device with no known record and an error stays amber')
  assert.equal(updateTriggerState(
    { devices: { d: { node: { current_version: '0.2.24', latest_version: '0.2.24', update_available: false } } } },
    {},
    true,
    [{ device_id: 'd', online: true }]
  ), 'current', 'refreshing keeps the known-current colour')
  assert.equal(isTransientUpdateError(new Error('InvalidStateError: closing socket')), true)
  assert.equal(isTransientUpdateError(new Error('update_failed')), false)
  assert.match(connectionPanel, /status === 'online'/)
  assert.match(connectionPanel, /status === 'offline'/)
  assert.match(connectionPanel, /status === 'checking'/)
})

test('device and product update cards keep one running state until the run ends', async () => {
  const { updateCardState } = await import('../packages/tether-ui/src/app.js')
  const running = updateCardState({ running: true, error: 'boom', hasUpdate: true, restartRequired: true, failed: true })
  assert.equal(running.kind, 'running')
  assert.equal(running.pill, '正在更新')
  assert.equal(running.action, 'none')
  assert.equal(running.disabled, true)

  const failedRun = updateCardState({ error: '部分组件未更新：app', hasUpdate: true })
  assert.equal(failedRun.kind, 'error')
  assert.equal(failedRun.pill, '更新失败')
  assert.equal(failedRun.action, 'retry')
  assert.equal(failedRun.disabled, false)

  const update = updateCardState({ hasUpdate: true, restartRequired: true, known: true })
  assert.equal(update.kind, 'update', 'an available update outranks a stale restart banner')
  assert.equal(update.pill, '有更新')
  assert.equal(update.action, 'update')
  assert.equal(update.label, '一键更新')

  const restart = updateCardState({ restartRequired: true, restartPill: '待生效' })
  assert.equal(restart.kind, 'restart')
  assert.equal(restart.pill, '待生效')
  assert.equal(restart.action, 'restart')
  assert.equal(restart.label, '立即生效')

  const remoteRestart = updateCardState({ restartRequired: true, restartPill: '插件待重启 DSH', restartAction: 'none' })
  assert.equal(remoteRestart.kind, 'restart')
  assert.equal(remoteRestart.action, 'none')
  assert.equal(remoteRestart.disabled, true)

  const current = updateCardState({ known: true })
  assert.equal(current.kind, 'current')
  assert.equal(current.pill, '已是最新')
  assert.equal(current.disabled, true)

  const checkFailed = updateCardState({ failed: true })
  assert.equal(checkFailed.kind, 'failed')
  assert.equal(checkFailed.pill, '检查失败')
  assert.equal(checkFailed.action, 'recheck')
})

test('a running update and a pending plugin restart keep the update trigger honest', async () => {
  const { updateTriggerState, isUsableUpdateStatus } = await import('../packages/tether-ui/src/app.js')
  assert.equal(isUsableUpdateStatus({ cancelled: true }), false, 'cancelled status polls cannot satisfy restart watchers')
  assert.equal(isUsableUpdateStatus({ ok: true, restart_required: false }), true)
  const current = { localPlugin: { current_version: '0.2.24', latest_version: '0.2.24', update_available: false } }
  assert.equal(updateTriggerState(current, {}, false, null, true), 'checking',
    'a running device update must not flash intermediate card states')
  assert.equal(updateTriggerState(
    { localPlugin: { current_version: '0.2.24', latest_version: '0.2.24', runtime_version: '0.2.23', update_available: false } },
    {}
  ), 'available', 'a loaded plugin older than the installed profile is not current')
})

test('one refresh normalizes latest versions within each component', async () => {
  const { normalizeUpdateLatest, updateNeededFor, isVersionNewer } = await import('../packages/tether-ui/src/app.js')
  const info = {
    app: null,
    localPlugin: { current_version: '0.2.24', latest_version: '0.2.26', update_available: true },
    devices: {
      laptop: {
        app: { current_version: '0.2.25', latest_version: '0.2.25', update_available: false },
        node: { current_version: '0.2.25', latest_version: '0.2.26', update_available: true },
        plugin: { current_version: '0.2.25', latest_version: '0.2.26', update_available: true }
      },
      desktop: {
        app: { current_version: '0.2.26', latest_version: '0.2.26', update_available: false },
        node: { current_version: '0.2.26', latest_version: '0.2.25', update_available: false }
      }
    }
  }
  const normalized = normalizeUpdateLatest(info)
  assert.equal(normalized.devices.laptop.app.latest_version, '0.2.26')
  assert.equal(normalized.devices.laptop.app.update_available, true)
  assert.equal(normalized.devices.desktop.node.latest_version, '0.2.26')
  assert.equal(normalized.devices.desktop.node.update_available, false)
  assert.equal(normalized.localPlugin.latest_version, '0.2.26')
  const mixed = normalizeUpdateLatest({
    localPlugin: { current_version: '0.2.26', latest_version: '0.2.27', update_available: true },
    devices: { d: { app: { current_version: '0.2.26', latest_version: '0.2.26', update_available: false } } }
  })
  assert.equal(mixed.devices.d.app.latest_version, '0.2.26', 'component versions remain scoped')
  assert.equal(mixed.devices.d.app.update_available, false)
  const splitRelease = normalizeUpdateLatest({
    devices: { laptop: {
      app: { current_version: '4.5.0', latest_version: '4.6.0', update_available: true },
      node: { current_version: '4.5.0', latest_version: '4.6.0', update_available: true },
      plugin: { current_version: '0.2.90', latest_version: '0.2.93', update_available: true }
    } }
  })
  assert.equal(splitRelease.devices.laptop.plugin.latest_version, '0.2.93')
  assert.equal(splitRelease.devices.laptop.plugin.update_available, true)
  assert.equal(splitRelease.devices.laptop.app.latest_version, '4.6.0')
  assert.equal(splitRelease.devices.laptop.node.latest_version, '4.6.0')
  const retryStatus = { current_version: '4.6.0', installed_version: '4.6.0', latest_version: '4.6.0', update_available: true, restart_required: true }
  const retry = normalizeUpdateLatest({
    devices: { laptop: { app: { ...retryStatus } } }
  }).devices.laptop.app
  assert.equal(retry.update_available, true, 'pending APP restart keeps same-version retry available')
  assert.equal(isVersionNewer('0.2.26', '0.2.25'), true)
  assert.equal(isVersionNewer('0.2.26', '0.2.26'), false)
  assert.equal(updateNeededFor({ current_version: '0.2.26', latest_version: '0.2.26', update_available: false }), false)
  assert.equal(updateNeededFor({ current_version: '0.2.24', latest_version: '0.2.26', update_available: false }), true)
  assert.equal(updateNeededFor({ update_available: true }), true)
})

test('the native surface slow banner only exists while the frame is loading', () => {
  const start = shared.indexOf('function NativeSurface(')
  const end = shared.indexOf('function isSafeNativeSurfaceUrl')
  assert.ok(start > 0 && end > start)
  const surface = shared.slice(start, end)
  assert.match(surface, /currentState\.status !== 'document-loading'\) \{\r?\n\s+setSlow\(false\)/)
  assert.match(surface, /slow && currentState\.status === 'document-loading'/)
  assert.doesNotMatch(surface, /slow \? h\('div'/)
})

test('permissions, settings and account share the activity bar footer', () => {
  assert.match(shared, /button\('permissions', '文件权限', 'shield', onPermissions, permissionsOpen\)/)
  assert.match(shared, /button\('settings', '设置', 'gear', onAppSettings, appSettingsOpen\)/)
  assert.doesNotMatch(shared, /tether-account-bar/)
  assert.match(shared, /onClick: onAccount/)
  assert.match(shared, /onPermissions: \(\) => openIndependentPanel\('settings', \{ section: 'permissions', deviceId \}\)/)
  assert.match(shared, /onAppSettings: \(\) => openIndependentPanel\('settings', \{ section: 'general' \}\)/)
  assert.match(shared, /onAccount: \(\) => desktopAuthRequired && !workbenchAuthReady \? loginHub\(\)\s*: openIndependentPanel\('settings', \{ section: 'account' \}\)/)
  assert.match(shared, /openIndependentPanel\('settings', \{ section: 'connection' \}\)/)
  assert.match(shared, /onSectionChange: \(section\) => openIndependentPanel\('settings', \{ section \}\)/)
  assert.doesNotMatch(settingsPanel, /animated: !standalone/)
  assert.match(settingsPanel, /key: 'pane:' \+ current\.id, className: 'tether-scroll tether-pane-enter'/)
  // Glyph artwork lives in its own module (tether-glyph.js) and app.js only draws it via createGlyph.
  assert.match(shared, /import \{ createGlyph \} from '\.\/tether-glyph\.js'/)
  assert.match(shared, /const Glyph = createGlyph\(React\)/)
  assert.match(shared, /\}, h\(Glyph, \{ name: icon, size: 18 \}\)\)/)
  assert.match(tetherGlyph, /gear: \[/)
  assert.match(tetherGlyph, /viewBox: '0 0 24 24'/)
  assert.match(tetherGlyph, /strokeLinecap: 'round'/)
})

test('a first web login leaves the default server address unset until configured', async () => {
  const { createWebHost } = await import('../packages/tether-ui/src/hosts/web.js')
  assert.equal((await createWebHost().connectionInfo()).address, '')
  assert.equal((await createWebHost().connectionInfo('https://hub.example')).address, 'https://hub.example')
})

test('settings exposes an edge-gated update section for local and remote devices', () => {
  assert.match(settingsPanel, /\{ id: 'update', label: '更新', render: \(\) => updateSection \}/)
  assert.match(settingsPanel, /const updateRow = \(row, index\) => \{/)
  assert.match(settingsPanel, /const chips = \(row\.products \|\| \[\]\)\.map/)
  assert.doesNotMatch(settingsPanel, /versionText/)
  assert.doesNotMatch(settingsPanel, / → /)
  assert.match(settingsPanel, /borderTop: index \? '1px solid ' \+ line : 0/)
  assert.match(settingsPanel, /name: 'download'/)
  assert.match(shared, /const settingsUpdate = \(\(\) => \{/)
  assert.match(shared, /if \(edge\.from === localId\) connected\.add\(edge\.to\)/)
  assert.match(shared, /if \(edge\.to === localId\) connected\.add\(edge\.from\)/)
  assert.match(shared, /connected\.has\(item\.device_id\)/)
  assert.match(shared, /update: settingsUpdate/)
  assert.match(shared, /product === 'desktop' \? \['app', 'node'\] : \['plugin'\]/)
  // Remote rows paint APP and Node chips side by side whenever the Node version is known.
  assert.match(shared, /\.\.\.\(hasApp \? \['app'\] : \[\]\), \.\.\.\(caps\.node_version \? \['node'\] : \[\]\)/)
})

test('APP-facing device updates exclude the separately managed DSH plugin', async () => {
  const { deviceUpdateComponents } = await import('../packages/tether-ui/src/app.js')
  assert.deepEqual(deviceUpdateComponents({ dsh_surface: true, app_version: '0.4.2' }), ['node', 'app'])
  assert.deepEqual(deviceUpdateComponents({ dsh_surface: true }), ['node'])
  assert.deepEqual(deviceUpdateComponents({ app_installed: true }), ['node', 'app'])
  assert.deepEqual(deviceUpdateComponents({ app_installed: false, app_version: '0.4.2' }), ['node'])
  assert.deepEqual(deviceUpdateComponents({ installed_products: ['app'] }), ['node', 'app'])
  // The device card lists node (unless app-managed) plus app; the DSH plugin stays excluded.
  assert.match(shared, /const componentNames = \[\.\.\.\(nodeUpdateManaged \? \[\] : \['node'\]\), \.\.\.\(hasApp \? \['app'\] : \[\]\)\]/)
  assert.match(shared, /const infos = componentNames\.map\(\(component\) => component === 'node' \? node : app\)/)
})

test('the network detail panel floats over the canvas instead of resizing it', () => {
  const graph = shared.slice(shared.indexOf('function NetworkGraph('), shared.indexOf('function NetworkLinkSwitch('))
  const detail = shared.slice(shared.indexOf('function NetworkDetailPanel('), shared.indexOf('function NetworkLinksManager('))
  const canvasStart = shared.indexOf("'data-network-canvas': true")
  const canvas = shared.slice(canvasStart, shared.indexOf('deviceContext\n', canvasStart))
  assert.match(detail, /position: 'absolute', top: 8, right: 26, bottom: 26, width: 'var\(--tether-network-detail-width\)'/)
  assert.match(canvas, /position: 'relative'/)
  assert.match(canvas, /visibility: networkListWide \? 'hidden' : 'visible'/)
  assert.match(canvas, /h\(NetworkGraph, \{[\s\S]*?\}\)\s*\),\s*h\(NetworkDetailPanel/)
  const projection = graph.slice(graph.indexOf('const compact ='), graph.indexOf('const startPan ='))
  const project = new Function('stageSize', 'nodes', 'zoom', 'detailOpen', [
    `const mode = (${networkNodeMode.toString()})(zoom, nodes.length)`,
    'const devices = nodes, posZoom = zoom, pan = { x: 0, y: 0 }',
    'const clamp = (n, min, max) => Math.min(max, Math.max(min, n))',
    projection,
    'return nodes.map(screen)'
  ].join('\n'))
  const nodes = [{ x: 50, y: 50 }, { x: 24, y: 30 }, { x: 80, y: 65 }]
  for (const stageSize of [{ w: 360, h: 260 }, { w: 900, h: 600 }]) {
    for (const zoom of [0.6, 1, 1.3]) {
      assert.deepEqual(project(stageSize, nodes, zoom, true), project(stageSize, nodes, zoom, false))
    }
  }
})

test('the network layout is radial and keeps motion state across page switches', () => {
  assert.match(shared, /tether\.network\.positions\.v3/)
  assert.match(shared, /const angles = remotes\.length === 2\s*\n\s*\? \[210, 330\]/)
  assert.match(shared, /function animate\(\)/)
  assert.match(shared, /vx: valid && Number\.isFinite\(saved\.vx\)/)
  assert.match(shared, /vx: Math\.round\(\(node\.vx \|\| 0\) \* 10000\)/)
  assert.match(shared, /saveStoredPositions\(centerIdRef\.current, nodesRef\.current\)/)
  assert.equal(networkNodeMode(0.8, 13), 'dot')
  assert.equal(networkNodeMode(0.8, 4), 'pill')
  assert.equal(networkNodeMode(1.12, 4), 'glass')
  const list = [{ x: 50, y: 50, vx: 0, vy: 0 }, { x: 95, y: 50, vx: 0, vy: 0 }]
  assert.ok(stepNetworkSprings(list, list[0], null))
  assert.ok(list[0].x > 50 && list[1].x < 95)
  const held = { x: 98, y: 50, vx: 0, vy: 0 }
  const center = { x: 50, y: 50, vx: 0, vy: 0 }
  stepNetworkSprings([center, held], center, held)
  assert.ok(center.x > 50)
  assert.equal(held.x, 98)
})

test('the login screen exits the DSH panel and hides the server override', () => {
  assert.match(connectionPanel, /function LoginScreen\(\{ defaultUrl = '', defaultEmail = '', onLogin, onExit(?:, embedded = false)? \}\)/)
  assert.doesNotMatch(connectionPanel, /fieldRow\('服务器地址'/)
  assert.match(connectionPanel, /const server = cleanUrl\(defaultUrl \|\| DEFAULT_SERVER\)/)
  assert.match(connectionPanel, /tether-login-visual/)
  assert.match(connectionPanel, /function LoginNetwork\(\)/)
  assert.match(connectionPanel, /requestAnimationFrame\(step\)/)
  assert.match(connectionPanel, /const \[view, setView\] = React\.useState\('login'\)/)
  assert.match(connectionPanel, /const pane = \(name, active, offset, children\)/)
  assert.match(connectionPanel, /'data-pane': name/)
  assert.match(connectionPanel, /height: 344/)
  assert.match(connectionPanel, /switchView\('invite'\)/)
  assert.match(connectionPanel, /switchView\('login'\)/)
  assert.doesNotMatch(connectionPanel, /返回 DSH/)
  assert.match(shared, /onExit: host && host\.kind === 'dsh'/)
  assert.match(plugin, /host\.exitPanel = \(\) =>/)
  assert.match(plugin, /exitPanel = \(\) =>/)
})

test('local DSH can be started or installed from settings and the surface error state', () => {
  assert.match(settingsPanel, /'启动 DSH'/)
  assert.match(settingsPanel, /'安装 DSH'/)
  assert.match(shared, /const dshRelevant =/)
  assert.ok(shared.includes("['descriptor_missing', 'host_unreachable', 'descriptor_invalid', 'node_update_required']"))
  assert.ok(shared.includes("runDsh('dsh_install')") && shared.includes("runDsh('dsh_start')"))
  assert.match(shared, /\/fs\/' \+ action/)
})

test('the app keeps the three most recent surfaces mounted instead of re-downloading them', () => {
  assert.match(shared, /function SurfaceDeck/)
  assert.match(shared, /h\(SurfaceDeck, \{ devices:/)
  assert.match(shared, /tether\.recentSurfaces/)
  assert.match(shared, /preload: true/)
  assert.match(shared, /layered: true/)
  assert.match(shared, /mountedRef\.current\.filter\(\(id\) => wanted\.includes\(id\)\)/)
  assert.match(shared, /ids = ids\.slice\(-2\)[\s\S]*?ids\.push\(wanted\[0\]\)/)
  assert.match(shared, /visibility: visible \? 'visible' : 'hidden'/)
  assert.doesNotMatch(shared, /visible && id === deviceId \? 'flex' : 'none'/)
  assert.match(shared, /tether-surfaces-pref/)
  assert.match(settingsPanel, /tether\.keepSurfaces/)
  assert.match(settingsPanel, /最多 3 台/)
  assert.doesNotMatch(shared, /function SurfaceWarmup/)
})

test('the app host reads app-context from its own origin', () => {
  assert.match(shared, /fetch\(BASE \+ '\/app-context'/)
  assert.doesNotMatch(shared, /fetch\(ACTIVE_BASE \+ '\/app-context'/)
})

test('legacy node responses without device_id remain valid', async () => {
  const { responseBelongsToDevice } = await import('../packages/tether-ui/src/app.js')
  assert.equal(responseBelongsToDevice({ device_id: 'A' }, 'A'), true)
  assert.equal(responseBelongsToDevice({ device_id: 'B' }, 'A'), false)
  assert.equal(responseBelongsToDevice({ path: 'x' }, 'A'), true, 'released nodes do not echo device_id')
  assert.equal(responseBelongsToDevice(null, 'A'), false)
  assert.equal(responseBelongsToDevice({}, ''), false)
})


test('the target picker can expand the explorer tree', () => {
  // The tree belongs to the shared pick dialog now; DSH only feeds it the
  // target-device roots and listings.
  const picker = fs.readFileSync(path.join(root, 'packages/tether-ui/src/tether-folder-pick-dialog.js'), 'utf8')
  assert.match(picker, /h\(TargetFileExplorer, \{/)
  assert.match(picker, /onRoot: \(next\) => \{ void enter\(next\) \}/)
  assert.match(picker, /onPath: \(next\) => \{ void enter\(next\) \}/)
  assert.match(dshHost, /loadRoots: \(\) => bridge\.getRoots\(\)/)
  assert.match(dshHost, /listDirectory: \(path\) => bridge\.listDirectory\(path\)/)
  assert.doesNotMatch(dshHost, /treeChildren/, 'DSH keeps no second explorer tree')
  assert.match(targetExplorer, /const treeRow =/)
  assert.match(targetExplorer, /onToggleTree\(item\)/)
  assert.match(targetExplorer, /onRoot\(item\.path, \{ fromTree: true \}\)/)
  assert.doesNotMatch(targetExplorer, /onToggleTree && item\.dir/, 'the arrow is part of the unified row, not a separate button')
})

test('one directory cache serves every explorer entry point', async () => {
  const cache = await import('../packages/tether-ui/src/file-cache.js')
  cache.clearDirectoryCache()
  let calls = 0
  const load = async () => { calls += 1; return [{ name: 'a.txt', path: 'C:\\x\\a.txt', dir: false, size: 1 }] }
  const [first, second] = await Promise.all([
    cache.loadDirectory({ deviceId: 'D1', path: 'C:\\x', load }),
    cache.loadDirectory({ deviceId: 'D1', path: 'C:\\x\\', load })
  ])
  assert.equal(calls, 1, 'concurrent readers share one listing request')
  assert.equal(first, second)
  assert.equal(cache.peekDirectory('D1', 'C:/x').length, 1, 'normalized Windows paths share a key')
  await cache.loadDirectory({ deviceId: 'D1', path: 'C:\\x', load, fresh: true })
  assert.equal(calls, 2, 'an explicit refresh bypasses the cache')
  cache.invalidateDirectory('D1', 'C:\\x')
  assert.equal(cache.peekDirectory('D1', 'C:\\x'), null)
  cache.clearDirectoryCache()
})

test('mapped DSH directory picks route to the Tether host explorer only under tether_native', () => {
  const snippet = fs.readFileSync(path.join(root, 'tether/node/tether_dsh_directory_flow.js'), 'utf8').replace(/\r\n/g, '\n')
  const indented = snippet.trimEnd().split('\n').map((line) => (line ? '            ' + line : line)).join('\n')
  assert.ok(snippet.includes('tether-host-directory-flow v2'), 'bridge carries the version marker')
  assert.ok(plugin.includes(indented), 'plugin bundle embeds the same bridge the proxy injects')
  assert.match(snippet, /searchParams\.has\('tether_native'\)/, 'desktop-direct DSH keeps its own picker')
  assert.match(snippet, /conversation\.hero\.workspace\.directoryFlow/)
  assert.match(snippet, /sidebar\.workspaces\.directoryFlow/)
  assert.match(snippet, /priority: -1000/)
  assert.match(snippet, /tether_action: 'pick_folder'/)
  const py = fs.readFileSync(path.join(root, 'tether/node/native_surface.py'), 'utf8').replace(/\r\n/g, '\n')
  const anchor = py.match(/DIRECTORY_FLOW_ANCHOR = "(.+)"/)[1]
  assert.equal(plugin.split(anchor).length - 1, 1, 'proxy anchor stays unique in the bundle')
  assert.ok(py.includes('tether_dsh_directory_flow.js'), 'proxy reads the shared snippet file')
  // 宿主侧：webview hash 与 iframe postMessage 双通道、闭集校验、复用同一选择对话框。
  assert.match(shared, /guest\.addEventListener\('did-navigate-in-page'/)
  assert.match(shared, /params\.get\('tether_action'\) !== 'pick_folder'/)
  assert.match(shared, /pick_kind/)
  assert.match(shared, /pick_multiple/)
  assert.match(shared, /data\.type !== 'tether:pick-folder'/)
  assert.match(shared, /event\.source !== frame\.contentWindow/)
  assert.match(shared, /tether:pick-folder-result/)
  assert.match(shared, /h\(TetherFolderPickDialog/)
  assert.match(shared, /import \{ TetherFolderPickDialog \} from '\.\/tether-folder-pick-dialog\.js'/)
  const picker = fs.readFileSync(path.join(root, 'packages/tether-ui/src/tether-folder-pick-dialog.js'), 'utf8')
  assert.match(picker, /export function TetherFolderPickDialog/)
  const agents = fs.readFileSync(path.join(root, 'packages/tether-ui/src/agents-page.js'), 'utf8')
  assert.match(agents, /import \{ TetherFolderPickDialog \} from '\.\/tether-folder-pick-dialog\.js'/)
  assert.doesNotMatch(agents, /export function TetherFolderPickDialog/)
})

test('Hub outage keeps only the local device available without inventing Hub identity', () => {
  const fallback = hubUnavailableLocalState(null, 'DEVICE-LOCAL', 'Windows')
  assert.deepEqual(fallback.devices.map((item) => item.device_id), ['DEVICE-LOCAL'])
  assert.equal(fallback.devices[0].online, true)
  assert.equal(fallback.user, null)
  assert.equal(fallback.hubUnavailable, true)
  assert.equal(hubUnavailableLocalState({ devices: [{ device_id: 'DEVICE-REMOTE' }] }, 'DEVICE-LOCAL'), null)
  assert.equal(hubUnavailableLocalState(null, 'LAPTOP-01', 'Windows', true), null,
    'an unpaired external Node cannot advertise an offline local surface')
  assert.equal(deviceAfterLocalIdentity('', 'DEVICE-LOCAL', false, undefined), 'DEVICE-LOCAL')
})

test('auth status retries back off to a five-minute ceiling and reset on recovery', () => {
  assert.deepEqual([30000, 60000, 120000, 240000, 300000, 300000, 300000], [
    authRetryDelayMs(15000), authRetryDelayMs(30000), authRetryDelayMs(60000),
    authRetryDelayMs(120000), authRetryDelayMs(240000), authRetryDelayMs(300000),
    authRetryDelayMs(300000)
  ])
  assert.equal(authRetryDelayMs(300000, true), 15000)
})

test('SurfaceDeck mounts only the local target while Hub authentication is unavailable', () => {
  assert.match(shared, /function SurfaceDeck\(\{[^}]*localOnly = false[^}]*\}\)/)
  assert.match(shared, /const mountedIds = localOnly \? \[localDeviceId\]/)
  assert.match(shared, /const deviceSnapshot = state \|\| hubUnavailableLocalState\(state, appLocalDevice, desktopPlatform, localRequiresHub\)/)
  assert.match(shared, /localOnly: !!deviceSnapshot\?\.hubUnavailable/)
  assert.match(shared, /!deviceSnapshot \? h\('div'/)
  assert.match(shared, /if \(localOnly\) \{\s*return [^\n]+code: 'surface_error'/)
})

test('deviceAfterLocalIdentity keeps a user-selected device', () => {
  const devices = [{ device_id: 'LOCAL' }, { device_id: 'REMOTE' }]
  assert.equal(deviceAfterLocalIdentity('REMOTE', 'LOCAL', true, devices), 'REMOTE')
  assert.equal(deviceAfterLocalIdentity('REMOTE', 'LOCAL', false, devices), 'LOCAL')
})

const settingsHub = 'https://hub.test'
const deviceState = (...ids) => ({
  user: { user_id: 'tester' },
  devices: ids.map((device_id) => ({ device_id, online: true })),
  edges: [], sessions: [], runs: []
})

function settingsHookRenderer() {
  const hooks = []
  let cursor, effects, changed
  const dependenciesChanged = (prior, deps) => !prior || !deps || deps.some((value, index) => !Object.is(value, prior.deps[index]))
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children: children.flat() }),
    useState(initial) {
      const slot = cursor++
      const hook = hooks[slot] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [hook.value, (update) => {
        const next = typeof update === 'function' ? update(hook.value) : update
        changed ||= !Object.is(next, hook.value)
        hook.value = next
      }]
    },
    useRef(initial) { return hooks[cursor++] ??= { current: initial } },
    useMemo(factory, deps) {
      const slot = cursor++
      if (dependenciesChanged(hooks[slot], deps)) hooks[slot] = { value: factory(), deps }
      return hooks[slot].value
    },
    useCallback: (callback, deps) => React.useMemo(() => callback, deps),
    useEffect(effect, deps) {
      const slot = cursor++
      if (dependenciesChanged(hooks[slot], deps)) effects.push(() => {
        hooks[slot]?.cleanup?.()
        hooks[slot] = { deps, cleanup: effect() }
      })
    }
  }
  React.useLayoutEffect = React.useEffect
  return {
    React,
    async render(App) {
      for (let round = 0; round < 12; round += 1) {
        cursor = 0
        effects = []
        changed = false
        const tree = App()
        effects.forEach((run) => run())
        await new Promise((resolve) => setImmediate(resolve))
        if (!changed) return tree
      }
      throw new Error('Settings state did not settle')
    },
    unmount() { hooks.forEach((hook) => hook?.cleanup?.()) }
  }
}

function settingsElement(node, matches) {
  if (!node || typeof node !== 'object') return
  if (matches(node)) return node
  for (const child of node.children) {
    const found = settingsElement(child, matches)
    if (found) return found
  }
}

async function mountSettingsWindow(t, { state, policyFor, audit = { status: 200, body: { entries: [] } } }) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const appContext = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(String(url), /\/app-context$/)
    return Response.json({ device: 'LOCAL' })
  })
  const storage = new Map([['tether.ui.device.v1:' + encodeURIComponent(settingsHub) + ':tester', 'SAVED']])
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL('https://app.test/?tether_window=settings&section=permissions&deviceId=REMOTE'),
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
  })
  const renderer = settingsHookRenderer()
  const { React } = renderer
  t.after(() => {
    renderer.unmount()
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
  })

  const requests = []
  let onWindowUpdate
  const host = {
    kind: 'app',
    apiBase: () => settingsHub,
    apiBases: () => [settingsHub],
    workbench: { authStatus: async () => ({ authenticated: true }) },
    panelWindows: {
      onUpdate(callback) {
        onWindowUpdate = callback
        return () => { onWindowUpdate = null }
      }
    },
    async hubRequest(request) {
      requests.push(request)
      const { path, method, body } = request
      if (path === '/api/state') return { status: 200, body: await state() }
      if (path.endsWith('/policy')) {
        return { status: 200, body: method === 'POST' ? body : await policyFor(path.split('/')[3]) }
      }
      if (path.endsWith('/audit?limit=200')) return audit
      return { status: 404, body: {} }
    }
  }
  const { App } = createTetherPanel({ React, Native: createWebNative(React), host })
  let props
  const act = async (action) => {
    action?.()
    const tree = await renderer.render(App)
    props = settingsElement(tree, (node) => node.props?.renderDevicePermissions)?.props
  }
  await act()
  const findPermission = (matches) => settingsElement(props.renderDevicePermissions(), matches)
  return {
    act, requests,
    updates: () => props.update,
    tick: (ms) => act(() => t.mock.timers.tick(ms)),
    updateTarget: (deviceId) => act(() => onWindowUpdate({ kind: 'settings', deviceId })),
    target: () => props.permissionsDevicePicker?.props.value,
    save: () => findPermission((node) => node.type === 'button' && node.children.includes('保存权限')).props,
    hasRoot: (path) => !!findPermission((node) => node.props?.title === path),
    hasCustomMode: () => !!findPermission((node) => node.props?.role === 'radio'
      && node.props['aria-checked'] && settingsElement(node,
        (child) => child.type === 'strong' && child.children.includes('自定义（仅可写根目录）'))),
    auditLoading: () => !!findPermission((node) => node.children.includes('正在读取审计…')),
    localSyncs: () => appContext.mock.callCount(),
    policiesRead: () => requests.filter(({ method, path }) => method === 'GET' && path.endsWith('/policy')).map(({ path }) => path)
  }
}

test('opening updates coalesces focus events and skips an unreachable remote desktop', async (t) => {
  const state = deviceState('LOCAL', 'REMOTE')
  state.edges = [{ from: 'LOCAL', to: 'REMOTE' }]
  Object.assign(state.devices[1], { owner_id: 'tester', capabilities: {
    node_version: '1.0.2', node_self_update_enabled: true, plugin_version: '1.0.2',
    app_installed: true, app_version: '1.0.4', app_update_owner: 'electron_updater', app_update_bridge_available: false
  } })
  const ui = await mountSettingsWindow(t, { state: () => state, policyFor: () => ({ mode: 'default' }) })
  const reads = () => ui.requests.filter(r => r.path.startsWith('/api/devices/REMOTE/updates?'))
    .map(r => new URL(r.path, settingsHub).searchParams.get('component')).sort()
  const key = () => ui.updates().devices.find(row => row.id === 'REMOTE').updateAction.props.refreshKey
  const initial = key()
  ui.requests.length = 0
  await ui.act(() => {
    ui.updates().onRefresh('open')
    ui.updates().onRefresh()
    ui.updates().onRefresh()
  })
  assert.deepEqual(reads(), ['node', 'plugin'])
  assert.equal(key(), initial)
  await ui.act(() => ui.updates().onRefresh())
  assert.equal(key(), initial + 1)
})

test('the first state response keeps the settings URL target ahead of saved and local devices', async (t) => {
  const firstState = Promise.withResolvers()
  const ui = await mountSettingsWindow(t, {
    state: () => firstState.promise,
    policyFor: () => ({ mode: 'custom', allowed_roots: ['D:/remote'] })
  })
  assert.equal(ui.target(), 'REMOTE')
  assert.equal(ui.save().disabled, true)
  assert.ok(ui.localSyncs() > 0)
  await ui.act(() => firstState.resolve(deviceState('LOCAL', 'SAVED', 'REMOTE')))
  assert.equal(ui.target(), 'REMOTE')
  assert.deepEqual(ui.policiesRead(), ['/api/devices/REMOTE/policy'])
  assert.equal(ui.save().disabled, false)
})

test('a reused settings window keeps the new target through a roster refresh and a local identity sync', async (t) => {
  let roster = deviceState('LOCAL', 'SAVED', 'REMOTE')
  const ui = await mountSettingsWindow(t, {
    state: () => roster,
    policyFor: (id) => ({ mode: 'custom', allowed_roots: ['D:/' + id] })
  })
  await ui.updateTarget('NEXT')
  const syncsBeforeRefresh = ui.localSyncs()
  const stateReadsBeforeRefresh = ui.requests.filter(({ path }) => path === '/api/state').length
  await ui.tick(4000)
  assert.ok(ui.localSyncs() > syncsBeforeRefresh)
  assert.ok(ui.requests.filter(({ path }) => path === '/api/state').length > stateReadsBeforeRefresh)
  assert.equal(ui.target(), 'NEXT')
  assert.equal(ui.save().disabled, true)
  assert.deepEqual(ui.policiesRead(), ['/api/devices/REMOTE/policy'])

  roster = deviceState('LOCAL', 'NEXT')
  await ui.tick(2500)
  assert.equal(ui.target(), 'NEXT')
  assert.deepEqual(ui.policiesRead(), ['/api/devices/REMOTE/policy', '/api/devices/NEXT/policy'])
  assert.equal(ui.save().disabled, false)
  assert.ok(ui.hasRoot('D:/NEXT'))
})

test('a loaded policy fills the form and can be saved while audit is delayed or fails', async (t) => {
  const policy = Promise.withResolvers()
  const audit = Promise.withResolvers()
  const ui = await mountSettingsWindow(t, {
    state: () => deviceState('LOCAL', 'REMOTE'),
    policyFor: () => policy.promise,
    audit: audit.promise
  })
  assert.ok(ui.requests.some(({ path }) => path === '/api/devices/REMOTE/audit?limit=200'))
  assert.equal(ui.save().disabled, true)
  await ui.act(() => policy.resolve({ mode: 'custom', allowed_roots: ['D:/shared'] }))
  assert.ok(ui.hasCustomMode())
  assert.ok(ui.hasRoot('D:/shared'))
  assert.ok(ui.auditLoading())
  assert.equal(ui.save().disabled, false)

  await ui.act(() => { void ui.save().onClick() })
  assert.deepEqual(ui.requests.find(({ method, path }) => method === 'POST' && path.endsWith('/policy')), {
    path: '/api/devices/REMOTE/policy',
    method: 'POST',
    body: { mode: 'custom', allowed_roots: ['D:/shared'] }
  })
  assert.equal(ui.save().disabled, false)
  await ui.act(() => audit.resolve({ status: 503, body: { error: 'audit unavailable' } }))
  assert.equal(ui.save().disabled, false)
})

test('target-local policy can be inspected remotely and saved on its own node', async (t) => {
  const ui = await mountSettingsWindow(t, {
    state: () => deviceState('LOCAL', 'REMOTE'),
    policyFor: (id) => ({ mode: 'custom', allowed_roots: ['D:/' + id], management_scope: 'target_local' })
  })
  assert.ok(ui.hasCustomMode())
  assert.ok(ui.hasRoot('D:/REMOTE'))
  assert.equal(ui.save().disabled, true)
  await ui.act(() => { void ui.save().onClick() })
  assert.ok(!ui.requests.some(({ method, path }) => method === 'POST' && path.endsWith('/policy')))

  await ui.updateTarget('LOCAL')
  assert.equal(ui.save().disabled, false)
  await ui.act(() => { void ui.save().onClick() })
  assert.deepEqual(ui.requests.find(({ method, path }) => method === 'POST' && path.endsWith('/policy')), {
    path: '/api/devices/LOCAL/policy',
    method: 'POST',
    body: { mode: 'custom', allowed_roots: ['D:/LOCAL'] }
  })
})

test('DSH status capsule stays hidden when logged in without updates and anchors bottom-right with dismiss support', async () => {
  const { resolveDshStatusCapsuleState, shouldKeepNativeSurfaceDuringTransientOffline } = await import('../packages/tether-ui/src/app.js')
  const hiddenLoggedIn = resolveDshStatusCapsuleState({
    online: true, visible: true, grantId: 'g1', bindingUnavailable: false,
    accountInstance: { profile: 'desktop', pid: 1, port: 2 },
    loginState: 'logged_in', hasLoginControl: false, hasUpdateAction: false, installing: false, error: '',
    deviceId: 'DESKTOP-LOCAL'
  })
  assert.equal(hiddenLoggedIn.visible, false)
  assert.equal(hiddenLoggedIn.rightPx, 14)

  const updatePrompt = resolveDshStatusCapsuleState({
    online: true, visible: true, grantId: 'g1', bindingUnavailable: false,
    accountInstance: { profile: 'desktop', pid: 1, port: 2 },
    loginState: 'logged_in', hasLoginControl: false, hasUpdateAction: true, installing: false, error: '',
    deviceId: 'DESKTOP-LOCAL', upgradeStage: 'upgrade_ready', candidateVersion: '0.2.3'
  })
  assert.equal(updatePrompt.visible, true)
  assert.equal(updatePrompt.mode, 'status')
  assert.equal(updatePrompt.rightPx, 14)
  assert.equal(updatePrompt.bottomPx, 12)

  const dismissed = resolveDshStatusCapsuleState({
    online: true, visible: true, grantId: 'g1', bindingUnavailable: false,
    accountInstance: { profile: 'desktop', pid: 1, port: 2 },
    loginState: 'logged_in', hasLoginControl: false, hasUpdateAction: true, installing: false, error: '',
    dismissedKey: updatePrompt.dismissKey,
    deviceId: 'DESKTOP-LOCAL', upgradeStage: 'upgrade_ready', candidateVersion: '0.2.3'
  })
  assert.equal(dismissed.visible, false)
  assert.equal(dismissed.mode, 'dismissed')

  assert.equal(shouldKeepNativeSurfaceDuringTransientOffline({
    online: false, offlineGrace: false, isLocalApp: true,
    state: { localDirect: true, status: 'native-document-loaded' }
  }), true)
  assert.equal(shouldKeepNativeSurfaceDuringTransientOffline({
    online: false, offlineGrace: false, isLocalApp: false,
    state: { localDirect: false, status: 'native-document-loaded' }
  }), false)
  assert.match(shared, /if \(localDirectActive\) return \(\) => \{ current = false; controller\.abort\(\) \}/)
  assert.match(shared, /&& currentState\.deviceId === deviceId && effectiveOnline && !dshStopped && host\.kind === 'app'/)
})
