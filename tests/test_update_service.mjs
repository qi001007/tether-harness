import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const Module = require('node:module')
const { UpdateService, stageUpdaterRuntime } = require('../apps/tether-app/update-service.js')
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-update-service-'))
const repoRoot = path.join(temp, 'repo')
const dataDir = path.join(temp, 'data')
const userData = path.join(temp, 'user-data')
fs.mkdirSync(path.join(repoRoot, 'tether'), { recursive: true })
for (const name of ['updates.py', 'updates_cli.py', 'release.py', 'ed25519.py', '__init__.py']) fs.writeFileSync(path.join(repoRoot, 'tether', name), '# fixture\n')
fs.mkdirSync(path.join(repoRoot, 'tether', 'node'), { recursive: true })
for (const name of ['__init__.py', 'dsh_sessions.py']) fs.writeFileSync(path.join(repoRoot, 'tether', 'node', name), '# fixture\n')

const calls = []
const exec = async (_python, args) => {
  calls.push(args)
  const command = args[2]
  const result = command === 'status'
    ? { ok: true, component: 'app', current_version: '0.2.0', prepared: [{ prepared_id: 'fixture-prepared-01', to_version: '0.2.1' }] }
    : command === 'prepare'
      ? { ok: true, component: 'app', prepared_id: 'fixture-prepared-02', to_version: '0.2.1', size: 12, sha256: 'abc' }
      : { ok: true, component: 'app', update_available: true, current_version: '0.2.0', latest_version: '0.2.1' }
  return { stdout: JSON.stringify(result) }
}
let spawnConfig
const spawnChild = (_executable, args, options) => {
  spawnConfig = { args, options }
  const child = new EventEmitter()
  child.disconnect = () => {}
  child.unref = () => {}
  setImmediate(() => child.emit('message', { ready: true }))
  return child
}
fs.mkdirSync(dataDir, { recursive: true })
fs.writeFileSync(path.join(dataDir, 'hub.json'), JSON.stringify({ url: 'https://hub.test' }))
const service = new UpdateService({
  repoRoot, dataDir, python: 'python-fixture', env: { TETHER_NATIVE_DSH_HOME: 'C:/Users/test/.dsh', DSH_HOME: 'ignored' },
  app: { getPath: () => userData, isPackaged: false }, exec, spawnChild
})

