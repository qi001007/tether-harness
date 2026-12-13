import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const source = read('packages/tether-ui/src/app.js')
const mainSource = read('apps/tether-app/main.js')
const preloadSource = read('apps/tether-app/preload.js')
const dshHostSource = read('packages/tether-ui/src/hosts/dsh.js')
const updateServiceSource = read('apps/tether-app/update-service.js')
const updateHelperSource = read('apps/tether-app/update-helper.js')
const installAppSource = read('desktop/install-app.ps1')
const supervisorSource = read('apps/tether-app/supervisor.js')
const appCmdSource = read('apps/tether-app/Tether-App.cmd')
const appVbsSource = read('apps/tether-app/Tether-App.vbs')
const nodeAgentSource = read('tether/node/agent.py')
const appRestartSource = read('tether/node/app_restart.py')

test('a failed release lookup must not hide the version already running on the device', async () => {
  const { displayedUpdateVersion, updateInfoAfterCheck } = await import('../packages/tether-ui/src/app.js')
  const failed = updateInfoAfterCheck({ current_version: '0.5.17' }, { failed: true, error: 'timeout' })
  assert.equal(displayedUpdateVersion(failed, '1.0.1'), '1.0.1')
  assert.equal(displayedUpdateVersion(failed, ''), '0.5.17')
  assert.equal(displayedUpdateVersion({ current_version: '1.0.1' }, '0.5.17'), '1.0.1')
  assert.equal(failed.check_error, 'timeout')
})

test('one click verifies the desktop target, then finishes downloads before the first install', () => {
  assert.match(source, /const appSummary = product === 'desktop' \? infoFor\('app'\)[\s\S]*?localAppUpdateForInstall\(appSummary, \(\) => readLocalAppUpdate\('status'\),\s*\(\) => updateAction\('app', 'check', undefined, null\)\)[\s\S]*?const appQuarantined = product === 'desktop' && updatePayloadQuarantined\('app', appCheck\)[\s\S]*?const appAdoptsNode = !appQuarantined && windowsAppUpdateAdoptsNode\(host, localDevice\?\.platform, appCheck\)/)
  assert.match(source, /const updateNode = localDevice\?\.capabilities\?\.node_self_update_enabled !== false && !appAdoptsNode[\s\S]*?const plan = product === 'desktop'\s*\? \[\.\.\.\(updateNode \? \[\{ component: 'node', scope: nodeScope \}\] : \[\]\), \.\.\.\(appQuarantined \? \[\] : \[\{ component: 'app', scope: null \}\]\)\]\s*: \[\{ component: 'localPlugin', scope: null \}\]/,
    'installer-owned Nodes and qualified Windows targets skip the independent Node download')
  assert.match(source, /for \(const step of plan\) \{[\s\S]*?prepared\[step\.component\] = await prepareUpdateComponent\(step\.component, step\.scope,\s*step\.component === 'app' \? appCheck : undefined\)/)
  assert.match(source, /const appTargetChanged = \(appAdoptsNode \|\| stagedAppId\)\s*&& prepared\.app\?\.expectedVersion !== appCheck\.latest_version\s*const stagedAppChanged = stagedAppId && prepared\.app\?\.preparedId !== stagedAppId/)
  assert.match(source, /if \(prepared\.app\?\.preparedId && \(appTargetChanged \|\| stagedAppChanged\)\)/)
  assert.match(source, /const order = product === 'desktop' \? \['node', 'app'\] : \['localPlugin'\]/)
  assert.match(source, /if \(!failure\) for \(const component of order\)/,
    'any failed prepare prevents applying the components that did prepare')
  assert.match(source, /const components = product === 'desktop' \? \['app', \.\.\.\(nodeUpdateManaged \? \[\] : \['node'\]\)\] : \['localPlugin'\]/,
    'the desktop card reflects installer-owned Node while DSH remains plugin-only')
  assert.match(source, /for \(const component of order\) \{[\s\S]*?const entry = prepared\[component\]/)
  assert.match(source, /if \(!entry \|\| entry\.failed \|\| entry\.current \|\| entry\.inProgress \|\| !entry\.preparedId\) continue/)
  assert.ok(source.indexOf('prepared[step.component] = await prepareUpdateComponent') < source.indexOf('for (const component of order)'),
    'all downloads finish before the first apply')
  assert.match(source, /if \(result\.restart_deferred === true\) \{[\s\S]*?if \(!prepared\.app \|\| !prepared\.app\.preparedId\)/,
    'a node held for the APP restart is not restarted on its own')
  assert.match(source, /const reconnected = await watchAppRestart\(nodeScope, entry\.authority, entry\.expectedVersion\)/,
    'the deferred Node restart is confirmed after APP reconnects')
  assert.match(source, /else if \(prepared\.node && !prepared\.node\.rollbackAttempted\s*&& \(prepared\.node\.applied \|\| prepared\.node\.restartPending\)\) \{\s*const nodeReady = await watchNodeRestart\(nodeScope, entry\.authority, prepared\.node\.expectedVersion, prepared\.node\.preparedId\)/,
    'the product checks Node after APP reconnect only while its transaction remains pending')
})

test('local APP install uses live prepared status without checking the feed again', async () => {
  const { localAppUpdateForInstall } = await import('../packages/tether-ui/src/app.js')
  const preparedId = 'a'.repeat(32)
  const current = {
    ok: true, source: 'electron-updater', current_version: '1.0.1', latest_version: '1.0.2',
    update_available: true, prepared: [{ prepared_id: preparedId }]
  }
  const failIfChecked = async () => assert.fail('a prepared install must not check the feed')
  assert.deepEqual(await localAppUpdateForInstall(null, async () => current, failIfChecked),
    { checked: current, preparedId })
  assert.deepEqual(await localAppUpdateForInstall(null, async () => ({ ...current, latest_version: '0.5.14' }), failIfChecked),
    { checked: { ...current, latest_version: '0.5.14' } })
  assert.deepEqual(await localAppUpdateForInstall(null, async () => ({ ...current, rollout_paused: true }), failIfChecked),
    { checked: { ...current, rollout_paused: true, update_available: false } })
  const checked = { current_version: '1.0.1', latest_version: '1.0.3', update_available: true }
  assert.deepEqual(await localAppUpdateForInstall({ ...current, latest_version: '1.0.3' }, async () => current,
    async () => checked), { checked })
  for (const status of [
    { ...current, stale: true },
    { ...current, from_cache: true },
    { ...current, manifest_source: 'disk-cache' },
    { ...current, latest_version: '1.0.1' },
    { ...current, prepared: [{ prepared_id: preparedId, to_version: '1.0.3' }] },
    { ...current, prepared: [{ prepared_id: 'incorrect' }] },
    { ...current, prepared: [] }
  ]) {
    assert.deepEqual(await localAppUpdateForInstall(current, async () => status, async () => checked), { checked })
  }
  assert.deepEqual(await localAppUpdateForInstall(current, async () => { throw new Error('status timeout') },
    async () => checked), { checked })
})

test('foreground APP install checks only through the local updater and refreshes its status on settlement', () => {
  assert.match(source, /action === 'check' && component === 'app' && !scope\) \{[\s\S]*?retryTransientUpdate\(\(\) => readLocalAppUpdate\('check'\)\)/)
  assert.match(source, /if \(action === 'prepare' && !\(component === 'app' && !scope && result\?\.source === 'electron-updater'\)\)/)
  assert.match(source, /checkLocalApp \? automaticUpdateCheck\('app', null, force\) : loadUpdateInfo\('app', 'status', undefined, null\)/)
  assert.match(source, /await refreshUpdateCenter\(true, product !== 'desktop'\)/)
})

test('desktop and web agree that an empty job response leaves an upgrade available', async () => {
  const { fetchApiJson, currentDeviceUpdateJob } = await import('../packages/tether-ui/src/app.js')
  const summary = { update_available: true, target_version: '1.0.0' }
  const { data } = await fetchApiJson('/api/devices/LAPTOP-01/update/job', {}, {
    hubRequest: async () => ({ status: 200, body: null })
  })
  assert.equal(data, null)
  assert.equal(currentDeviceUpdateJob(summary, {}), null)
  assert.equal(currentDeviceUpdateJob(summary, { job_id: 'old', status: 'error', target_version: '0.5.17' }), null)
})

test('only a fresh qualifying Windows App update can adopt the independent Node', async () => {
  const { windowsAppUpdateAdoptsNode } = await import('../packages/tether-ui/src/app.js')
  const host = { kind: 'app' }
  const platform = 'Windows-10-10.0.22631'
  const app = { source: 'electron-updater', current_version: '0.5.11', latest_version: '0.5.12', update_available: true }
  assert.equal(windowsAppUpdateAdoptsNode(host, platform, app), true)
  assert.equal(windowsAppUpdateAdoptsNode(host, 'win32', { ...app, latest_version: '0.5.13' }), true)
  assert.equal(windowsAppUpdateAdoptsNode(host, platform, { ...app, latest_version: '0.5.11' }), false)
  assert.equal(windowsAppUpdateAdoptsNode(host, platform, { ...app, latest_version: '1.0' }), false)
  assert.equal(windowsAppUpdateAdoptsNode(host, platform, { ...app, stale: true }), false)
  assert.equal(windowsAppUpdateAdoptsNode(host, platform, { ...app, source: 'node-zip' }), false)
  assert.equal(windowsAppUpdateAdoptsNode(host, platform, { ...app, update_available: false }), false)
  assert.equal(windowsAppUpdateAdoptsNode(host, 'Linux', app), false)
  assert.equal(windowsAppUpdateAdoptsNode({ kind: 'dsh' }, platform, app), false)
})

test('device update buttons submit in parallel and suppress a duplicate click in another view', async () => {
  const { MinimalUpdateButton, currentDeviceUpdateJob, deviceUpdateOrigin } = await import('../packages/tether-ui/src/app.js')
  const appDevice = { app_installed: true, node_self_update_enabled: true, node_update_owner: 'node' }
  const server = { app_installed: false, node_self_update_enabled: true, node_update_owner: 'node' }
  assert.equal(deviceUpdateOrigin(appDevice), 'app')
  assert.equal(deviceUpdateOrigin(server), 'node')
  assert.equal(deviceUpdateOrigin({ ...server, node_update_owner: 'bundle_installer' }), '')
  assert.equal(deviceUpdateOrigin({ ...server, node_self_update_enabled: false }), '')
  const calls = []
  const resolvers = []
  const api = (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) })
    return new Promise((resolve) => resolvers.push(resolve))
  }
  const render = (deviceId, originProduct, busy = false, job = null, available = true, deviceProgress = null) => {
    const state = [{ update_available: available, target_version: '0.5.12',
      ...(deviceId === 'LAPTOP-01' ? { expected_version: '0.5.12' } : {}) }, job, '', false, false]
    let index = 0
    const React = {
      useRef: (current) => ({ current }),
      useState() { const slot = index++; return [state[slot], (value) => { state[slot] = value }] },
      useEffect() {}
    }
    const h = (type, props, ...children) => ({ type, props, children })
    const rendered = MinimalUpdateButton({ React, h, api, deviceId, localDeviceId: 'DESKTOP-LOCAL',
      host: { kind: 'app', hubConfig: () => ({ url: 'https://hub.example/' }) }, C: {},
      originProduct, triggerLabel: '一键更新', busy, alwaysVisible: true, deviceProgress })
    const buttons = rendered?.children.filter((item) => item?.type === 'button') || []
    assert.ok(buttons.length <= 1)
    return { button: buttons[0], state }
  }
  assert.equal(render('CURRENT', 'node', false, null, false).button, undefined)
  assert.ok(render('LAPTOP-01', 'node', false, {}).button)
  const failedOldJob = { job_id: 'old-job', status: 'error', target_version: '0.5.11' }
  const laptop = render('LAPTOP-01', deviceUpdateOrigin(appDevice), false, failedOldJob)
  const duplicateLaptop = render('LAPTOP-01', deviceUpdateOrigin(appDevice))
  const headless = render('SERVER', deviceUpdateOrigin(server))
  const desktop = render('DESKTOP-LOCAL', deviceUpdateOrigin(appDevice))
  const desktopRequest = desktop.button.props.onClick()
  const laptopRequest = laptop.button.props.onClick()
  await duplicateLaptop.button.props.onClick()
  const headlessRequest = headless.button.props.onClick()
  assert.deepEqual(calls, [
    { url: '/api/devices/DESKTOP-LOCAL/update/apply', body: { origin_product: 'app' } },
    { url: '/api/devices/LAPTOP-01/update/apply', body: { origin_product: 'app', expected_version: '0.5.12' } },
    { url: '/api/devices/SERVER/update/apply', body: { origin_product: 'node' } }
  ])
  assert.equal(laptop.state[3], false, 'a remote download stays in the background')
  assert.equal(headless.state[3], false)
  assert.equal(desktop.state[3], false)
  resolvers.forEach((resolve) => resolve({ job_id: 'job', status: 'queued' }))
  await Promise.all([desktopRequest, laptopRequest, headlessRequest])
  const inProgress = render('SERVER', 'node', true, { job_id: 'job', status: 'downloading' }, false)
  assert.equal(inProgress.button.props['aria-label'], '查看更新状态')
  assert.equal(inProgress.button.props.disabled, false)
  const download = { job_id: 'job', status: 'downloading', progress: { percent: 20 } }
  const live = { phase: 'downloading', percent: 7 }
  assert.equal(render('SERVER', 'node', true, download, false, live).button.props.title, '下载更新包 7%')
  assert.match(render('SERVER', 'node', true, { ...download, status: 'applying' }, false, live).button.props.title, /20%$/)
  const restarting = { ...download, status: 'restarting', progress: { step: '重启 Node', percent: 65 } }
  const installed = { phase: 'installed', percent: 100 }
  assert.equal(render('SERVER', 'node', true, restarting, false, installed).button.props.title, '重启并验证 65%')
  const claimedLaptop = render('LAPTOP-01', 'app', true)
  assert.equal(claimedLaptop.button.props.disabled, true)
  await claimedLaptop.button.props.onClick()
  assert.equal(calls.length, 3)
  const runningOldJob = { ...failedOldJob, status: 'downloading' }
  assert.equal(currentDeviceUpdateJob({ update_available: true, target_version: '0.5.12' }, runningOldJob), runningOldJob)
  assert.equal(currentDeviceUpdateJob({ update_available: true, target_version: '0.5.11' }, failedOldJob), failedOldJob)
  assert.match(source, /topbarUpdateOrigin = host\?\.kind === 'dsh' \? 'plugin' : deviceUpdateOriginFor\(updateInfo, deviceId, selectedUpdateTarget\?\.capabilities\)/)
  assert.match(source, /originProduct: topbarUpdateOrigin,[\s\S]*?busy: deviceUpdateRunning\(deviceId\)/)
})

test('remote update progress follows Hub acceptance after the component is installed', async () => {
  const { deviceUpdateJobProgress } = await import('../packages/tether-ui/src/app.js')
  const installed = { phase: 'installed', percent: 100 }
  assert.equal(deviceUpdateJobProgress(null, installed).label, '')
  assert.equal(deviceUpdateJobProgress({ status: 'restarting', progress: { step: '重启 Node', percent: 65 } }, installed).label,
    '重启并验证 65%')
  assert.equal(deviceUpdateJobProgress({ status: 'waiting_reconnect', progress: { percent: 65 } }, installed).label,
    '等待回连验收 65%')
  assert.equal(deviceUpdateJobProgress({ status: 'done', progress: { percent: 100 } }, installed).label, '本次更新完成')
  assert.equal(deviceUpdateJobProgress({ status: 'done', components: ['app'], progress: { step: '更新完成', percent: 100 } }, installed).label,
    'APP 更新完成')
  assert.equal(deviceUpdateJobProgress({ status: 'done', components: ['node', 'plugin'], progress: { percent: 100 } }, installed).label,
    'Node、插件 更新完成')
  assert.equal(deviceUpdateJobProgress({ status: 'done', components: ['app', 'node'], progress: { step: '已是最新' } }, installed).label,
    '本次无需更新')
  assert.equal(deviceUpdateJobProgress({ status: 'error', progress: { percent: 65 } }, installed).label, '更新失败')
})

test('desktop settings only offers an update for an installed remote plugin owned by the current user', async () => {
  const { remotePluginUpdateAvailable } = await import('../packages/tether-ui/src/app.js')
  const laptop = { owner_id: 'owner', online: true, capabilities: { plugin_version: '0.2.93' } }
  const info = { current_version: '0.2.93', latest_version: '1.0.2', update_available: true }
  assert.equal(remotePluginUpdateAvailable(laptop, 'owner', info), true)
  assert.equal(remotePluginUpdateAvailable(laptop, 'shared-user', info), false)
  assert.equal(remotePluginUpdateAvailable({ ...laptop, online: false }, 'owner', info), false)
  assert.equal(remotePluginUpdateAvailable({ ...laptop, capabilities: {} }, 'owner', info), false)
  assert.equal(remotePluginUpdateAvailable(laptop, 'owner', { ...info, stale: true }), false)
  assert.equal(remotePluginUpdateAvailable(laptop, 'owner', { ...info, current_version: '1.0.2' }), false)
})

test('remote settings selects the next eligible component without rechecking a current APP to update Node', async () => {
  const { settingsRemoteDeviceUpdate } = await import('../packages/tether-ui/src/app.js')
  const capabilities = {
    app_version: '1.0.3', app_update_owner: 'electron_updater', app_update_bridge_available: true,
    node_version: '1.0.2', node_self_update_enabled: true, node_update_owner: 'node', plugin_version: '0.2.93'
  }
  const target = { owner_id: 'owner', online: true, capabilities }
  const current = { current_version: '1.0.3', latest_version: '1.0.3', update_available: false }
  const node = { ...current, current_version: '1.0.2', update_available: true }
  const plugin = { ...current, current_version: '0.2.93', update_available: true }
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'owner', { app: current, node, plugin }).pending, ['node', 'plugin'])
  assert.equal(settingsRemoteDeviceUpdate(target, 'owner', { app: current, node, plugin }).origin, 'node')
  assert.equal(settingsRemoteDeviceUpdate(target, 'owner', { app: current, node: current, plugin }).origin, 'plugin')
  const fleetOnly = { ...node, device_latest_version: '1.0.2', device_update_available: false }
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'owner', { app: fleetOnly, node: current, plugin }).pending, ['plugin'])
  const nowCurrent = { ...current, device_latest_version: '1.0.3', device_update_available: true }
  const updatedNode = { ...target, capabilities: { ...capabilities, node_version: '1.0.3' } }
  assert.deepEqual(settingsRemoteDeviceUpdate(updatedNode, 'owner', { app: current, node: nowCurrent, plugin }).pending, ['plugin'])
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'owner', { app: current, node: nowCurrent, plugin }).pending, ['node', 'plugin'])
  assert.equal(settingsRemoteDeviceUpdate(target, 'owner', { app: { ...node, stale: true }, node, plugin }).origin, 'node')
  const oldApp = { ...target, capabilities: { ...capabilities, app_version: '1.0.2' } }
  assert.equal(settingsRemoteDeviceUpdate(oldApp, 'owner', { app: node, node, plugin }).origin, 'app')
  const noBridge = { ...target, capabilities: { ...capabilities, app_update_bridge_available: false } }
  assert.equal(settingsRemoteDeviceUpdate(noBridge, 'owner', { app: node, node, plugin }).origin, 'node')
  const installerNode = { ...target, capabilities: { ...capabilities, node_update_owner: 'app_installer' } }
  assert.deepEqual(settingsRemoteDeviceUpdate(installerNode, 'owner', { app: current, node, plugin }).pending, ['plugin'])
  const legacy = { ...target, capabilities: { ...capabilities, node_self_update_enabled: undefined } }
  assert.equal(settingsRemoteDeviceUpdate(legacy, 'owner', { app: current, node, plugin }).origin, 'app')
  const legacyNoBridge = { ...target, capabilities: { ...legacy.capabilities, app_update_bridge_available: false } }
  assert.deepEqual(settingsRemoteDeviceUpdate(legacyNoBridge, 'owner', { app: current, node, plugin }),
    { origin: 'plugin', pending: ['node', 'plugin'] })
  assert.deepEqual(settingsRemoteDeviceUpdate(legacyNoBridge, 'owner', { app: current, node, plugin: current }),
    { origin: '', pending: [] })
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'owner', { app: current, node: current, plugin: current }).pending, [])
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'shared-user', { app: node, node, plugin }), { origin: '', pending: [] })
  assert.deepEqual(settingsRemoteDeviceUpdate({ ...target, online: false }, 'owner', { app: node, node, plugin }), { origin: '', pending: [] })
})