try {
  const checked = await service.check()
  assert.equal(checked.latest_version, '0.2.1')
  assert.ok(calls[0].includes('--component') && calls[0].includes('app'))
  assert.ok(calls[0].includes('--root') && calls[0].includes(repoRoot))
  assert.ok(calls[0].includes('--state-dir') && calls[0].includes(path.join(dataDir, 'updates', 'app')),
    'the APP shares its prepared update state with the node restart deferral')
  assert.ok(calls[0].includes('--dsh-home') && calls[0].includes('C:/Users/test/.dsh'))
  assert.ok(calls[0].includes('--manifest-url') && calls[0].includes('https://hub.test/releases/manifest'), 'the APP updater prefers the Hub mirror')
  assert.ok(calls[0].includes('--force'), 'a manual check must bypass the manifest disk cache')

  await service.status()
  const statusCall = calls.find((args) => args[2] === 'status')
  assert.ok(statusCall && !statusCall.includes('--force'), 'status keeps the short-lived cache')
  assert.equal(await service.apply('unknown-prepared-id').catch((error) => error.code), 'invalid_prepared_id')
  const prepared = await service.prepare()
  assert.equal(prepared.prepared_id, 'fixture-prepared-02')
  const result = await service.apply(prepared.prepared_id)
  assert.equal(result.status, 'installing')
  assert.ok(fs.existsSync(path.join(userData, 'update-helper-runtime', 'tether', 'updates.py')))
  assert.ok(fs.existsSync(path.join(userData, 'update-helper-runtime', 'tether', 'release.py')))
  assert.ok(fs.existsSync(path.join(userData, 'update-helper-runtime', 'tether', 'ed25519.py')))
  assert.ok(fs.existsSync(path.join(userData, 'update-helper-runtime', 'tether', 'node', 'dsh_sessions.py')))
  assert.ok(fs.existsSync(path.join(userData, 'tether-update-helper.js')))
  assert.equal(spawnConfig.options.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(spawnConfig.options.stdio[3], 'ipc')
  const helperConfig = JSON.parse(fs.readFileSync(path.join(userData, 'tether-update-helper.json'), 'utf8'))
  assert.equal(helperConfig.dshHome, 'C:/Users/test/.dsh')
  assert.equal(helperConfig.stateDir, path.join(dataDir, 'updates', 'app'))
  assert.deepEqual(helperConfig.launchArgs, [path.join(repoRoot, 'apps', 'tether-app')])
  assert.equal(helperConfig.env.PYTHONPATH, path.join(userData, 'update-helper-runtime'))
  const helperSource = fs.readFileSync(path.join(projectRoot, 'apps', 'tether-app', 'update-helper.js'), 'utf8')
  assert.ok(helperSource.includes("data.status === 'in_progress' || data.in_progress === true"),
    'the helper must not relaunch over an installer another window already started')

  const pythonCandidates = [
    process.env.TETHER_TEST_PYTHON,
    path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
    path.join(projectRoot, '.venv', 'bin', 'python'),
    'python',
    'python3'
  ].filter(Boolean)
  const triedPython = new Set()
  let python
  let pythonExecutionBlocked = false
  for (const candidate of pythonCandidates) {
    if (triedPython.has(candidate)) continue
    triedPython.add(candidate)
    const probe = spawnSync(candidate, ['--version'], { windowsHide: true, encoding: 'utf8' })
    if (probe.status === 0) {
      python = candidate
      break
    }
    if (probe.error?.code === 'EPERM') pythonExecutionBlocked = true
  }
  if (!python && pythonExecutionBlocked) {
    process.stdout.write('SKIP temporary helper CLI integration: sandbox denied Python process creation with EPERM\n')
  } else if (!python) {
    throw new Error('no runnable Python found; set TETHER_TEST_PYTHON or add python to PATH')
  } else {
  const applyArgsPath = path.join(temp, 'apply-args.json')
  const launchMarkerPath = path.join(temp, 'restarted.txt')
  fs.writeFileSync(path.join(userData, 'update-helper-runtime', 'tether', 'updates_cli.py'), [
    'import json, os, sys',
    "target = os.environ['TETHER_UPDATE_TEST_ARGS']",
    "calls = json.load(open(target, encoding='utf-8')) if os.path.exists(target) else []",
    'calls.append(sys.argv)',
    "json.dump(calls, open(target, 'w', encoding='utf-8'))",
    "print(json.dumps({'ok': True, 'version': '0.2.1', 'restart_required': True}))"
  ].join('\n'))
  helperConfig.pid = 2147483647
  helperConfig.python = python
  helperConfig.launchArgs = ['-e', "require('node:fs').writeFileSync(process.env.TETHER_UPDATE_TEST_LAUNCH, 'started')"]
  fs.writeFileSync(path.join(userData, 'tether-update-helper.json'), JSON.stringify(helperConfig))
  const helperChild = spawn(process.execPath, [path.join(userData, 'tether-update-helper.js'), path.join(userData, 'tether-update-helper.json')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TETHER_UPDATE_TEST_ARGS: applyArgsPath, TETHER_UPDATE_TEST_LAUNCH: launchMarkerPath },
    windowsHide: true,
    stdio: 'ignore'
  })
  const exit = await new Promise((resolve, reject) => {
    helperChild.once('error', reject)
    helperChild.once('exit', resolve)
  })
  assert.equal(exit, 0)
  const launchDeadline = Date.now() + 3000
  while (!fs.existsSync(launchMarkerPath) && Date.now() < launchDeadline) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.ok(fs.existsSync(launchMarkerPath), 'helper relaunches after apply: ' + (fs.existsSync(path.join(userData, 'update-helper.log')) ? fs.readFileSync(path.join(userData, 'update-helper.log'), 'utf8') : 'no helper log'))
  assert.ok(fs.existsSync(applyArgsPath), 'helper ran activity/apply CLI: ' + (fs.existsSync(path.join(userData, 'update-helper.log')) ? fs.readFileSync(path.join(userData, 'update-helper.log'), 'utf8') : 'no helper log'))
  const cliCalls = JSON.parse(fs.readFileSync(applyArgsPath, 'utf8'))
  assert.equal(cliCalls.length, 2)
  for (const args of cliCalls) assert.ok(args.includes(helperConfig.stateDir), 'helper actions use the same persistent state directory as prepare')
  assert.equal(cliCalls[0][1], 'activity')
  assert.equal(cliCalls[1][1], 'apply')
  assert.ok(cliCalls[1].includes(helperConfig.preparedId))
  assert.equal(JSON.parse(fs.readFileSync(helperConfig.resultPath, 'utf8')).ok, true)

  // The staged runtime must import on its own: updates.py imports .release which
  // imports .ed25519. A hardcoded staging list silently broke APP self-update.
  const closureDir = path.join(temp, 'closure')
  stageUpdaterRuntime(projectRoot, path.join(closureDir, 'tether'))
  const closure = spawnSync(python, ['-c', 'import tether.updates_cli'], {
    cwd: closureDir,
    env: { ...process.env, PYTHONPATH: closureDir, PYTHONIOENCODING: 'utf-8' },
    encoding: 'utf8',
    windowsHide: true
  })
  assert.equal(closure.status, 0, 'staged updater runtime imports: ' + String(closure.stderr || closure.stdout).slice(0, 500))
  }

  const source = fs.readFileSync(path.join(projectRoot, 'apps', 'tether-app', 'main.js'), 'utf8')
  assert.ok(!source.includes('updateInstalledPlugin'))
  const preload = fs.readFileSync(path.join(projectRoot, 'apps', 'tether-app', 'preload.js'), 'utf8')
  for (const channel of ['updates-status', 'updates-check', 'updates-prepare', 'updates-apply']) assert.ok(preload.includes(channel))
  const invoked = []
  const exposed = {}
  const electronMock = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
    ipcRenderer: { invoke: async (...args) => { invoked.push(args); return { ok: true } }, on() {}, off() {} }
  }
  vm.runInNewContext(preload, { require: () => electronMock })
  await exposed.tetherApp.updatesStatus()
  await exposed.tetherApp.updatesCheck()
  await exposed.tetherApp.updatesPrepare()
  await exposed.tetherApp.updatesApply('fixture-prepared-02')
  assert.deepEqual(invoked.map((args) => args[0]), [
    'tether:updates-status', 'tether:updates-check', 'tether:updates-prepare', 'tether:updates-apply'
  ])
  assert.deepEqual(invoked[3], ['tether:updates-apply', 'fixture-prepared-02'])
  const { createDshHost, createDshLocalPluginUpdateBridge } = await import(new URL('../packages/tether-ui/src/hosts/dsh.js', import.meta.url))
  const { fetchApiJson, isUpdateTargetCurrent, updateAuthorityBase, updateErrorText } = await import(new URL('../packages/tether-ui/src/app.js', import.meta.url))
  assert.equal(isUpdateTargetCurrent('device-a', 4, 'device-b', 5), false)
  assert.equal(isUpdateTargetCurrent('device-a', 4, 'device-a', 4), true)
  assert.equal(updateErrorText({ message: "Error invoking remote method 'tether:updates-check': Error: 更新文件下载失败。" }), '更新文件下载失败。')
  const authorityState = { devices: { 'device-a': { node: { authorityBase: 'https://hub.example' } } } }
  const pinnedBase = updateAuthorityBase(authorityState, 'device-a', 'node')
  const updateRequests = []
  const updateFetch = async (url) => {
    updateRequests.push(url)
    return { ok: true, json: async () => ({ ok: true }) }
  }
  for (const endpoint of ['/updates/status?component=node', '/updates?component=node', '/updates/prepare', '/updates/apply']) {
    await fetchApiJson('/api/devices/device-a' + endpoint, {}, {
      activeBase: 'https://hub.example', apiBaseList: ['https://hub.example', 'http://127.0.0.1:18890'],
      pinnedBase, fetcher: updateFetch
    })
  }
  assert.ok(updateRequests.every((url) => url.startsWith('https://hub.example/')))
  const failedUpdateBases = []
  await assert.rejects(fetchApiJson('/api/devices/device-a/updates?component=node', {}, {
    activeBase: 'https://hub.example', apiBaseList: ['https://hub.example', 'http://127.0.0.1:18890'],
    pinnedBase: 'https://hub.example', fetcher: async (url) => { failedUpdateBases.push(url); throw new Error('Hub connection changed') }
  }), /Hub connection changed/)
  assert.deepEqual(failedUpdateBases, ['https://hub.example/api/devices/device-a/updates?component=node'])
  const appAuthorityState = { devices: { 'device-a': { plugin: { authorityBase: '' } } } }
  const appPinnedBase = updateAuthorityBase(appAuthorityState, 'device-a', 'plugin')
  assert.equal(appPinnedBase, '')
  const sameOriginRequests = []
  for (const endpoint of ['/updates/status?component=plugin', '/updates?component=plugin', '/updates/prepare', '/updates/apply']) {
    await fetchApiJson('/api/devices/device-a' + endpoint, {}, {
      activeBase: '', apiBaseList: ['', 'http://127.0.0.1:18890'], pinnedBase: appPinnedBase,
      fetcher: async (url) => { sameOriginRequests.push(url); return { ok: true, json: async () => ({ ok: true }) } }
    })
  }
  assert.ok(sameOriginRequests.every((url) => url.startsWith('/api/devices/device-a/')))
  const failedSameOrigin = []
  await assert.rejects(fetchApiJson('/api/devices/device-a/updates/prepare', {}, {
    activeBase: '', apiBaseList: ['', 'http://127.0.0.1:18890'], pinnedBase: appPinnedBase,
    fetcher: async (url) => { failedSameOrigin.push(url); throw new Error('APP proxy offline') }
  }), /APP proxy offline/)
  assert.deepEqual(failedSameOrigin, ['/api/devices/device-a/updates/prepare'])
  const localRpcCalls = []
  const savedFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false })
  let rpcReply = { ok: true, value: { ok: true } }
  const fakeCtx = { connection: { rpc: { call: async (...args) => { localRpcCalls.push(args); return rpcReply } } } }
  const localBridge = createDshLocalPluginUpdateBridge(() => fakeCtx.connection.rpc)
  const dshHost = createDshHost({ localPluginUpdates: localBridge })
  await dshHost.localPluginUpdates('status', { component: 'node', url: 'https://untrusted.invalid' })
  await dshHost.localPluginUpdates('apply', { prepared_id: 'prepared-local', component: 'node' })
  assert.deepEqual(localRpcCalls, [
    ['/tether-updates', 'status', {}],
    ['/tether-updates', 'apply', { prepared_id: 'prepared-local' }]
  ])
  rpcReply = { ok: false, error: { code: 'update_busy', message: 'busy' } }
  await assert.rejects(dshHost.localPluginUpdates('apply', { prepared_id: 'prepared-local' }), (error) => error.code === 'update_busy')
  globalThis.fetch = savedFetch
  const ui = fs.readFileSync(path.join(projectRoot, 'packages', 'tether-ui', 'src', 'app.js'), 'utf8')
  assert.ok(ui.includes("replace('/updates?', '/updates/status?')"))
  assert.ok(ui.includes('/updates?component='))
  assert.ok(ui.includes("'Tether Desktop（APP + Node）'"))
  assert.ok(ui.includes("'Tether for DSH（插件）'"))
  assert.ok(ui.includes("'Tether Desktop（APP + Node）'"))
  assert.ok(!ui.includes('目标设备上的'), 'card titles must name the device, not "target device"')
  assert.ok(ui.includes('disabled: off'), 'one-click must be disabled when already current')
  assert.ok(ui.includes("role: 'progressbar'") && ui.includes("'aria-valuenow': percent"),
    'a running install shows determinate progress instead of a confirm dialog')
  assert.ok(!ui.includes("btn('稍后'") && !ui.includes("btn('重启并安装'") && !ui.includes('APP 已下载'),
    'the extra APP restart dialog is gone from the one-click path')
  assert.ok(ui.includes('error.status = response.status'))
  assert.ok(ui.includes("'服务端不支持更新'"))
  assert.ok(ui.includes("lastUpdateToastRef"), 'update errors must be deduped through the toast layer')
  assert.ok(!ui.includes('git pull'))
  const build = fs.readFileSync(path.join(projectRoot, 'packages', 'tether-ui', 'scripts', 'build.mjs'), 'utf8')
  assert.ok(build.includes('createDshLocalPluginUpdateBridge(() => localPluginRpc)'))
  const inject = build.match(/inject: \[([^\]]+)\]/)?.[1]
  assert.ok(inject, 'generated DSH client must declare its allowed client services')
  assert.deepEqual([...inject.matchAll(/'([^']+)'/g)].map(([, service]) => service), [
    'slots', 'layout', 'connection', 'remote', 'remote.pluginManager', 'commandUi', 'uiWorkspace', 'sessions'
  ])

  if (process.platform === 'win32') {
    const appRequire = createRequire(path.join(projectRoot, 'apps', 'tether-app', 'update-service.js'))
    const { BaseUpdater } = appRequire('electron-updater/out/BaseUpdater')
    for (const [platform, feed] of [['win32', 'latest.yml'], ['darwin', 'latest-mac.yml'], ['linux', 'latest-linux.yml']]) {
      const { AppUpdater } = appRequire('electron-updater/out/AppUpdater')
      const native = new AppUpdater(null, { version: '1.0.4', isPackaged: true })
      native._testOnlyOptions = { platform }
      native.logger = null
      let requested
      native.httpExecutor = { request: async (opts) => {
        requested = opts
        return JSON.stringify({ version: '1.0.5', files: [{ url: 'Tether.exe', sha512: 'fixture' }] })
      } }
      const meta = { component: 'app', latest_version: '1.0.4', channel: 'stable' }
      let distribution = { release_meta: meta }
      const load = Module._load
      let pinned
      try {
        Module._load = (id, ...args) => id === 'electron-updater' ? { autoUpdater: native } : load.call(Module, id, ...args)
        pinned = new UpdateService({ repoRoot, dataDir, env: { TETHER_UPDATE_CHANNEL: 'stable' },
          app: { getVersion: () => '1.0.4', isPackaged: true }, readDistribution: async () => distribution })
      } finally { Module._load = load }
      assert.equal((await pinned.check()).update_available, false)
      assert.equal(requested, undefined, 'matching Hub version skips all GitHub requests')
      meta.latest_version = '1.0.5'
      assert.equal(await pinned.selectDistribution(), true)
      const provider = await native.clientPromise
      const selected = await provider.getLatestVersion()
      assert.equal(requested.hostname, 'github.com')
      assert.equal(requested.path.split('?')[0], '/qi001007/tether-harness/releases/download/v1.0.5/' + feed)
      assert.equal(await native.isUpdateSupported(selected), true)
      assert.throws(() => native.isUpdateSupported({ version: '1.0.6' }), /版本不一致/)
      assert.equal(provider.resolveFiles(selected)[0].url.pathname, '/qi001007/tether-harness/releases/download/v1.0.5/Tether.exe')
      pinned.electronUpdateInfo = selected
      pinned.preparedIds.add('pending')
      distribution = { release_blocked: 'release_withdrawn' }
      assert.equal(await pinned.selectDistribution(), false)
      assert.equal(pinned.preparedIds.size, 0)
      assert.equal(native.autoInstallOnAppQuit, false)
      assert.equal(pinned.electronUpdateInfo, null)
      distribution = { release_meta: { ...meta, latest_version: '../other' } }
      await assert.rejects(pinned.selectDistribution(), /正式版/)
    }
    const executableAlias = 'D:\\Apps\\Tether\\Tether.exe'
    let physicalExecutable = 'E:\\Project\\Runtime\\Apps\\Tether\\Tether.exe'
    let installerTemp
    const updater = new EventEmitter()
    updater.app = { baseCachePath: 'C:\\Users\\fixture\\AppData\\Local', name: 'Tether' }
    updater.configOnDisk = { value: Promise.resolve({ updaterCacheDirName: 'tether-app-updater' }) }
    const legacyCache = path.join(updater.app.baseCachePath, 'tether-app-updater')
    const stagedLegacyCache = 'E:\\Other\\tether-app-updater'
    let downloadCalls = 0
    let cacheHit = false
    let downloadGate
    updater.downloadUpdate = async () => {
      downloadCalls++
      await downloadGate
      if (cacheHit) await updater.downloadedUpdateHelper.validateDownloadedPath()
      else updater.emit('download-progress', { transferred: 3000, total: 3000 })
      return []
    }
    const installCalls = []
    updater.addQuitHandler = () => {}
    updater.logger = { info() {}, warn() {} }
    updater._logger = updater.logger
    updater.quitAndInstallCalled = false
    Object.defineProperty(updater, 'installerPath', { get: () => updater.downloadedUpdateHelper?.file })
    updater.install = BaseUpdater.prototype.install
    updater.quitAndInstall = BaseUpdater.prototype.quitAndInstall
    updater.dispatchError = (error) => updater.emit('error', error)
    let appQuits = 0
    updater.app.quit = () => { appQuits++ }
    let installError = null
    updater.doInstall = ({ isSilent, isForceRunAfter }) => {
      installCalls.push({ args: [isSilent, isForceRunAfter], temp: process.env.TEMP, tmp: process.env.TMP,
        installerTemp: process.env.TETHER_UPDATER_TEMP })
      if (installError) throw installError
      return true
    }
    const appEvents = new EventEmitter()
    const makePackagedService = () => {
      const load = Module._load
      Module._load = (request, ...args) => request === 'electron-updater' ? { autoUpdater: updater }
        : load.call(Module, request, ...args)
      try {
        return new UpdateService({
          repoRoot, dataDir, python: 'python-fixture', env: { TETHER_UPDATE_CHANNEL: 'preview' },
          updaterSession: () => networkSession,
          updaterDirectSession: () => directNetworkSession,
          app: { on: appEvents.on.bind(appEvents), getPath: (name) => name === 'exe' ? executableAlias : userData,
            getVersion: () => '0.5.5', isPackaged: true },
          exec,
          stopManagedNode: async () => { stopEnv = { temp: process.env.TEMP, tmp: process.env.TMP } }
        })
      } finally { Module._load = load }
    }
    let packagedService = makePackagedService()

    const originalMkdirSync = fs.mkdirSync
    const originalMkdtempSync = fs.mkdtempSync
    const originalRmdirSync = fs.rmdirSync
    const originalStatfsSync = fs.statfsSync
    const originalRealpathNative = fs.realpathSync.native
    const originalTemp = process.env.TEMP
    const originalTmp = process.env.TMP
    const originalInstallerTemp = process.env.TETHER_UPDATER_TEMP
    const networkSession = { setProxy: async () => {}, closeAllConnections: async () => {} }
    const directNetworkSession = { setProxy: async () => {}, closeAllConnections: async () => {} }
    let stopEnv
    let mkdirError = null
    let mkdirPath = ''
    let probePrefix = ''
    let removedProbe = ''
    let beforeInstallTemp = null
    const updateInfo = { version: '0.5.6', releaseNotes: '设备更新说明', files: [
      { url: 'https://example.test/tether.exe', size: 1000, sha512: 'fixture-sha512' },
      { url: 'https://example.test/secondary.exe', size: 2000 }
    ] }
    const provider = { resolveFiles: (info) => info.files.map((file) => ({
      url: new URL(file.url || 'https://example.test/tether.exe'), info: file
    })) }
    const reserveBytes = 512n * 1024n * 1024n
    let freeBytes = 2n * 3000n + reserveBytes
    let statfsError = null
    let statfsCalls = 0
    let legacyIsRelocated = false
    let cacheRedirected = false
    const loadWithoutUpdater = Module._load
    Module._load = (request, ...args) => {
      if (request === 'electron-updater/out/DownloadedUpdateHelper') {
        return { DownloadedUpdateHelper: class {
          constructor(cacheDir) {
            this.cacheDir = cacheDir
            this.file = path.join(temp, 'tether-installer-fixture.exe')
            fs.writeFileSync(this.file, 'fixture')
            this.downloadedFileInfo = { fileName: 'tether-installer-fixture.exe', sha512: 'fixture-sha512', isAdminRightsRequired: false }
          }
          async validateDownloadedPath() { return cacheHit ? this.file : null }
        } }
      }
      return loadWithoutUpdater.call(Module, request, ...args)
    }
    fs.mkdirSync = (directory) => {
      mkdirPath = directory
      if (mkdirError) throw mkdirError
      return directory
    }
    fs.mkdtempSync = (prefix) => { probePrefix = prefix; return `${prefix}fixture` }
    fs.rmdirSync = (directory) => { removedProbe = directory }
    fs.realpathSync.native = (filename) => {
      if (filename === executableAlias) return physicalExecutable
      if (legacyIsRelocated && filename === legacyCache) return stagedLegacyCache
      if (cacheRedirected && filename === updater.downloadedUpdateHelper?.cacheDir) return 'C:\\unexpected-cache'
      return filename
    }
    fs.statfsSync = (cacheRoot, options) => {
      statfsCalls++
      assert.equal(cacheRoot, updater.downloadedUpdateHelper.cacheDir)
      assert.deepEqual(options, { bigint: true })
      if (statfsError) throw statfsError
      return { bavail: freeBytes, bsize: 1n }
    }
    process.env.TEMP = 'before-temp'
    process.env.TMP = 'before-tmp'
    process.env.TETHER_UPDATER_TEMP = 'before-installer-temp'
    const receiptFile = path.join(dataDir, 'updates', 'windows-app-receipt.json')
    originalMkdirSync(path.dirname(receiptFile), { recursive: true })
    const readReceipt = () => JSON.parse(fs.readFileSync(receiptFile, 'utf8'))
    try {
      assert.equal(updater.autoDownload, false)
      assert.equal(updater.channel, 'preview')
      assert.equal(updater.allowPrerelease, true)
      assert.equal(updater.allowDowngrade, false)
      let finishDownload
      let available = true
      updater.checkForUpdates = async () => {
        if (available) updater.updateInfoAndProvider = { info: updateInfo, provider }
        return { isUpdateAvailable: available, updateInfo }
      }
      freeBytes = 1n
      await assert.rejects(packagedService.check(), { code: 'insufficient_update_cache_space' })
      assert.equal(finishDownload, undefined)
      freeBytes = 2n * 3000n + reserveBytes
      downloadGate = new Promise(resolve => { finishDownload = resolve })
      const offered = await packagedService.check()
      assert.equal(offered.update_available, true)
      assert.equal(offered.channel, 'preview')
      assert.equal(offered.release_notes, '设备更新说明')
      assert.equal((await packagedService.status()).release_notes, offered.release_notes)
      updater.emit('download-progress', { transferred: 500, total: 1000 })
      assert.deepEqual((await packagedService.status()).progress, { phase: 'downloading', percent: 50 })
      assert.equal(updater.autoInstallOnAppQuit, false, 'an incomplete package cannot install on exit')
      const preparing = packagedService.prepare()
      finishDownload()
      const background = await preparing
      assert.equal(background.release_notes, offered.release_notes)
      assert.equal((await packagedService.status()).progress, null)
      assert.equal(downloadCalls, 1, 'one-click joins the automatic download')
      assert.equal(installCalls.length, 0)
      assert.equal(updater.autoInstallOnAppQuit, true)
      assert.equal((await packagedService.status()).prepared[0].prepared_id, background.prepared_id)
      appEvents.emit('quit', {}, 1)
      assert.equal(readReceipt().status, 'prepared', 'an abnormal exit does not arm the installer')
      freeBytes = 1n
      appEvents.emit('quit', {}, 0)
      assert.equal(updater.autoInstallOnAppQuit, false, 'low disk space also prevents quit-time installation')
      freeBytes = 2n * 3000n + reserveBytes
      const previousTarget = packagedService.windowsTarget
      available = false
      await packagedService.check()
      assert.equal((await packagedService.status()).update_available, false)
      assert.equal(updater.autoInstallOnAppQuit, false)
      assert.throws(() => packagedService.assertElectronPrepared(background.prepared_id), { code: 'invalid_prepared_id' })
      await packagedService.windowsUpdateTask?.downloaded
      downloadCalls = 0
      packagedService.windowsReceipt = null

      packagedService.electronUpdateInfo = updateInfo
      packagedService.windowsTarget = previousTarget
      freeBytes = 2n * 3000n + reserveBytes - 1n
      await assert.rejects(packagedService.prepare(), (error) => error.code === 'insufficient_update_cache_space'
        && error.message.includes('需要 0.6 GB') && error.message.includes('当前可用 0.5 GB'))
      assert.equal(readReceipt().status, 'failed')
      assert.equal(readReceipt().error_code, 'insufficient_update_cache_space')
      assert.equal(readReceipt().payload_bytes, undefined)
      assert.equal(downloadCalls, 0, 'low cache space must stop before downloadUpdate')
      assert.equal(path.parse(updater.downloadedUpdateHelper.cacheDir).root, 'E:\\')
      assert.equal(path.dirname(updater.downloadedUpdateHelper.cacheDir), path.dirname(path.dirname(physicalExecutable)),
        'a linked D: app downloads and stages beside its physical E: installation')
      assert.equal(updater.downloadedUpdateHelper.cacheDir.toLowerCase().startsWith(path.dirname(physicalExecutable).toLowerCase()), false,
        'old NSIS uninstallers must not mistake the installer cache for a running installed app')
      installerTemp = path.join(updater.downloadedUpdateHelper.cacheDir, 'install-temp')

      packagedService.electronDownloaded = false
      packagedService.electronUpdateInfo = { version: '0.5.6', files: [{ url: 'missing-size.exe' }] }
      await assert.rejects(packagedService.prepare(), (error) => error.code === 'update_size_unavailable')
      assert.equal(downloadCalls, 0, 'missing metadata size must stop before downloadUpdate')

      packagedService.electronUpdateInfo = updateInfo
      statfsError = Object.assign(new Error('fixture statfs failure'), { code: 'EACCES' })
      await assert.rejects(packagedService.prepare(), (error) => error.code === 'update_cache_space_unavailable')
      assert.equal(downloadCalls, 0, 'statfs failure must stop before downloadUpdate')

      statfsError = null
      packagedService.electronDownloaded = false
      freeBytes = 2n * 3000n + reserveBytes
      const activity = packagedService.activity
      packagedService.activity = async () => { throw Object.assign(new Error('busy'), { code: 'update_busy' }) }
      const preparedWhileBusy = await packagedService.prepare()
      await assert.rejects(packagedService.validateElectronPrepared(preparedWhileBusy.prepared_id), { code: 'update_busy' })
      await assert.rejects(packagedService.apply(preparedWhileBusy.prepared_id), { code: 'update_busy' })
      packagedService.activity = activity
      assert.equal(downloadCalls, 1, 'sufficient cache space must reach the existing downloader')
      assert.equal(readReceipt().download_method, 'unknown')
      assert.equal(readReceipt().payload_bytes, 3000)

      const priorStatfsCalls = statfsCalls
      packagedService.electronDownloaded = true
      packagedService.electronUpdateInfo = { version: '0.5.6', files: [] }
      assert.equal((await packagedService.prepare()).prepared_id, preparedWhileBusy.prepared_id)
      assert.equal(statfsCalls, priorStatfsCalls, 'same-process prepare reuses the verified installer')
      packagedService.electronUpdateInfo = updateInfo
      packagedService.electronDownloaded = false
      packagedService.preparedIds.clear()
      cacheHit = true
      await packagedService.prepare()
      assert.equal(readReceipt().download_method, 'cache')
      assert.equal(readReceipt().payload_bytes, 0)

      const preparedId = packagedService.preparedIds.values().next().value
      packagedService.electronUpdateInfo = updateInfo
      packagedService.electronDownloaded = true
      packagedService.preparedIds.add(preparedId)
      freeBytes = 3000n + reserveBytes - 1n
      const stopBeforeSpaceFailure = stopEnv
      const installBeforeSpaceFailure = installCalls.length
      const mkdirBeforeSpaceFailure = mkdirPath
      let beforeInstallAfterSpaceFailure = false
      await assert.rejects(packagedService.apply(preparedId, {
        beforeInstall: async () => { beforeInstallAfterSpaceFailure = true }
      }), (error) => error.code === 'insufficient_update_cache_space'
        && error.message.includes('需要 0.6 GB') && error.message.includes('当前可用 0.5 GB'))
      assert.equal(beforeInstallAfterSpaceFailure, false)
      assert.equal(stopEnv, stopBeforeSpaceFailure)
      assert.equal(installCalls.length, installBeforeSpaceFailure)
      assert.equal(packagedService.preparedIds.has(preparedId), true, 'low-space apply keeps the prepared update retryable')
      assert.equal(packagedService.electronDownloaded, true)
      assert.equal(mkdirPath, mkdirBeforeSpaceFailure, 'low-space apply must fail before creating the installer temp directory')

      freeBytes = 3000n + reserveBytes
      cacheRedirected = true
      await assert.rejects(packagedService.apply(preparedId), (error) => error.code === 'update_cache_space_unavailable')
      assert.equal(installCalls.length, installBeforeSpaceFailure, 'a cache redirected off the install volume cannot launch')
      cacheRedirected = false

      mkdirError = Object.assign(new Error('access denied'), { code: 'EACCES' })
      const priorStopCalls = stopEnv
      await assert.rejects(packagedService.apply(preparedId), { code: 'app_update_temp_dir_failed' })
      assert.equal(installCalls.length, installBeforeSpaceFailure)
      assert.equal(stopEnv, priorStopCalls, 'temp directory failure must happen before stopping the managed node')
      mkdirError = null

      delete process.env.TEMP
      delete process.env.TMP
      delete process.env.TETHER_UPDATER_TEMP
      installError = new Error('synchronous install call failure')
      await assert.rejects(packagedService.apply(preparedId), /synchronous install call failure/)
      assert.equal(process.env.TEMP, undefined)
      assert.equal(process.env.TMP, undefined)
      assert.equal(process.env.TETHER_UPDATER_TEMP, undefined)
      assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'update-result.json'), 'utf8')).ok, false)
      assert.equal(updater.autoInstallOnAppQuit, true)
      available = true
      assert.equal((await packagedService.check()).prepared[0].prepared_id, preparedId)
      assert.equal((await packagedService.prepare()).prepared_id, preparedId)
      process.env.TEMP = 'before-temp'
      process.env.TMP = 'before-tmp'
      process.env.TETHER_UPDATER_TEMP = 'before-installer-temp'

      installError = null
      const loadForInstall = Module._load
      Module._load = (request, ...args) => request === 'electron' ? { autoUpdater: new EventEmitter() }
        : loadForInstall.call(Module, request, ...args)
      try {
        const applying = packagedService.apply(preparedId, {
          beforeInstall: async () => { beforeInstallTemp = { temp: process.env.TEMP, tmp: process.env.TMP } }
        })
        await assert.rejects(packagedService.apply(preparedId), { code: 'update_installing' })
        appEvents.emit('quit', {}, 0)
        assert.equal(updater.autoInstallOnAppQuit, false)
        await applying
        await assert.rejects(packagedService.apply(preparedId), { code: 'update_installing' })
        await new Promise(setImmediate)
      } finally { Module._load = loadForInstall }
      assert.equal(installCalls.length, installBeforeSpaceFailure + 2, 'one synchronous failure and one accepted launch')
      assert.equal(appQuits, 1)
      assert.equal(readReceipt().status, 'installing')
      packagedService.app.getVersion = () => updateInfo.version
      await packagedService.startAppUpdateBridge()
      assert.equal(readReceipt().status, 'completed')
      assert.equal(readReceipt().target_version, updateInfo.version)
      const completedReceipt = fs.readFileSync(receiptFile, 'utf8')
      await packagedService.closeAppUpdateBridge()
      packagedService.app.getVersion = () => '0.5.5'
      assert.equal(mkdirPath, installerTemp)
      assert.equal(probePrefix, path.join(installerTemp, 'write-probe-'))
      assert.equal(removedProbe, `${probePrefix}fixture`)
      assert.deepEqual(beforeInstallTemp, { temp: 'before-temp', tmp: 'before-tmp' })
      assert.deepEqual(stopEnv, { temp: 'before-temp', tmp: 'before-tmp' })
      for (const call of installCalls) {
        assert.deepEqual(call, { args: [true, true], temp: installerTemp, tmp: installerTemp, installerTemp })
      }
      assert.equal(process.env.TEMP, 'before-temp')
      assert.equal(process.env.TMP, 'before-tmp')
      assert.equal(process.env.TETHER_UPDATER_TEMP, 'before-installer-temp')

      mkdirError = null
      legacyIsRelocated = true
      packagedService.windowsCachePromise = null
      await packagedService.windowsUpdateLocation()
      assert.equal(updater.downloadedUpdateHelper.cacheDir, stagedLegacyCache,
        'reuse an existing user cache junction already on the installation volume')

      legacyIsRelocated = false
      physicalExecutable = 'C:\\Program Files\\Tether\\Tether.exe'
      packagedService.windowsCachePromise = null
      await packagedService.windowsUpdateLocation()
      assert.equal(updater.downloadedUpdateHelper.cacheDir, legacyCache,
        'Program Files updates use the current user cache when it is on the same volume')

      physicalExecutable = 'D:\\Program Files\\Tether\\Tether.exe'
      packagedService.windowsCachePromise = null
      mkdirError = Object.assign(new Error('installed volume is read-only to this user'), { code: 'EACCES' })
      await assert.rejects(packagedService.windowsUpdateLocation(),
        (error) => error.code === 'app_update_cache_location_unavailable')
      assert.equal(packagedService.windowsCachePromise, null, 'cache setup failure can be retried')

      // Exercise the installed updater's request/redirect adapter with local streams only.
      mkdirError = null
      physicalExecutable = 'E:\\Apps\\Tether\\Tether.exe'
      updater.differentialDownloadInstaller = async () => true
      packagedService = makePackagedService()
      const { ElectronHttpExecutor } = appRequire('electron-updater/out/electronHttpExecutor')
      const { GitHubProvider } = appRequire('electron-updater/out/providers/GitHubProvider')
      const { CancellationToken } = appRequire('builder-util-runtime')
      const publicProvider = Object.assign(Object.create(GitHubProvider.prototype), provider)
      const executor = updater.httpExecutor = new ElectronHttpExecutor()
      const originalDownload = executor.download
      const asset = 'https://github.com/qi001007/tether-harness/releases/download/v1/Tether-win.exe'
      publicProvider.resolveFiles = ({ files }) => files.map((info) => ({ url: new URL(info.url, asset), info }))
      const redirect = 'https://release-assets.githubusercontent.com/installer?signature=secret-fixture'
      const staged = path.join(temp, 'network-stage.exe')
      const writerClosing = Promise.withResolvers()
      const writerDrain = Promise.withResolvers()
      const requestDrain = Promise.withResolvers()
      const restoreStarted = Promise.withResolvers()
      const restore = Promise.withResolvers()
      const modes = []
      const requests = []
      const targets = []
      const rangeRequests = []
      let signatureChecks = 0
      let mode, scenario, payload, selected, token, systemResponse, simulatedTime, feeds = 0
      const hash = (bytes) => createHash('sha512').update(bytes).digest('base64')
      const slowChunk = 512 * 1024
      const deltaSource = Buffer.alloc(64 * 1024, 89)
      const deltaLiteral = Buffer.alloc(6 * 1024 * 1024, 28)
      const reconstructed = Buffer.concat([deltaLiteral, deltaSource])
      const deltaHeader = Buffer.from(JSON.stringify({ format: 1, operations: [[-1, deltaLiteral.length], [0, deltaSource.length]] }))
      const deltaHeaderSize = Buffer.alloc(4)
      deltaHeaderSize.writeUInt32BE(deltaHeader.length)
      const patch = Buffer.concat([deltaHeaderSize, deltaHeader, deltaLiteral])
      const isDelta = (name) => name.startsWith('adaptive-delta')
      const afterStageWrite = (stage, size, callback) => {
        const wait = () => {
          if ((fs.statSync(stage, { throwIfNoEntry: false })?.size || 0) >= size) callback()
          else setImmediate(wait)
        }
        setImmediate(wait)
      }
      networkSession.setProxy = async ({ mode: next }) => {
        modes.push(next)
        if (next === 'direct') assert.equal(fs.existsSync(staged), false, 'the first attempt removed its partial file')
        if (next === 'system' && mode === 'direct' && scenario === 'partial') {
          restoreStarted.resolve()
          await restore.promise
        }
        mode = next
      }
      networkSession.closeAllConnections = async () => { modes.push(`close:${mode}`) }
      directNetworkSession.setProxy = async ({ mode: next }) => { assert.equal(next, 'direct') }
      updater.checkForUpdates = async () => {
        feeds++
        if (scenario === 'feed') throw new Error('net::ERR_CONNECTION_CLOSED')
        if (scenario === 'feed-recovery' && mode === 'system') throw new Error('net::ERR_CONNECTION_CLOSED')
        updater.updateInfoAndProvider = { info: selected, provider: publicProvider }
        return { isUpdateAvailable: true, updateInfo: selected, cancellationToken: token }
      }
      updater.downloadUpdate = async (cancellationToken) => {
        const target = updater.updateInfoAndProvider
        const [file] = target.provider.resolveFiles(target.info)
        targets.push(target)
        const helper = updater.downloadedUpdateHelper
        if (isDelta(scenario)) {
          const cacheDir = helper.cacheDir
          helper.cacheDir = temp
          try {
            assert.equal(await updater.differentialDownloadInstaller(file, { updateInfoAndProvider: target, cancellationToken }, staged,
              target.provider, 'delta-source.exe'), false)
          } finally { helper.cacheDir = cacheDir }
        } else await executor.download(file.url, staged, { cancellationToken, sha512: file.info.sha512 })
        assert.equal(mode, packagedService.windowsNetworkMode, 'the normal signature check runs after proxy restoration')
        signatureChecks++
        if (scenario === 'signature') {
          fs.unlinkSync(staged)
          throw Object.assign(new Error('signature mismatch'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' })
        }
        fs.renameSync(staged, helper.file)
        helper.downloadedFileInfo.sha512 = file.info.sha512
        updater.emit('update-downloaded', target.info)
      }
      executor.createRequest = function (options, onResponse) {
        const request = new EventEmitter()
        const close = () => queueMicrotask(() => request.emit('close'))
        const originalAsset = options.hostname === 'github.com'
        const route = this.cachedSession === directNetworkSession ? 'direct' : mode
        const partial = !originalAsset && scenario === 'partial' && mode === 'system'
        request.abort = partial ? () => { void requestDrain.promise.then(close) } : close
        request.end = () => queueMicrotask(() => {
          requests.push([route, options.hostname, options.path])
          if (originalAsset) return request.emit('redirect', 302, 'GET', redirect)
          if (scenario === 'cancel') return token.cancel()
          if (scenario === 'auth') {
            request.emit('login')
            return request.emit('error', new Error('net::ERR_CONNECTION_CLOSED'))
          }
          const error = scenario === 'cert' ? 'ERR_CERT_AUTHORITY_INVALID'
            : scenario === 'connection' ? 'ERR_CONNECTION_CLOSED' : null
          if (error) return request.emit('error', new Error(`net::${error}`))
          const response = new PassThrough()
          response.statusCode = scenario === 'http' ? 403 : 200
          response.headers = {}
          if (scenario.startsWith('adaptive-')) {
            const range = /^bytes=(\d+)-(\d+)$/.exec(options.headers?.Range || '')
            const stage = isDelta(scenario) ? `${staged}.delta` : staged
            response.on('end', close)
            if (range) {
              const [, from, to] = range.map(Number)
              rangeRequests.push({ route, from, to })
              const probe = to < payload.length - 1
              if (!probe && route === 'direct' && scenario === 'adaptive-cancel') return token.cancel()
              if (scenario === 'adaptive-parallel-fallback' && route === 'system' && !probe) {
                onResponse(response)
                return response.end()
              }
              if (scenario === 'adaptive-no-range' || (!probe && route === 'direct' && scenario === 'adaptive-recover')) {
                onResponse(response) // A server that ignores the resumed Range must never be appended.
                return response.end()
              }
              response.statusCode = 206
              response.headers['content-range'] = `bytes ${from}-${to}/${payload.length}`
              onResponse(response)
              if (route === 'direct' && scenario === 'adaptive-interrupted') {
                response.write(payload.subarray(from, from + slowChunk))
                return afterStageWrite(stage, from + slowChunk, () => response.destroy(new Error('net::ERR_CONNECTION_RESET')))
              }
              if (probe) {
                simulatedTime += scenario === 'adaptive-slower' || scenario.startsWith('adaptive-parallel') ? 4500 : 375
                if (scenario === 'adaptive-slower') {
                  response.on('end', () => setImmediate(() => systemResponse.end(payload.subarray(2 * slowChunk))))
                }
              }
              const data = payload.subarray(from, to + 1)
              return response.end(!probe && scenario === 'adaptive-corrupt' ? Buffer.alloc(data.length, 3) : data)
            }
            if (scenario === 'adaptive-no-range' && route === 'direct') {
              onResponse(response)
              return response.end(payload)
            }
            assert.equal(route, 'system')
            onResponse(response)
            systemResponse = response
            response.write(payload.subarray(0, slowChunk))
            afterStageWrite(stage, slowChunk, () => {
              if (['adaptive-interrupted', 'adaptive-delta-interrupted', 'adaptive-no-range'].includes(scenario)) {
                return response.destroy(new Error('net::ERR_CONNECTION_CLOSED'))
              }
              simulatedTime += 8500
              if (scenario === 'adaptive-near-end') response.end(payload.subarray(slowChunk))
              else response.write(payload.subarray(slowChunk, scenario === 'adaptive-parallel' ? 3 * 1024 * 1024 : 2 * slowChunk))
            })
            return
          }
          onResponse(response)
          if (partial) {
            response.write(payload.subarray(0, 3))
            response.destroy(new Error('net::ERR_CONNECTION_CLOSED'))
          } else {
            response.end(scenario === 'checksum' ? 'different bytes' : payload)
            response.on('end', close)
          }
        })
        return request
      }
      const select = (name) => {
        scenario = name
        payload = name.startsWith('adaptive-parallel')
          ? Buffer.concat(Array.from({ length: 22 }, (_, i) => Buffer.alloc(1024 * 1024, name.length + i)))
          : isDelta(name) ? patch : name.startsWith('adaptive-')
          ? Buffer.concat([Buffer.alloc(slowChunk, name.length), Buffer.alloc(6 * 1024 * 1024 - slowChunk, 77)])
          : Buffer.from(`installer ${name}`)
        const installer = isDelta(name) ? reconstructed : payload
        selected = { version: updateInfo.version, files: [{ url: asset, size: installer.length, sha512: hash(installer) }] }
        if (isDelta(name)) {
          selected.tetherDelta = [{ fromVersion: '0.5.5', toVersion: updateInfo.version, sourceSize: deltaSource.length,
            sourceSha512: hash(deltaSource), size: patch.length, sha512: hash(patch), path: 'update-fixture.delta' }]
        }
        token = new CancellationToken()
      }
      const originalWriteStream = fs.createWriteStream
      fs.createWriteStream = (filename, ...args) => {
        if (filename === staged && scenario === 'disk') return originalWriteStream(path.join(staged, 'missing'), ...args)
        const stream = originalWriteStream(filename, ...args)
        if (filename !== staged || mode !== 'system' || scenario !== 'partial') return stream
        const destroy = stream._destroy.bind(stream)
        stream._destroy = (error, done) => destroy(error, (cause) => {
          writerClosing.resolve()
          void writerDrain.promise.then(() => done(cause))
        })
        return stream
      }
      try {
        select('partial')
        const checking = packagedService.check()
        const firstPrepare = packagedService.prepare()
        const secondPrepare = packagedService.prepare()
        await checking
        await writerClosing.promise
        assert.deepEqual(modes, ['system', 'close:system'])
        assert.equal((await packagedService.status()).prepared.length, 0)
        requestDrain.resolve()
        await new Promise(setImmediate)
        assert.deepEqual(modes, ['system', 'close:system'], 'request close alone cannot release a writer still closing')
        writerDrain.resolve()
        await restoreStarted.promise
        assert.equal(targets.length, 1, 'both network attempts share one NSIS download task')
        assert.deepEqual(requests.filter(([, host]) => host === 'github.com'), [
          ['system', 'github.com', new URL(asset).pathname], ['direct', 'github.com', new URL(asset).pathname]
        ])
        assert.deepEqual(fs.readFileSync(staged), payload)
        assert.equal(signatureChecks, 0)
        assert.equal(fs.existsSync(path.join(userData, 'update-result.json')), false)
        assert.equal((await packagedService.status()).prepared.length, 0, 'restore must complete before preparing')
        restore.resolve()
        const [first, second] = await Promise.all([firstPrepare, secondPrepare])
        assert.equal(first.prepared_id, second.prepared_id)
        assert.equal(feeds, 1)
        assert.equal(signatureChecks, 1)
        assert.equal(fs.existsSync(staged), false)
        assert.deepEqual(modes, ['system', 'close:system', 'close:system', 'direct', 'system', 'close:system'])
        const receipt = readReceipt()
        assert.deepEqual(receipt.attempts.map(({ network_mode, download_method, payload_bytes, error_code }) =>
          [network_mode, download_method, payload_bytes, error_code]), [
          ['system', 'full', 3, 'ERR_CONNECTION_CLOSED'], ['direct', 'full', payload.length, 'ok']
        ])
        assert.equal(receipt.attempts[0].payload_bytes_observed, true)
        assert.ok(receipt.attempts.every(({ duration_ms }) => Number.isInteger(duration_ms) && duration_ms >= 0))
        assert.ok(!JSON.stringify(receipt).includes('secret-fixture'))
        assert.equal(executor.download, originalDownload)

        for (const [name, code] of [['http', 'http_403'], ['auth', 'update_authentication_failed'],
          ['cert', 'ERR_CERT_AUTHORITY_INVALID'], ['checksum', 'ERR_CHECKSUM_MISMATCH'], ['cancel', 'update_cancelled'],
          ['disk', 'ENOENT'], ['signature', 'ERR_UPDATER_INVALID_SIGNATURE']]) {
          select(name)
          await Promise.all([packagedService.check(), assert.rejects(packagedService.prepare(), { code })])
          assert.deepEqual(readReceipt().attempts.map(({ network_mode, error_code }) => [network_mode, error_code]), [['system', code]])
          assert.equal((await packagedService.status()).prepared.length, 0, 'a changed digest invalidates the old prepared ID')
        }
        select('connection')
        await Promise.all([packagedService.check(), assert.rejects(packagedService.prepare(), { code: 'ERR_CONNECTION_CLOSED' })])
        assert.deepEqual(readReceipt().attempts.map(({ network_mode, payload_bytes }) => [network_mode, payload_bytes]),
          [['system', null], ['direct', null]])
        assert.equal(mode, 'system')
        packagedService.windowsNetworkMode = 'direct'
        await assert.rejects(packagedService.prepare(), { code: 'ERR_CONNECTION_CLOSED' })
        assert.deepEqual(readReceipt().attempts.map(({ network_mode }) => network_mode), ['direct'])
        select('feed')
        packagedService.windowsNetworkMode = 'system'
        publicProvider.baseUrl = new URL('https://github.com')
        publicProvider.baseApiUrl = new URL('https://api.github.com')
        updater.clientPromise = Promise.resolve(publicProvider)
        fs.writeFileSync(receiptFile, completedReceipt)
        await assert.rejects(packagedService.check(), { code: 'ERR_CONNECTION_CLOSED', message: /APP 更新检查失败/ })
        assert.equal(fs.readFileSync(receiptFile, 'utf8'), completedReceipt)
        const failedCheck = JSON.parse(fs.readFileSync(path.join(path.dirname(receiptFile), 'windows-app-check-failure.json'), 'utf8'))
        assert.equal(failedCheck.status, 'failed')
        assert.equal(failedCheck.target_version, null)
        assert.equal(failedCheck.error_code, 'ERR_CONNECTION_CLOSED')
        assert.deepEqual(failedCheck.attempts.map(({ stage, network_mode }) => [stage, network_mode]),
          [['check', 'system'], ['check', 'direct']])
        select('feed-recovery')
        const beforeRecovery = feeds
        await Promise.all([packagedService.check(), packagedService.prepare()])
        assert.equal(feeds - beforeRecovery, 2)
        assert.equal(mode, 'system')
        assert.equal(readReceipt().attempts.at(-1).network_mode, 'direct')
        assert.equal(readReceipt().attempts.at(-1).error_code, 'ok')

        const originalNow = Object.getOwnPropertyDescriptor(performance, 'now')
        Object.defineProperty(performance, 'now', { configurable: true, value: () => simulatedTime })
        fs.writeFileSync(path.join(temp, 'delta-source.exe'), deltaSource)
        freeBytes = reserveBytes + 64n * 1024n * 1024n
        try {
          for (const [name, fallback] of [['adaptive-faster', false], ['adaptive-recover', true], ['adaptive-delta', false]]) {
            if (name === 'adaptive-delta' && process.arch !== 'x64') continue
            rangeRequests.length = 0
            simulatedTime = 0
            select(name)
            await Promise.all([packagedService.check(), packagedService.prepare()])
            assert.deepEqual(fs.readFileSync(updater.downloadedUpdateHelper.file), name === 'adaptive-delta' ? reconstructed : payload)
            const receipt = readReceipt()
            const { attempts } = receipt
            assert.equal(attempts[0].error_code, 'update_download_slow')
            assert.equal(attempts.at(-1).download_method, name === 'adaptive-delta' ? 'delta' : 'full')
            assert.equal(attempts.at(-1).network_mode, fallback ? 'system' : 'direct')
            assert.equal(rangeRequests.length, fallback ? 3 : 2)
            assert.equal(rangeRequests[0].to - rangeRequests[0].from + 1, slowChunk)
            assert.equal(rangeRequests[1].route, 'direct')
            assert.ok(rangeRequests[1].from >= slowChunk, 'the verified route resumes at the on-disk prefix')
            assert.equal(rangeRequests[1].to, payload.length - 1)
            assert.equal(attempts.at(-1).resumed_from_bytes, rangeRequests.at(-1).from)
            assert.equal(attempts.at(-1).payload_bytes + attempts.at(-1).resumed_from_bytes, payload.length)
            assert.equal(receipt.payload_bytes, payload.length)
            if (fallback) assert.deepEqual(rangeRequests[2], { ...rangeRequests[1], route: 'system' })
          }
          for (const name of ['adaptive-parallel', 'adaptive-parallel-fallback']) {
            rangeRequests.length = 0
            simulatedTime = 0
            select(name)
            await Promise.all([packagedService.check(), packagedService.prepare()])
            const ranges = rangeRequests.filter(item => item.route === 'system').sort((a, b) => a.from - b.from)
            assert.equal(ranges.length, 4)
            assert.ok(ranges[0].from >= slowChunk)
            for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i].from, ranges[i - 1].to + 1)
            assert.equal(ranges.at(-1).to, payload.length - 1)
            assert.deepEqual(fs.readFileSync(updater.downloadedUpdateHelper.file), payload)
            assert.equal(readReceipt().payload_bytes, payload.length)
          }
          for (const [name, probes] of [['adaptive-slower', 1], ['adaptive-near-end', 0]]) {
            rangeRequests.length = 0
            simulatedTime = 0
            select(name)
            await Promise.all([packagedService.check(), packagedService.prepare()])
            assert.equal(rangeRequests.length, probes)
            assert.deepEqual(readReceipt().attempts.map(({ network_mode }) => network_mode), ['system'])
          }
          for (const name of ['adaptive-interrupted', 'adaptive-delta-interrupted', 'adaptive-no-range']) {
            if (isDelta(name) && process.arch !== 'x64') continue
            rangeRequests.length = 0
            simulatedTime = 0
            select(name)
            await Promise.all([packagedService.check(), packagedService.prepare()])
            const expectedRanges = [{ route: 'direct', from: slowChunk, to: payload.length - 1 }]
            const expectedAttempts = [['system', 'ERR_CONNECTION_CLOSED', undefined]]
            if (name === 'adaptive-interrupted') {
              expectedRanges.push({ route: 'system', from: 2 * slowChunk, to: payload.length - 1 })
              expectedAttempts.push(['direct', 'ERR_CONNECTION_RESET', slowChunk], ['system', 'ok', 2 * slowChunk])
            } else if (name === 'adaptive-no-range') {
              expectedRanges.push({ route: 'system', from: slowChunk, to: payload.length - 1 })
              expectedAttempts.push(['direct', 'update_invalid_range', slowChunk],
                ['system', 'update_invalid_range', slowChunk], ['direct', 'ok', 0])
            } else {
              expectedAttempts.push(['direct', 'ok', slowChunk])
            }
            assert.deepEqual(rangeRequests, expectedRanges)
            const receipt = readReceipt()
            assert.deepEqual(receipt.attempts.map(({ network_mode, error_code, resumed_from_bytes }) =>
              [network_mode, error_code, resumed_from_bytes]), expectedAttempts)
            assert.equal(receipt.download_method, isDelta(name) ? 'delta' : 'full')
            assert.equal(receipt.payload_bytes, payload.length)
            assert.deepEqual(fs.readFileSync(updater.downloadedUpdateHelper.file), isDelta(name) ? reconstructed : payload)
          }
          for (const [name, code] of [['adaptive-cancel', 'update_cancelled'], ['adaptive-corrupt', 'ERR_CHECKSUM_MISMATCH']]) {
            simulatedTime = 0
            select(name)
            const signatures = signatureChecks
            await Promise.all([packagedService.check(), assert.rejects(packagedService.prepare(), { code })])
            assert.equal(signatureChecks, signatures)
            assert.equal(fs.existsSync(staged), false)
          }
        } finally {
          if (originalNow) Object.defineProperty(performance, 'now', originalNow)
          else delete performance.now
        }
      } finally {
        fs.createWriteStream = originalWriteStream
      }
    } finally {
      Module._load = loadWithoutUpdater
      fs.mkdirSync = originalMkdirSync
      fs.mkdtempSync = originalMkdtempSync
      fs.rmdirSync = originalRmdirSync
      fs.statfsSync = originalStatfsSync
      fs.realpathSync.native = originalRealpathNative
      if (originalTemp === undefined) delete process.env.TEMP
      else process.env.TEMP = originalTemp
      if (originalTmp === undefined) delete process.env.TMP
      else process.env.TMP = originalTmp
      if (originalInstallerTemp === undefined) delete process.env.TETHER_UPDATER_TEMP
      else process.env.TETHER_UPDATER_TEMP = originalInstallerTemp
    }
  }

  const originalElectronUpdater = service.electronUpdater
  const originalAppEnv = service.env
  const originalGetVersion = service.app.getVersion
  service.electronUpdater = {}
  service.deviceId = 'DESKTOP-LOCAL'
  service.env = { TETHER_DEVICE: 'stale-environment-id', TETHER_CONTROLLER_URL: 'wss://HUB.EXAMPLE:443/ws/node' }
  service.app.getVersion = () => '0.5.6'
  const bridgeStatus = await service.status()
  assert.equal(bridgeStatus.device_id, 'DESKTOP-LOCAL')
  assert.equal(bridgeStatus.controller_origin, 'https://hub.example')
  assert.equal(bridgeStatus.current_version, '0.5.6')
  assert.ok(!Object.hasOwn(bridgeStatus, 'token'))

  const identity = { actorId: 'actor-1', controllerOrigin: 'https://hub.example',
    deviceId: 'DESKTOP-LOCAL', endpoint: 'http://127.0.0.1:43123/v1/update' }
  assert.equal(service.shouldRefreshAppUpdateBridgeRegistration(identity), true)
  service.rememberAppUpdateBridgeRegistration(identity)
  assert.equal(service.shouldRefreshAppUpdateBridgeRegistration(identity), false,
    'a healthy registered identity does not repeat state and registration requests')
  assert.equal(service.shouldRefreshAppUpdateBridgeRegistration({ ...identity, actorId: 'actor-2' }), true)
  assert.equal(service.shouldRefreshAppUpdateBridgeRegistration({ ...identity, controllerOrigin: 'https://other.example' }), true)
  assert.equal(service.shouldRefreshAppUpdateBridgeRegistration({ ...identity, deviceId: 'LAPTOP-01' }), true)
  assert.equal(service.shouldRefreshAppUpdateBridgeRegistration({ ...identity, endpoint: 'http://127.0.0.1:43124/v1/update' }), true)
  const reconnected = (online, lastSeen, available = false) => service.isAppUpdateBridgeReconnect({
    device_id: 'DESKTOP-LOCAL', online, last_seen: lastSeen,
    capabilities: { app_update_bridge_registration: 1, app_update_bridge_available: available }
  })
  assert.equal(reconnected(true, '2026-11-13T00:00:00Z'), true)
  assert.equal(reconnected(true, '2026-11-13T00:00:00Z'), false,
    'repeated healthy event snapshots do not trigger another registration')
  assert.equal(reconnected(true, '2026-11-13T00:00:00Z', true), false)
  assert.equal(reconnected(false, '2026-11-13T00:00:01Z'), false)
  assert.equal(reconnected(true, '2026-11-13T00:00:02Z'), true,
    'an online event after the Node was offline refreshes the bridge')
  const restartedService = new UpdateService({ repoRoot, dataDir, python: 'python-fixture',
    env: {}, app: { getPath: () => userData, isPackaged: false }, deviceId: 'DESKTOP-LOCAL', exec })
  assert.equal(restartedService.shouldRefreshAppUpdateBridgeRegistration(identity), true,
    'a new APP process has no in-memory registration key and can rebind after Node restart')
  service.electronUpdater = originalElectronUpdater
  service.env = originalAppEnv
  service.app.getVersion = originalGetVersion
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