test('a live APP report updates settings independently of stale check results and Node acceptance', async () => {
  const { settingsRemoteAppVersion, settingsRemoteDeviceUpdate } = await import('../packages/tether-ui/src/app.js')
  const target = { owner_id: 'owner', online: true, capabilities: {
    app_version: '1.0.8', app_update_owner: 'electron_updater', app_update_bridge_available: true,
    node_version: '1.0.2', node_self_update_enabled: true, node_update_owner: 'node', plugin_version: '1.0.2'
  } }
  const checked = { current_version: '1.0.6', latest_version: '1.0.8', device_latest_version: '1.0.8',
    update_available: true, device_update_available: true, restart_required: true }
  const infos = { app: checked, node: { ...checked, current_version: '1.0.2' },
    plugin: { ...checked, current_version: '1.0.2', restart_required: false } }
  assert.equal(settingsRemoteAppVersion(target, checked), '1.0.8')
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'owner', infos), { origin: 'node', pending: ['node', 'plugin'] })
  const later = { ...checked, device_latest_version: '1.0.9' }
  assert.deepEqual(settingsRemoteDeviceUpdate(target, 'owner', { ...infos, app: later }).pending, ['app', 'node', 'plugin'])

  const rolledBack = { ...target, capabilities: { ...target.capabilities, app_version: '1.0.6' } }
  const previousStatus = { ...checked, current_version: '1.0.8' }
  assert.equal(settingsRemoteAppVersion(rolledBack, previousStatus), '1.0.6')
  assert.deepEqual(settingsRemoteDeviceUpdate(rolledBack, 'owner', { ...infos, app: previousStatus }).pending,
    ['app', 'node', 'plugin'])
  const unverified = { ...target, capabilities: { ...target.capabilities, app_update_bridge_available: false } }
  assert.equal(settingsRemoteAppVersion(unverified, checked), '1.0.6')
})

test('desktop plugin update submits the Hub plugin origin only after checking that Node is excluded', async () => {
  const { MinimalUpdateButton, markUpdateJobStarted } = await import('../packages/tether-ui/src/app.js')
  const pluginSummary = { update_available: true, latest: { plugin: '1.0.2' }, components: ['plugin'] }
  const combinedSummary = { ...pluginSummary, components: ['node', 'plugin'] }
  const calls = []
  const render = (summary, checked, job = null, allowNodeWithPlugin = false) => {
    const states = [summary, job, '', false, false]
    let index = 0
    const React = {
      useRef: current => ({ current }), useEffect() {},
      useState() { return [states[index++], () => {}] }
    }
    const h = (type, props, ...children) => ({ type, props, children })
    const api = async (url, options) => {
      calls.push([url, options])
      return options.method === 'GET' ? checked : { job_id: 'plugin-1', status: 'queued' }
    }
    return MinimalUpdateButton({ React, h, api, deviceId: 'LAPTOP-01', localDeviceId: 'DESKTOP-LOCAL', C: {},
      host: { kind: 'app' }, originProduct: 'plugin', pluginOnly: true, allowNodeWithPlugin })?.children[0]
  }
  assert.equal(render(combinedSummary, combinedSummary), undefined)
  await render(pluginSummary, combinedSummary).props.onClick()
  assert.deepEqual(calls.splice(0), [['/api/devices/LAPTOP-01/update?origin_product=plugin', { method: 'GET' }]])
  const oldAppJob = { job_id: 'app-1', origin_product: 'app', status: 'error', components: ['app'] }
  const button = render(pluginSummary, pluginSummary, oldAppJob)
  assert.equal(button.props['aria-label'], '更新 DSH 插件')
  await button.props.onClick()
  assert.deepEqual(calls, [
    ['/api/devices/LAPTOP-01/update?origin_product=plugin', { method: 'GET' }],
    ['/api/devices/LAPTOP-01/update/apply', { method: 'POST', body: JSON.stringify({ origin_product: 'plugin' }) }]
  ])
  calls.length = 0
  const combined = render(combinedSummary, combinedSummary, null, true)
  assert.equal(combined.props['aria-label'], '更新 Node 和 DSH 插件')
  await combined.props.onClick()
  assert.equal(calls[1][1].body, JSON.stringify({ origin_product: 'plugin' }))
  assert.equal(render({ ...pluginSummary, components: ['node'] }, pluginSummary, null, true), undefined)
  const failedPlugin = {
    job_id: 'plugin-retry', status: 'error', origin_product: 'plugin', components: ['plugin'], target_version: '1.0.2'
  }
  markUpdateJobStarted('native-hub', 'LAPTOP-01', failedPlugin.job_id)
  const newerNode = { ...pluginSummary, target_version: '1.0.3', latest: { node: '1.0.3', plugin: '1.0.2' } }
  assert.equal(render(newerNode, newerNode, failedPlugin).props['aria-label'], '查看更新状态')
})

test('local desktop offers a plugin-only update after APP and running Node are current', async () => {
  const { localDesktopPluginUpdateAvailable } = await import('../packages/tether-ui/src/app.js')
  const caps = { node_version: '1.0.3', node_update_owner: 'node', plugin_version: '0.2.93' }
  const device = { online: true, owner_id: 'owner', capabilities: caps }
  const current = { current_version: '1.0.3', latest_version: '1.0.3', update_available: false }
  const plugin = { ...current, current_version: '0.2.93', update_available: true }
  const infos = { app: current, node: current, plugin }
  assert.equal(localDesktopPluginUpdateAvailable(device, 'owner', infos), true)
  assert.equal(localDesktopPluginUpdateAvailable(device, 'owner', { ...infos, app: { ...current, update_available: true } }), false)
  assert.equal(localDesktopPluginUpdateAvailable(device, 'owner', { ...infos, node: { ...current, runtime_version: '1.0.2' } }), false)
  assert.equal(localDesktopPluginUpdateAvailable(device, 'owner', { ...infos, node: { ...current, restart_required: true } }), false)
  assert.equal(localDesktopPluginUpdateAvailable(device, 'owner', { ...infos, node: { ...current, stale: true } }), false)
  assert.equal(localDesktopPluginUpdateAvailable(device, 'other', infos), false)
  const managed = { ...device, capabilities: { ...caps, node_update_owner: 'app_installer' } }
  assert.equal(localDesktopPluginUpdateAvailable(managed, 'owner', { ...infos, node: null }), true)
  assert.equal(localDesktopPluginUpdateAvailable({ ...managed, capabilities: { ...managed.capabilities, node_version: '1.0.2' } },
    'owner', { ...infos, node: null }), false)
  assert.match(source, /if \(!pluginOnly && current\.localDeviceId && doneScope\.deviceId === current\.localDeviceId\)/)
})

test('external Node configuration skips spawn and exposes local API only after explicit validation', () => {
  assert.match(mainSource, /cfg\.nodeMode === 'external'[\s\S]*?env\.TETHER_NODE_MODE = cfg\.nodeMode/)
  assert.match(mainSource, /current\.nodeMode === 'external'[\s\S]*?nodeMode: 'external'/,
    'Hub config rewrites preserve the existing external Node selection')
  assert.match(mainSource, /localApi: supervisor\.readyLocalApi/)
  assert.match(mainSource, /supervisor\.onLocalApiHealth\(bindLocalApi\)/,
    'only the authenticated API is bound, including after a late start')
  assert.match(supervisorSource, /this\.nodeMode === 'external' && \(externalPort !== undefined \|\| externalToken !== undefined\)/)
  assert.match(supervisorSource, /hasLocalNodeApi\(\)/)
  assert.match(supervisorSource, /this\.nodeMode !== 'external' && \(this\.nodeToken \|\| this\.userToken\)/,
    'external mode leaves the separately managed Node in place')
})

test('a device one click prepares APP and Node before applying, keeping plugin separate', () => {
  assert.match(source, /export function deviceUpdateComponents\(capabilities = \{\}\) \{\s*return \[\.\.\.\(capabilities\.node_self_update_enabled === false \? \[\] : \['node'\]\), \.\.\.\(hasInstalledApp\(capabilities\) \? \['app'\] : \[\]\)\]/,
    'device update components honor Node ownership and installed APP capability')
  assert.match(source, /const componentNames = \[\.\.\.\(nodeUpdateManaged \? \[\] : \['node'\]\), \.\.\.\(hasApp \? \['app'\] : \[\]\)\]/)
  assert.match(source, /const updateOrigin = deviceUpdateOriginFor\(updateInfo, item\.device_id, capabilities\)/,
    'device updates select the APP or Node owner for the remote update job')
  assert.match(source, /h\(MinimalUpdateButton, \{[\s\S]*?originProduct: updateOrigin, alwaysVisible: true/,
    'the device icon starts the Hub-owned job with its selected component owner')
  assert.match(source, /devicePath \+ '\/update\/apply'[\s\S]*?body: JSON\.stringify\(\{ origin_product: originProduct, expected_version: summary.expected_version \}\)/,
    'one-click submits the chosen origin to the device update job API')
  assert.match(source, /devicePath \+ '\/update\/job'[\s\S]*?const timer = setInterval\(poll, 1000\)/,
    'the device card follows the persistent job instead of running a second local prepare sequence')
})

test('only the initiator owns an update job and withdrawn APP payloads stay out', async () => {
  const { markUpdateJobStarted, updateJobStartedHere, updatePayloadQuarantined, deviceUpdateOriginFor } = await import('../packages/tether-ui/src/app.js')
  assert.equal(updateJobStartedHere('https://hub.example', 'LAPTOP-01', 'job-1'), false)
  markUpdateJobStarted('https://hub.example/', 'LAPTOP-01', 'job-1')
  assert.equal(updateJobStartedHere('https://hub.example', 'LAPTOP-01', 'job-1'), true)
  assert.equal(updateJobStartedHere('https://hub.example', 'SERVER-01', 'job-1'), false,
    'another device never inherits the job it did not start')
  const rejected = { app_installed: true, node_self_update_enabled: true, node_update_owner: 'node' }
  const updateInfo = { devices: { 'LAPTOP-01': { app: { current_version: '0.5.11', latest_version: '0.5.14', update_available: true } } } }
  assert.equal(updatePayloadQuarantined('app', updateInfo.devices['LAPTOP-01'].app), true)
  assert.equal(updatePayloadQuarantined('app', { ...updateInfo.devices['LAPTOP-01'].app, latest_version: '0.5.15' }), false)
  assert.equal(updatePayloadQuarantined('node', { latest_version: '0.5.14' }), false,
    'the Node 0.5.14 payload is still distributed')
  assert.equal(deviceUpdateOriginFor(updateInfo, 'LAPTOP-01', rejected), 'node',
    'a quarantined APP target still exposes its Node update path')
  assert.equal(deviceUpdateOriginFor(updateInfo, 'LAPTOP-01', { app_installed: true, node_self_update_enabled: false }), '',
    'no Node path means no remote button while the APP payload is withdrawn')
})

test('a running update shows a determinate progress bar instead of a restart dialog', () => {
  assert.match(source, /const updateProgressBar = \(infos, active\) => \{/)
  assert.match(source, /role: 'progressbar'/)
  assert.match(source, /'aria-valuenow': percent/)
  assert.match(source, /updateProgressText\(progress\)/)
  assert.match(source, /downloading: '下载更新包'/)
  assert.match(source, /preparing: '校验更新包'/)
  assert.match(source, /installing: '安装更新'/)
  assert.match(source, /pill: '正在更新'/)
  assert.match(source, /updateProgressBar\(infos, active\)/)
  for (const removed of [
    'pendingApp', 'pendingDshRestart', 'dshRestartBusy', 'confirmDshRestart', 'updateOneClick',
    'transientUpdateError', 'checkUpdateWithRetry', "btn('稍后'", "btn('重启并安装'", "'APP 已下载'"
  ]) {
    assert.equal(source.includes(removed), false, 'the old dialog path is gone: ' + removed)
  }
  assert.equal((source.match(/btn\('立即生效'/g) || []).length, 0,
    'every update action is an icon button; restart copy lives in the tooltip and card label')
})

test('a second window attaches to a running install instead of failing it', () => {
  assert.match(source, /return !!\(info && \(info\.in_progress === true \|\| info\.status === 'in_progress'\)\)/)
  assert.match(source, /const running = options\.running === true \|\| list\.some\(updateInfoRunning\)/)
  const start = source.indexOf('export async function runUpdateSequence(')
  const end = source.indexOf('\n}', start)
  const sequence = source.slice(start, end)
  assert.match(sequence, /if \(updateInfoRunning\(checked\)\) return \{ attached: true, updated: false \}/)
  assert.match(sequence, /if \(updateInfoRunning\(prepared\)\) return \{ attached: true, updated: false \}/)
  assert.match(sequence, /if \(updateInfoRunning\(result\)\) return \{ attached: true, updated: false \}/)
  assert.ok(sequence.indexOf('updateInfoRunning(prepared)') < sequence.indexOf('const result = await apply('),
    'a second window attaches before starting apply when preparation is already running')
  assert.match(source, /const waitForUpdateSettle = async \(component, scope, authority\) => \{/)
  assert.match(source, /if \(isUsableUpdateStatus\(status\) && !updateInfoRunning\(status\)\) return status/)
  assert.match(source, /const settled = await waitForUpdateSettle\(component, entry\.scope, entry\.authority\)\s*if \(!settled\) \{\s*const reason = component \+ ' 更新仍在进行，尚未确认完成'\s*failure = component === 'node' \? await rollbackPreparedNode\(reason\) : failure \|\| reason\s*continue/,
    'a still-running Node update is rolled back after settling times out')
  assert.match(source, /const latest = await apiRef\.current\(devicePath \+ '\/update\/job'/)
  assert.match(source, /const restored = matchingJob\(data, latest && latest\.status !== 'done' \? latest : null\)/,
    'a second device window restores the existing nonterminal job')
  assert.match(source, /const next = matchingJob\(summary, await apiRef\.current\(devicePath \+ '\/update\/job'/)
  assert.match(source, /const timer = setInterval\(poll, 1000\)/,
    'the attached job is observed until its terminal status')
})

test('a Node restart is not treated as complete from stale status or timeout', () => {
  assert.match(source, /const watchNodeRestart = async \(scope, authority, expectedVersion, preparedId\)/)
  assert.match(source, /await loadUpdateInfo\('node', 'status', authority, scope\)/)
  assert.match(source, /target && target\.online && versionOk && isUsableUpdateStatus\(status\) && statusVersionOk/)
  assert.match(source, /const verifyNodeServices = async \(scope, authority, capabilities\)/)
  assert.match(source, /\/fs\/service_catalog/)
  assert.match(source, /\/fs\/dsh_status/)
  assert.match(source, /updateAction\('node', 'commit', preparedId, scope, authority\)/)
  assert.match(source, /return false\s*\n\s*\}/,
    'timeout and a changed scope both fail instead of returning implicit success')
})

test('Node acceptance reads the DSH descriptor from the same authenticated authority', async () => {
  const start = source.indexOf('const verifyNodeServices =')
  const end = source.indexOf('const watchNodeRestart =', start)
  const getVerifier = new Function('api', 'post', source.slice(start, end) + '\nreturn verifyNodeServices')
  const scope = { deviceId: 'new-device' }
  const authority = 'native-session'
  const checked = []
  const post = async (path, body, via) => {
    assert.equal(via, authority)
    checked.push(path)
    return { running: true, surface: true }
  }
  const verify = getVerifier(async (path, options, via) => {
    assert.equal(path, '/api/devices/new-device/dsh/surface')
    assert.equal(via, authority)
    return { available: true }
  }, post)
  assert.equal(await verify(scope, authority, { dsh_surface: true }), true)
  assert.deepEqual(checked, ['/api/devices/new-device/fs/service_catalog', '/api/devices/new-device/fs/dsh_status'])
  await assert.rejects(getVerifier(async () => ({ available: false }), post)(scope, authority, { dsh_surface: true }))
})

test('prepared Node restart commits only the matching awaiting-acceptance transaction', () => {
  const start = source.indexOf('const watchNodeRestart = async')
  const end = source.indexOf('const watchAppRestart = async', start)
  const watcher = source.slice(start, end)

  assert.match(watcher, /status\.current_version === expectedVersion/)
  assert.match(watcher, /const transaction = status\.transaction \|\| status\.node_transaction/)
  assert.match(watcher, /transaction\.prepared_id === preparedId\s*&& transaction\.state === 'awaiting_acceptance'/)
  assert.match(watcher, /if \(!preparedId && !status\.restart_required\) return true/)
  assert.match(watcher, /if \(!transactionReady\) continue/)
  assert.match(watcher, /if \(!preparedId && !status\.restart_required\) return true[\s\S]*?if \(!transactionReady\) continue[\s\S]*?verifyNodeServices[\s\S]*?updateAction\('node', 'commit', preparedId, scope, authority\)/)
  assert.doesNotMatch(watcher, /transactionReady[\s\S]{0,120}!status\.restart_required/,
    'restart_required must not gate the prepared transaction acceptance path')
})

test('Node apply commits only after service acceptance and rolls back on acceptance failure', () => {
  assert.match(source, /if \(action === 'apply' \|\| action === 'commit' \|\| action === 'rollback'\) body\.prepared_id = preparedId/)
  assert.match(source, /rollbackPreparedNode\(reason\)/)
  assert.match(source, /const rollbackAppliedNode = async \(scope, authority, preparedId, reason\) => \{[\s\S]*?updateAction\('node', 'rollback', preparedId, scope, authority\)/)
  assert.match(source, /Node 验收失败，已自动回滚/)
  assert.match(source, /Node 验收失败且自动回滚失败/)
  assert.match(source, /withUpdateTimeout\(verifyNodeServices\(scope, authority, target\.capabilities \|\| \{\}\), 20000, 'Node 服务验收超时'\)/)
})

test('APP phase failures roll back an applied deferred Node exactly once', () => {
  const start = source.indexOf('const runProductUpdate = async (product)')
  const end = source.indexOf('\n      React.useEffect', start)
  const update = source.slice(start, end)
  assert.match(update, /const rollbackPreparedNode = async \(reason\) => \{/)
  assert.match(update, /if \(!node \|\| !node\.applied \|\| !node\.preparedId\) return reason/)
  assert.match(update, /node\.rollbackAttempted = true\s*node\.rollbackFailure = await rollbackAppliedNode\(node\.scope \|\| nodeScope, node\.authority, node\.preparedId, reason\)\s*return node\.rollbackFailure/)
  assert.match(update, /if \(node\.rollbackAttempted\) return node\.rollbackFailure \|\| reason/)
  assert.match(update, /if \(!applied \|\| applied\.ok === false\) failure = await rollbackPreparedNode\('APP 更新失败'\)/,
    'a false APP apply result rolls back the applied Node')
  assert.match(update, /catch \(error\) \{\s*const reason = component === 'node' \? 'Node 更新失败' : component === 'app' \? 'APP 更新失败'[\s\S]*?failure = component === 'app' \? await rollbackPreparedNode\(reason\) : failure \|\| reason/,
    'an APP apply exception rolls back the applied Node')
  assert.match(update, /if \(!reconnected\) failure = await rollbackPreparedNode\('APP 更新后尚未重新连接，请稍后刷新'\)/,
    'failed APP restart acceptance rolls back the applied Node')
  assert.match(update, /if \(typeof nodeReady === 'string'\) \{\s*prepared\.node\.rollbackAttempted = true/,
    'a rollback returned by watchNodeRestart is recorded so it is not repeated')
  assert.match(update, /failure = await rollbackPreparedNode\(nodeFailure\)/,
    'watcher failure uses its rollback text as the final run failure')
  assert.match(update, /prepared\.node\.rollbackFailure = nodeReady/)
  assert.match(update, /failure = component === 'node' \? await rollbackPreparedNode\(reason\) : failure \|\| reason/)
})

test('APP restart completes only this run prepared Node and ignores old pending restarts', () => {
  assert.match(source, /watchNodeRestart\(nodeScope, entry\.authority, prepared\.node\.expectedVersion, prepared\.node\.preparedId\)/)
  assert.match(source, /watchNodeRestart\(entry\.scope, entry\.authority, entry\.expectedVersion, entry\.preparedId\)/)
  assert.match(source, /if \(!preparedId && !status\.restart_required\) return true[\s\S]*?if \(!transactionReady\) continue[\s\S]*?updateAction\('node', 'commit', preparedId, scope, authority\)/)
  assert.match(source, /restartPending[\s\S]*?!\(prepared\.app && prepared\.app\.preparedId\)/)
})

test('restart watchers use the version that prepare actually pinned', () => {
  assert.match(source, /const preparedRow = \(prepared\.prepared \|\| \[\]\)\.find\(\(item\) => item && item\.prepared_id === preparedId\)/)
  assert.match(source, /const expectedVersion = prepared\.to_version \|\| \(preparedRow && preparedRow\.to_version\)\s*\|\| prepared\.latest_version \|\| checked\.latest_version/)
  assert.match(source, /watchAppRestart\(nodeScope, entry\.authority, entry\.expectedVersion\)/)
  assert.match(source, /watchNodeRestart\(entry\.scope, entry\.authority, entry\.expectedVersion, entry\.preparedId\)/)
})

test('a deferred Node restart without an APP update rolls back its applied package', () => {
  assert.match(source, /if \(result\.restart_deferred === true\) \{\s*if \(!prepared\.app \|\| !prepared\.app\.preparedId\) \{\s*failure = await rollbackPreparedNode\(nodeRestartManualMessage\)/)
})

test('a current Node with a pending restart is not reported complete', () => {
  assert.match(source, /if \(checked\.update_available !== true\) \{\s*if \(component !== 'node'\) return \{ current: true, checked \}\s*const status = await updateAction\('node', 'status'/)
  assert.match(source, /restartPending: nodeRestartIsPending\(scope, status\)/)
  assert.match(source, /status && status\.restart_required === true/)
  assert.match(source, /running !== installed/)
  assert.match(source, /prepared\.node\.restartPending\s*&& !\(prepared\.app && prepared\.app\.preparedId\)/)
  assert.match(source, /const nodeRestartManualMessage = 'Node 需要重启才能加载已安装版本；请在设备菜单中选择“重启 Node”'/)
})

test('an APP staged in the same run may recover the pending Node restart', () => {
  assert.match(source, /prepared\.node && prepared\.node\.restartPending\s*&& !\(prepared\.app && prepared\.app\.preparedId\)/)
  assert.match(source, /else if \(prepared\.node && !prepared\.node\.rollbackAttempted\s*&& \(prepared\.node\.applied \|\| prepared\.node\.restartPending\)\)/)
})

test('a reloaded local UI discovers and adopts only a valid pending Node transaction', () => {
  const start = source.indexOf('const prepareUpdateComponent = async')
  const end = source.indexOf('const openUpdateCenter', start)
  const prepare = source.slice(start, end)
  assert.match(prepare, /const transaction = status\.transaction \|\| status\.node_transaction/)
  assert.match(prepare, /transaction\.prepared_id[\s\S]*?transaction\.state === 'awaiting_acceptance'[\s\S]*?transaction\.to_version/)
  assert.match(prepare, /acceptancePending: true[\s\S]*?preparedId[\s\S]*?expectedVersion[\s\S]*?authority:[\s\S]*?scope/)
  assert.match(prepare, /restartPending: nodeRestartIsPending\(scope, status\)/)
  assert.match(source, /component === 'node' && scope && scope\.deviceId === \(appLocalDevice \|\| deviceId\)[\s\S]*?result\.update_available !== true[\s\S]*?loadUpdateInfo\('node', 'status'/,
    'a no-update check after UI reload also loads transaction status')
  const cardStart = source.indexOf('const productCard =')
  const cardEnd = source.indexOf('const deviceCard =', cardStart)
  const card = source.slice(cardStart, cardEnd)
  assert.match(card, /nodeAcceptancePending/)
  assert.match(card, /restartAction: nodeAcceptancePending \? 'update'/)
  assert.match(card, /restartPill: nodeAcceptancePending \? '待验收'/)
  assert.match(card, /updateButton\(card, \(\) => runProductUpdate\(product\)/,
    'the pending acceptance card stays clickable and enters the product update runner')
  assert.match(source, /restartAction === 'update' \? '继续验收'/)
})

test('a recovered Node transaction commits before APP apply and rolls back on failed acceptance', () => {
  const start = source.indexOf('const runProductUpdate = async (product)')
  const end = source.indexOf('\n      React.useEffect', start)
  const update = source.slice(start, end)
  assert.match(update, /prepared\.node && prepared\.node\.acceptancePending/)
  assert.match(update, /watchNodeRestart\(prepared\.node\.scope, prepared\.node\.authority,\s*prepared\.node\.expectedVersion, prepared\.node\.preparedId\)/)
  assert.match(update, /if \(nodeReady === true\) prepared\.node\.current = true\s*else \{[\s\S]*?prepared\.node\.rollbackAttempted = typeof nodeReady === 'string'/)
  assert.match(update, /prepared\.node\.current = true[\s\S]*?const order = product === 'desktop' \? \['node', 'app'\]/)
  assert.ok(update.indexOf('prepared.node.acceptancePending') < update.indexOf("updateAction('app', 'apply'"),
    'the recovered Node acceptance commits before applying APP')
  assert.match(update, /if \(!entry \|\| entry\.failed \|\| entry\.current \|\| entry\.inProgress \|\| !entry\.preparedId\) continue/,
    'after acceptance, the existing order skips another Node apply and still handles an APP update')
})

test('a current Node without a valid acceptance transaction remains current', () => {
  const start = source.indexOf('const prepareUpdateComponent = async')
  const end = source.indexOf('const openUpdateCenter', start)
  const prepare = source.slice(start, end)
  assert.match(prepare, /if \(transaction && typeof transaction\.prepared_id === 'string'[\s\S]*?transaction\.state === 'awaiting_acceptance'[\s\S]*?typeof transaction\.to_version === 'string'/)
  assert.match(prepare, /return \{ current: true, checked, status,[\s\S]*?restartPending: nodeRestartIsPending\(scope, status\) \}/)
  assert.match(source, /restartPending: nodeRestartIsPending\(scope, status\)/)
})

test('a local plugin apply that scheduled a DSH restart does not fall back to a manual button', () => {
  assert.match(source, /result\.restart_scheduled === true/)
  assert.match(source, /setNotice\('插件已安装，DSH 正在自动重启…', 'success'\)/)
  assert.match(source, /else await applyDshUpdate\(result\.requires_host_restart\)/)
  assert.equal(source.includes('setPendingDshRestart(true)'), false)
})

test('a one-click run owns the card until the final refresh finishes', () => {
  assert.match(source, /const \[updateRuns, setUpdateRuns\] = React\.useState\(\{\}\)/)
  assert.match(source, /const runKey = 'device:' \+ item\.device_id/)
  assert.match(source, /setUpdateRun\(runKey, \{ state: 'running' \}\)/)
  assert.match(source, /await refreshUpdateCenter\(true, product !== 'desktop'\)/)
  assert.match(source, /state: 'done'/)
  assert.match(source, /updateCardStateForInfos\(/)
  assert.equal(/runtimeRestartRequired\s*\? btn\('立即生效'/.test(source), false,
    'a pending restart must not hide an available one-click update')
  assert.match(source, /setInterval\(poll, runningUpdateKey \? 1200 : 4000\)/,
    'the progress bar refreshes while a run is installing')
})

test('the update center commits one normalized latest snapshot per refresh', () => {
  assert.match(source, /await Promise\.allSettled\(checks\)[\s\S]*normalizeUpdateLatest\(current\)/)
})

test('connection status is probed without opening the connection panel', () => {
  assert.match(source, /probeConfiguredHub\(\{ silent: true \}\)/)
  assert.match(source, /setInterval\(run, 15000\)/)
  assert.match(source, /if \(!document\.hidden\)/)
})

test('the APP clears the DSH origin session before reloading a restarted host', () => {
  assert.match(mainSource, /'tether:reset-surface-auth'/)
  assert.match(mainSource, /clearStorageData\(\{ origin: parsed\.origin, storages: \['cookies', 'localstorage', 'cachestorage'\] \}\)/)
  assert.match(preloadSource, /resetSurfaceAuth: \(origin\) => ipcRenderer\.invoke\('tether:reset-surface-auth', origin\)/)
  assert.match(source, /const resetSurfaceAuth = async \(url\) => \{/)
  assert.match(source, /await resetSurfaceAuth\(url\)/)
  assert.match(source, /await resetSurfaceAuth\(new URL\(data\.url\)\)/)
})

test('the local plugin updater prefers the Hub mirror when no stored hub exists', () => {
  assert.match(dshHostSource, /DSH_APP_BASE \+ '\/app-context'/)
  assert.ok(dshHostSource.includes("context.serverUrl.replace(/\\/+$/, '') + '/releases/manifest'"))
})

test('the shortcut and restart path launch Electron directly without a console', () => {
  assert.match(installAppSource, /\$Electron = Join-Path \$AppDir "node_modules\\electron\\dist\\electron\.exe"/)
  assert.match(installAppSource, /\$lnk\.TargetPath = \$Electron/)
  assert.match(installAppSource, /\$lnk\.Arguments = '"' \+ \$AppDir \+ '"'/)
  // 0.2.82 的黑窗来自把 Tether-App.cmd 当入口用；这个名字现在只允许出现在清理里。
  assert.equal(/CreateShortcut\(\(Join-Path \$folder "Tether-App\.cmd"\)/.test(installAppSource), false)
  assert.match(installAppSource, /CreateShortcut\(\(Join-Path \$folder "Tether\.lnk"\)/,
    '源码安装路径必须写与 NSIS 同名的那一个入口')
  assert.equal(/explorer\.exe/i.test(installAppSource), false)

  assert.match(nodeAgentSource, /\[sys\.executable, "-m", "tether\.node\.app_restart", "--root", str\(root\)/)
  assert.match(nodeAgentSource, /creationflags=\(DETACHED_PROCESS \| CREATE_NEW_PROCESS_GROUP \| CREATE_NO_WINDOW\)/)
  assert.equal(/explorer\.exe/i.test(nodeAgentSource), false)
  assert.equal(nodeAgentSource.includes('Tether-App.cmd'), false)

  assert.match(appRestartSource, /def electron_executable\(root: Path\) -> Path:\s*return root \/ "apps" \/ "tether-app" \/ "node_modules" \/ "electron" \/ "dist" \/ "electron\.exe"/)
  assert.match(appRestartSource, /\[str\(electron\), str\(app_dir\)\]/)
  assert.equal(appRestartSource.includes('explorer.exe'), false)
  assert.equal(appRestartSource.includes('Tether-App.cmd'), false)

  assert.match(updateServiceSource, /windowsHide: true/)
  assert.equal(updateServiceSource.includes('explorer.exe'), false)
  assert.match(updateHelperSource, /spawn\(config\.executable, config\.launchArgs/)
  assert.equal(updateHelperSource.includes('explorer.exe'), false)
  assert.equal(updateHelperSource.includes('Tether-App.cmd'), false)
  assert.ok(updateHelperSource.includes('windowsHide: true'), 'APP relaunch must not open a console')
  assert.equal(updateHelperSource.includes('windowsHide: false'), false)

  assert.match(supervisorSource, /this\.childPython = this\.python/)
  assert.match(supervisorSource, /pythonw\.exe/)
  assert.match(supervisorSource, /this\.spawnChild\(this\.childPython, args/)
  assert.match(supervisorSource, /spawnSync\(this\.childPython, \['-c'/)
  const options = mainSource.match(/new UpdateService\(\{[\s\S]*?(?=^\S)/m)?.[0] || ''
  assert.match(options, /python:\s*supervisor\.childPython\b/)
  assert.match(options, /deviceId:\s*supervisor\.device\b/)
  assert.match(options, /readDistribution:\s*async \(\) =>/)
  assert.match(options, /stopManagedNode: \(\) => packaged \? supervisor\.stopManagedNode\(\) : Promise\.resolve\(\{ stopped: false \}\)/)
  assert.match(appCmdSource, /if \/i not "%~1"=="--hidden"/)
  assert.match(appCmdSource, /wscript \/\/nologo .*Tether-App\.vbs/)
  assert.match(appCmdSource, /-WindowStyle Hidden/)
  assert.match(appVbsSource, /Tether-App\.cmd"" --hidden/)
})
