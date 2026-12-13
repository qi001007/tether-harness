import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Supervisor } from '../apps/tether-app/supervisor.js'
import { canResumeManagedNode, completedStandaloneInstall, finishStandaloneUpgrade, idleForMigration, ownerDevice } from '../apps/tether-app/standalone-node-migration.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('offline recovery uses an existing matching workspace, never a separate external node', () => {
  const config = {
    device: 'desktop', nodeMode: 'external', nodeToken: 'fixture',
    managedNode: { workspace: root, database: fileURLToPath(import.meta.url), consolePort: 18894, localApiToken: 'x'.repeat(40) }
  }
  assert.equal(canResumeManagedNode(config, 'desktop', 18894), true)
  assert.equal(canResumeManagedNode(config, 'other', 18894), false)
  assert.equal(canResumeManagedNode({ ...config, externalNode: {} }, 'desktop', 18894), false)
  assert.equal(canResumeManagedNode(config, 'desktop', 18895), false)
  config.managedNode.database = path.join(root, 'nonexistent-node-fixture.db')
  assert.equal(canResumeManagedNode(config, 'desktop', 18894), false)
})

test('an old Windows installation can hand over only its own idle device', () => {
  const device = { device_id: 'a', owner_id: 'owner', online: true }
  const state = { user: { user_id: 'owner' }, devices: [device], runs: [] }
  const sessions = { sessions: [] }, jobs = { jobs: [{ state: 'interrupted' }] }, copy = { state: 'idle' }
  assert.equal(ownerDevice(state, 'a'), device)
  assert.equal(ownerDevice({ ...state, user: { user_id: 'other' } }, 'a'), null)
  assert.equal(idleForMigration(state, sessions, jobs, copy, 'a'), true)
  assert.equal(idleForMigration(state, { sessions: [{ status: 'running' }] }, jobs, copy, 'a'), false)
  assert.equal(idleForMigration(state, { sessions: [{ status: 'unknown' }] }, jobs, copy, 'a'), false)
  assert.equal(idleForMigration(state, sessions, [{ state: 'verifying' }], copy, 'a'), false)
  assert.equal(idleForMigration(state, sessions, jobs, { state: 'running' }, 'a'), false)
  assert.equal(idleForMigration({ ...state, runs: [{ device_id: 'a', state: 'dispatching' }] },
    sessions, jobs, copy, 'a'), false)
})

test('standalone adoption retries transient failures, rechecks serially and starts one switch', async () => {
  const calls = []
  const logs = []
  const waits = []
  const state = { user: { user_id: 'owner' }, devices: [{ device_id: 'a', online: true, owner_id: 'owner' }], runs: [] }
  const helper = new EventEmitter()
  helper.stdout = new PassThrough()
  helper.unref = () => calls.push('unref')
  let plans = 0
  let activeReads = 0
  let copies = 0
  const settings = {
    systemRoot: root,
    dataDir: path.join(root, 'migration-retry-fixture'), resources: root, nodeMode: 'external', device: 'a', updated: true,
    app: { getPath: () => 'Tether.exe', quit: () => calls.push('quit') },
    log: (message) => logs.push(message),
    wait: async (ms) => { waits.push(ms) },
    execImpl: async (_file, args, options) => {
      assert.ok(args.includes('Plan'))
      assert.equal(options.encoding, 'buffer')
      if (++plans === 1) throw new Error('private process details')
      return { stdout: Buffer.from('\uFEFF' + JSON.stringify({
        status: 'plan', device: 'a', switch_ready: true, workspace: '工作区'
      }), 'utf16le') }
    },
    read: async (route, body) => {
      assert.equal(++activeReads, 1)
      await new Promise(setImmediate)
      activeReads -= 1
      const step = route.split('/').at(-1)
      calls.push(step)
      if (step === 'state' || step === 'sessions') assert.equal(body, undefined)
      else assert.deepEqual(body, {})
      if (step === 'state') return state
      if (step === 'sessions') return { sessions: [{ status: 'completed' }] }
      if (step === 'transfer_job_list') return { jobs: [] }
      if (++copies === 1) throw Object.assign(new Error('private Hub details'), { status: 409 })
      return { state: 'idle' }
    },
    spawnImpl: (file, args, options) => {
      assert.equal(file, path.join(root, 'tether-runtime', 'components', 'nodejs', 'node.exe'))
      assert.deepEqual(args, [path.join(root, 'tools', 'standalone-node-helper.cjs'), settings.dataDir, String(process.pid)])
      assert.ok(options.detached && options.windowsHide)
      calls.push('switch')
      return helper
    }
  }
  await Promise.all([finishStandaloneUpgrade(settings), finishStandaloneUpgrade(settings)])
  helper.stdout.write('TETHER_MIGRATION_READY\nTETHER_MIGRATION_READY\n')
  helper.stdout.end()
  await finishStandaloneUpgrade(settings)
  assert.deepEqual(waits, [2000, 2000])
  assert.deepEqual(calls, [
    'state', 'sessions', 'transfer_job_list', 'transfer_status',
    'state', 'sessions', 'transfer_job_list', 'transfer_status', 'state', 'switch', 'unref', 'quit'
  ])
  assert.deepEqual(logs, ['Standalone Node migration plan unavailable', 'Standalone Node migration copy status unavailable (HTTP 409)'])
})

test('standalone adoption refuses mismatched or busy devices and stops after three unavailable checks', async () => {
  const matching = { user: { user_id: 'owner' }, devices: [{ device_id: 'a', online: true, owner_id: 'owner' }], runs: [] }
  const readsExpected = { ordinary_start: 0, app_in_use: 0, wrong_plan_device: 0, wrong_owner: 1,
    owner_changed: 5, busy: 1, offline: 3, dsh_busy: 2, dsh_denied: 2, wrong_transfer_target: 4 }
  for (const [scenario, expectedReads] of Object.entries(readsExpected)) {
    let reads = 0
    await finishStandaloneUpgrade({
      systemRoot: root,
      dataDir: path.join(root, 'migration-refusal-fixture'), resources: root, nodeMode: 'external', device: 'a',
      updated: scenario !== 'ordinary_start', canSwitch: () => scenario !== 'app_in_use',
      app: { getPath: () => 'Tether.exe' },
      log: () => {},
      wait: async () => {},
      execImpl: async () => ({ stdout: Buffer.from(JSON.stringify({
        status: 'plan', device: scenario === 'wrong_plan_device' ? 'b' : 'a', switch_ready: true
      })) }),
      read: async (route) => {
        reads += 1
        if (scenario === 'offline') throw new Error('unavailable')
        if (scenario === 'wrong_owner') return { ...matching, user: { user_id: 'other' } }
        if (scenario === 'busy') return { ...matching, runs: [{ device_id: 'a', state: 'dispatching' }] }
        if (route.endsWith('/sessions')) {
          if (scenario === 'dsh_denied') throw Object.assign(new Error('private HTTP error'), { status: 403 })
          return { sessions: scenario === 'dsh_busy' ? [{ status: 'running' }] : [] }
        }
        if (route.endsWith('/transfer_job_list')) return { jobs: [], target_id: scenario === 'wrong_transfer_target' ? 'b' : 'a' }
        if (route.endsWith('/transfer_status')) return { state: 'idle' }
        return scenario === 'owner_changed' && reads > 1 ? { ...matching, user: { user_id: 'other' } } : matching
      },
      spawnImpl: () => assert.fail('unverified switch')
    })
    assert.equal(reads, expectedReads, scenario)
  }
})

test('standalone adoption cancels the waiting helper if the APP becomes active before handoff', async () => {
  let appUsed = false
  let helperStopped = false
  const helper = new EventEmitter()
  helper.stdout = new PassThrough()
  helper.kill = () => { helperStopped = true }
  const state = { user: { user_id: 'owner' }, devices: [{ device_id: 'a', online: true, owner_id: 'owner' }], runs: [] }
  await finishStandaloneUpgrade({
    systemRoot: root, dataDir: path.join(root, 'migration-active-fixture'), resources: root,
    nodeMode: 'external', device: 'a', updated: true, canSwitch: () => !appUsed,
    app: { getPath: () => 'Tether.exe', quit: () => assert.fail('APP is in use') },
    log: () => {},
    execImpl: async () => ({ stdout: Buffer.from(JSON.stringify({ status: 'plan', device: 'a', switch_ready: true })) }),
    read: async (route) => ({ state, sessions: { sessions: [] }, transfer_job_list: { jobs: [] },
      transfer_status: { state: 'idle' } })[route.split('/').at(-1)],
    spawnImpl: () => helper
  })
  appUsed = true
  helper.stdout.end('TETHER_MIGRATION_READY\n')
  assert.equal(helperStopped, true)
  helper.emit('exit', null)
})

function deferredAdoptionFixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-deferred-adoption-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const receiptFile = path.join(dataDir, 'updates', 'windows-app-receipt.json')
  const pendingFile = path.join(dataDir, 'private', 'standalone-node-adoption-pending.json')
  const journalFile = path.join(dataDir, 'private', 'standalone-node-migration.json')
  fs.mkdirSync(path.dirname(receiptFile))
  const startedAt = Date.now()
  const receipt = { status: 'completed', target_version: '1.0.4', from_version: '1.0.3', updated_at: new Date(startedAt).toISOString() }
  fs.writeFileSync(receiptFile, JSON.stringify(receipt))
  const state = { user: { user_id: 'owner' }, devices: [{ device_id: 'a', online: true, owner_id: 'owner' }], runs: [] }
  const plan = { status: 'plan', device: 'a', switch_ready: true, workspace: dataDir, database: path.join(dataDir, 'node.db'),
    legacy_executable: process.execPath, listener_executable: process.execPath, console_port: 18894 }
  const config = { device: 'a', nodeMode: 'external', url: 'https://hub.example' }
  const calls = []
  const helper = Object.assign(new EventEmitter(), { stdout: new PassThrough(), unref() {} })
  const settings = { systemRoot: root, dataDir, resources: root, nodeMode: 'external', device: 'a',
    app: { getPath: () => process.execPath, getVersion: () => '1.0.4', quit: () => calls.push('quit') },
    log: () => {}, readConfig: () => config,
    execImpl: async () => { calls.push('plan'); return { stdout: Buffer.from(JSON.stringify(plan)) } },
    spawnImpl: () => { calls.push('switch'); return helper },
    read: async (route, _body, ownerRequired) => {
      assert.equal(ownerRequired, true)
      const step = route.split('/').at(-1)
      calls.push(step)
      return { state, sessions: { sessions: [] }, transfer_job_list: { jobs: [] }, transfer_status: { state: 'idle' } }[step]
    } }
  const signedOut = async () => { throw Object.assign(new Error('login required'), { status: 401, code: 'NODE_ADOPTION_LOGIN_REQUIRED' }) }
  return { receipt, receiptFile, pendingFile, journalFile, startedAt, plan, config, calls, helper, settings, signedOut }
}

test('a signed-out installation can resume once on a later idle startup', async (t) => {
  const fixture = deferredAdoptionFixture(t)
  const { receipt, receiptFile, pendingFile, startedAt, calls, helper, settings, signedOut } = fixture
  const completedInstall = completedStandaloneInstall(settings.dataDir, '1.0.4', startedAt)
  assert.equal(completedInstall, true)
  await finishStandaloneUpgrade({ ...settings, updated: true, completedInstall, read: signedOut })
  assert.equal(fs.existsSync(pendingFile), true)
  assert.deepEqual(calls, ['plan'])
  // A subsequent update check may overwrite the Windows receipt after this install.
  fs.writeFileSync(receiptFile, JSON.stringify({ ...receipt, status: 'failed' }))
  await finishStandaloneUpgrade({ ...settings, updated: false, resumeDeferred: false })
  await finishStandaloneUpgrade({ ...settings, updated: false, canSwitch: () => false })
  assert.deepEqual(calls, ['plan'])
  assert.equal(fs.existsSync(pendingFile), true)
  await finishStandaloneUpgrade({ ...settings, updated: false })
  assert.equal(fs.existsSync(pendingFile), false)
  helper.stdout.end('TETHER_MIGRATION_READY\n')
  helper.emit('exit', 0)
  await finishStandaloneUpgrade({ ...settings, updated: false })
  assert.deepEqual(calls, ['plan', 'plan', 'state', 'sessions', 'transfer_job_list', 'transfer_status', 'state', 'switch', 'quit'])
})

test('a stale or unrelated install does not qualify for deferred adoption', async (t) => {
  for (const cause of ['old_receipt', 'changed_plan', 'configured_external', 'rolled_back']) {
    const { pendingFile, journalFile, startedAt, plan, config, calls, settings, signedOut } = deferredAdoptionFixture(t)
    await finishStandaloneUpgrade({ ...settings, updated: true,
      completedInstall: completedStandaloneInstall(settings.dataDir, '1.0.4', startedAt + (cause === 'old_receipt' ? 1 : 0)),
      read: signedOut })
    if (cause === 'changed_plan') plan.console_port += 1
    if (cause === 'configured_external') config.externalNode = {}
    if (cause === 'rolled_back') fs.writeFileSync(journalFile, JSON.stringify({ phase: 'rolled_back' }))
    await finishStandaloneUpgrade({ ...settings, updated: false })
    assert.equal(fs.existsSync(pendingFile), false, cause)
    assert.deepEqual(calls, cause === 'changed_plan' ? ['plan', 'plan'] : ['plan'], cause)
  }
})

test('the packaged Node adopts the existing data and workspace under the App installer', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-adoption-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const database = path.join(dataDir, 'original.db')
  fs.writeFileSync(database, 'existing')
  const token = 'x'.repeat(40)
  let childArgs, childEnv
  const supervisor = new Supervisor({
    repoRoot: root, dataDir,
    env: { TETHER_CONTROLLER_URL: 'https://hub.example', TETHER_NODE_TOKEN: 'test',
      TETHER_PYTHON: process.execPath, TETHER_NODE_UPDATE_OWNER: 'app_installer' },
    managedNode: { workspace: dataDir, database, consolePort: 21234, localApiToken: token,
      environment: { DSH_HOME: dataDir, TETHER_NODE_UPDATE_OWNER: 'node_zip', PYTHONPATH: 'external' } },
    spawnChild: (program, args, options) => {
      assert.equal(program, process.execPath)
      childArgs = args
      childEnv = options.env
      fs.closeSync(options.stdio[1])
      return Object.assign(new EventEmitter(), { pid: 123 })
    }
  })
  supervisor.healthy = async () => ({ devices: [] })
  supervisor.startPolling = () => {}
  await supervisor.start()
  assert.equal(childArgs[childArgs.indexOf('--workspace') + 1], dataDir)
  assert.equal(childArgs[childArgs.indexOf('--db') + 1], database)
  assert.equal(childArgs[childArgs.indexOf('--console-port') + 1], '21234')
  assert.equal(childEnv.DSH_HOME, dataDir)
  assert.equal(childEnv.TETHER_LOCAL_API_TOKEN, token)
  assert.equal(childEnv.TETHER_NODE_UPDATE_OWNER, 'app_installer')
  assert.equal(childEnv.PYTHONPATH, root)
})

test('Hub APP status reports only its configured device as online', async (t) => {
  const supervisors = []
  t.after(() => supervisors.forEach((supervisor) => fs.rmSync(supervisor.dataDir, { recursive: true, force: true })))
  const startWith = async (devices) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-'))
    const supervisor = new Supervisor({
      repoRoot: root,
      dataDir,
      env: { TETHER_CONTROLLER_URL: 'https://hub.example', TETHER_DEVICE: 'node-a' }
    })
    supervisors.push(supervisor)
    supervisor.healthy = async () => ({ devices })
    supervisor.startPolling = () => {}
    return supervisor.start()
  }

  const otherNodeState = await startWith([
    { device_id: 'node-b', online: true },
    { device_id: 'node-c', online: false }
  ])
  assert.equal(otherNodeState.node.deviceOnline, false)
  assert.equal(otherNodeState.onlineDeviceCount, 1)

  const configuredNodeState = await startWith([
    { device_id: 'node-a', online: true },
    { device_id: 'node-b', online: false }
  ])
  assert.equal(configuredNodeState.node.deviceOnline, true)
  assert.equal(configuredNodeState.onlineDeviceCount, 1)
})

test('Hub APP external Node mode does not start or stop a second Node', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-external-node-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const spawned = []
  const supervisor = new Supervisor({
    repoRoot: root,
    dataDir,
    env: {
      TETHER_CONTROLLER_URL: 'https://hub.example',
      TETHER_DEVICE: 'node-a',
      TETHER_NODE_TOKEN: 'device-token',
      TETHER_NODE_MODE: 'external'
    },
    spawnChild: (...args) => { spawned.push(args); throw new Error('external Node mode must not spawn') }
  })
  supervisor.healthy = async () => ({ devices: [{ device_id: 'node-a', online: true }] })

  const started = await supervisor.start()
  assert.equal(started.mode, 'hub')
  assert.equal(started.node.state, 'external')
  assert.equal(started.node.deviceOnline, true)
  assert.equal(supervisor.procs.node, null)
  assert.equal(spawned.length, 0)

  const stopped = await supervisor.stop()
  assert.equal(stopped.node.state, 'stopped')
  assert.equal(supervisor.procs.node, null)
  assert.equal(spawned.length, 0)
})

test('external Node local API is opt-in and rejects malformed credentials or ports', (t) => {
  const dataDirs = []
  t.after(() => dataDirs.forEach((dataDir) => fs.rmSync(dataDir, { recursive: true, force: true })))
  const make = (extra = {}) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-external-api-'))
    dataDirs.push(dataDir)
    return new Supervisor({ repoRoot: root, dataDir, env: {
      TETHER_CONTROLLER_URL: 'https://hub.example', TETHER_DEVICE: 'node-a',
      TETHER_NODE_MODE: 'external', ...extra
    } })
  }
  const absent = make()
  assert.equal(absent.hasLocalNodeApi(), false)
  for (const config of [
    { TETHER_CONSOLE_PORT: '18894' },
    { TETHER_LOCAL_API_TOKEN: 'x'.repeat(40) },
    { TETHER_CONSOLE_PORT: '0', TETHER_LOCAL_API_TOKEN: 'x'.repeat(40) },
    { TETHER_CONSOLE_PORT: '65536', TETHER_LOCAL_API_TOKEN: 'x'.repeat(40) },
    { TETHER_CONSOLE_PORT: '18894x', TETHER_LOCAL_API_TOKEN: 'x'.repeat(40) },
    { TETHER_CONSOLE_PORT: '18894', TETHER_LOCAL_API_TOKEN: 'short' },
    { TETHER_CONSOLE_PORT: '18894', TETHER_LOCAL_API_TOKEN: 'x'.repeat(31) },
    { TETHER_CONSOLE_PORT: '18894', TETHER_LOCAL_API_TOKEN: 'x'.repeat(32) + ' ' }
  ]) assert.throws(() => make(config), /invalid external local Node API configuration/)

  const token = 'a'.repeat(40)
  const configured = make({ TETHER_CONSOLE_PORT: '43210', TETHER_LOCAL_API_TOKEN: token })
  assert.equal(configured.hasLocalNodeApi(), true)
  assert.equal(configured.consolePort, 43210)
  assert.equal(configured.localApiToken === token, true)
  assert.equal(JSON.stringify(configured.snapshot()).includes(token), false)
  assert.equal(fs.readdirSync(configured.logsDir).join('').includes(token), false)
})

test('attached managed Node remains eligible for the local API without a child handle', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-attached-node-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const supervisor = new Supervisor({ repoRoot: root, dataDir, env: { TETHER_NODE_MODE: 'managed' } })
  supervisor.node = { state: 'running', pid: 12345, deviceOnline: true }
  supervisor.procs.node = null

  assert.equal(supervisor.hasLocalNodeApi(), true)
  for (const state of ['stopped', 'error']) {
    supervisor.node.state = state
    assert.equal(supervisor.hasLocalNodeApi(), false)
  }
})

test('source recovery verifies local identity and never replaces an occupied port', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-source-recovery-'))
  const token = 'r'.repeat(40)
  let code = 401
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/api/devices/source-node/policy')
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    res.writeHead(code).end(JSON.stringify({ device_id: 'source-node' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const spawned = []
  const supervisor = new Supervisor({
    repoRoot: root, dataDir,
    env: { TETHER_DEVICE: 'source-node', TETHER_CONTROLLER_URL: 'http://unused.example',
      TETHER_NODE_MODE: 'external', TETHER_CONSOLE_PORT: String(port), TETHER_LOCAL_API_TOKEN: token,
      TETHER_NODE_UPDATE_OWNER: 'source', TETHER_DEV_NODE_PYTHON: process.execPath,
      TETHER_DEV_NODE_LAUNCHER: path.join(root, 'test-launcher.pyw') },
    spawnChild: (_executable, args) => {
      spawned.push(args)
      return new EventEmitter()
    }
  })
  t.after(async () => {
    await supervisor.stop()
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  let finishHub
  supervisor.healthy = () => new Promise((resolve) => { finishHub = resolve })
  const states = []
  const unsubscribe = supervisor.onLocalApiHealth((api) => states.push(api))
  const starting = supervisor.start()
  assert.equal(await supervisor.checkLocalNodeHealth(), null)
  assert.deepEqual(spawned, [])
  code = 200
  assert.deepEqual(await supervisor.checkLocalNodeHealth(), { port, device: 'source-node', token })
  assert.equal(states.length, 1)
  finishHub(null)
  await starting
  await new Promise((resolve) => server.close(resolve))
  await supervisor.checkLocalNodeHealth()
  await supervisor.checkLocalNodeHealth()
  assert.equal(supervisor.readyLocalApi, null)
  assert.deepEqual(states.map(Boolean), [true, false])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].slice(1), ['--ensure-node', String(port), 'source-node'])
  assert.equal(spawned[0].includes(token), false)
  unsubscribe()
  await supervisor.stop()
  await supervisor.checkLocalNodeHealth()
  assert.equal(spawned.length, 1)
})

test('managed recovery replaces an unexpectedly exited child and respects deliberate stop', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-managed-recovery-'))
  const placeholder = http.createServer()
  await new Promise((resolve) => placeholder.listen(0, '127.0.0.1', resolve))
  const port = placeholder.address().port
  await new Promise((resolve) => placeholder.close(resolve))
  const children = []
  const supervisor = new Supervisor({
    repoRoot: root, dataDir,
    env: { TETHER_DEVICE: 'managed-node', TETHER_CONTROLLER_URL: 'https://unused.example',
      TETHER_NODE_TOKEN: 'fixture', TETHER_CONSOLE_PORT: String(port) },
    spawnChild: (_executable, _args, options) => {
      fs.closeSync(options.stdio[1])
      const child = new EventEmitter()
      children.push(child)
      return child
    }
  })
  t.after(async () => {
    await supervisor.stop()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  supervisor.healthy = async () => null
  await supervisor.start()
  await supervisor.checkLocalNodeHealth()
  assert.equal(children.length, 1)
  children[0].emit('exit', 1)
  await supervisor.checkLocalNodeHealth()
  assert.equal(children.length, 2)
  await supervisor.stop()
  children[1].emit('exit', 1)
  await supervisor.checkLocalNodeHealth()
  assert.equal(children.length, 2)
})

for (const identityAvailable of [true, false]) test(identityAvailable
  ? 'managed Node persists the spawned process identity and stops its console child before an update'
  : 'managed Node starts and safely stops its own live child when OS identity lookup is unavailable', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-managed-identity-'))
  const childScript = path.join(dataDir, 'managed-tree.cjs')
  fs.writeFileSync(childScript, `
    if (process.argv[2] === 'console') {
      require('node:http').createServer((request, response) => {
        response.writeHead(request.headers.authorization === 'Bearer ' + process.env.TETHER_LOCAL_API_TOKEN ? 200 : 401)
        response.end()
      }).listen(Number(process.env.TETHER_CONSOLE_PORT), '127.0.0.1')
    } else {
      require('node:child_process').spawn(process.execPath, [__filename, 'console'], { stdio: 'inherit' })
    }
  `)
  const portProbe = http.createServer()
  await new Promise((resolve) => portProbe.listen(0, '127.0.0.1', resolve))
  const port = portProbe.address().port
  await new Promise((resolve) => portProbe.close(resolve))
  const options = { repoRoot: root, dataDir, preserveManagedNodeOnExit: true,
    env: { TETHER_CONTROLLER_URL: 'https://hub.example', TETHER_DEVICE: 'node-a', TETHER_NODE_TOKEN: 'fixture-device',
      TETHER_PYTHON: process.execPath, TETHER_CONSOLE_PORT: String(port) } }
  const { spawn } = await import('node:child_process')
  const first = new Supervisor({ ...options,
    spawnChild: (executable, _args, options) => spawn(executable, [childScript], options) })
  first.healthy = async () => ({ devices: [] })
  if (!identityAvailable) first.processIdentity = () => null
  t.after(async () => {
    await first.stop()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  assert.equal((await first.start()).node.state, 'running')
  const child = first.procs.node
  const state = first.readManagedNodeState()
  assert.equal(state.pid, child.pid)
  const reopened = new Supervisor(options)
  if (!identityAvailable) {
    reopened.processIdentity = () => null
    assert.equal(state.processCreatedAt, undefined)
    await assert.rejects(reopened.attachManagedNode(), { code: 'managed_node_process_mismatch' })
    assert.deepEqual(await first.stopManagedNode(), { stopped: true })
    assert.equal(first.processAlive(child.pid), false)
    assert.equal(first.readManagedNodeState(), null)
    return
  }
  assert.equal(state.processCreatedAt, first.processIdentity(child.pid).created)
  assert.ok(state.processPath)
  if (process.platform === 'win32') {
    const { processCreatedAt, processPath, ...legacyState } = state
    first.writeManagedNodeState(legacyState)
    reopened.managedNodeState = reopened.readManagedNodeState()
  }

  assert.equal(await reopened.attachManagedNode(), true)
  assert.equal(reopened.node.pid, child.pid)
  assert.equal(reopened.readManagedNodeState().processCreatedAt, state.processCreatedAt)
  assert.deepEqual(await reopened.stopManagedNode(), { stopped: true })
  assert.equal(reopened.processAlive(child.pid), false)
  assert.equal(reopened.readManagedNodeState(), null)
})

test('missing controller device data remains unknown while an explicit empty list means zero', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-state-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const supervisor = new Supervisor({ repoRoot: root, dataDir, env: { TETHER_DEVICE: 'node-a' } })
  assert.equal(supervisor.deviceOnline(null), null)
  assert.equal(supervisor.deviceOnline({}), null)
  assert.equal(supervisor.onlineDevices({}), null)
  assert.equal(supervisor.deviceOnline({ devices: [] }), false)
  assert.equal(supervisor.onlineDevices({ devices: [] }), 0)
})

test('local APP explains that a Hub or private server package is required', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-no-server-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const supervisor = new Supervisor({
    repoRoot: root,
    dataDir,
    env: { TETHER_PYTHON: 'missing-private-server-python' }
  })
  supervisor.healthy = async () => null

  const state = await supervisor.start()
  assert.equal(state.mode, 'missing-server')
  assert.equal(state.controller.state, 'error')
  assert.match(state.error, /配置 Hub/)
  assert.match(state.error, /tether-harness-server/)
  assert.equal(supervisor.procs.controller, null)
  assert.equal(supervisor.procs.node, null)
})

test('manual probe performs a status request without restarting managed services and records safe timing', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-probe-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const supervisor = new Supervisor({ repoRoot: root, dataDir, env: { TETHER_CONTROLLER_URL: 'https://user:secret@hub.example/path?token=hidden' } })
  supervisor.mode = 'hub'
  supervisor.controller.state = 'online'
  let requests = 0
  supervisor.requestState = async () => { requests += 1; return { devices: [] } }
  const result = await supervisor.probe()
  assert.equal(requests, 1)
  assert.equal(result.controller.state, 'online')
  assert.equal(result.lastProbe.status, 'online')
  assert.equal(Number.isFinite(result.lastProbe.durationMs), true)
  assert.equal(result.error, '')
  assert.equal(supervisor.procs.controller, null)
  assert.equal(supervisor.procs.node, null)
  supervisor.requestState = async (_timeout, onFailure) => { onFailure('unreachable'); return null }
  const failed = await supervisor.probe()
  assert.equal(failed.controller.state, 'offline')
  assert.equal(failed.lastProbe.status, 'offline')
  assert.equal(failed.error, '服务不可达或响应超时')
  assert.equal(failed.remoteUrl, 'https://hub.example/path')
  assert.equal(JSON.stringify(failed).includes('secret'), false)
})

test('manual probe classifies authentication rejection without exposing the response body', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-auth-probe-'))
  const server = http.createServer((_request, response) => {
    response.writeHead(401, { 'Content-Type': 'text/plain' })
    response.end('secret-token-invalid-detail')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }) })
  const supervisor = new Supervisor({ repoRoot: root, dataDir, env: { TETHER_CONTROLLER_URL: 'http://127.0.0.1:' + server.address().port } })
  supervisor.mode = 'hub'
  supervisor.controller.state = 'online'
  const result = await supervisor.probe()
  assert.equal(result.lastProbe.status, 'offline')
  assert.equal(result.lastProbe.errorKind, 'auth')
  assert.equal(result.error, '认证失败')
  assert.equal(JSON.stringify(result).includes('secret-token-invalid-detail'), false)
})

test('managed Node exit 75 starts exactly one replacement with the same command', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-restart-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const spawned = []
  const supervisor = new Supervisor({
    repoRoot: root,
    dataDir,
    env: { TETHER_PYTHON: 'python-fixture' },
    spawnChild: (_python, args, options) => {
      const child = new EventEmitter()
      child.pid = 500 + spawned.length
      spawned.push({ child, args, options })
      return child
    }
  })
  supervisor.mode = 'standalone'
  const command = ['-m', 'tether.node.agent', '--device', 'device-a']
  const original = supervisor.spawnProcess('node', command)
  supervisor.procs.node = original
  supervisor.node = { state: 'running', pid: original.pid, deviceOnline: true }
  original.emit('exit', 75)

  await new Promise((resolve) => setTimeout(resolve, 350))
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[1].args, command)
  assert.equal(spawned[1].options.env.TETHER_NODE_MANAGED, '1')
  assert.equal(supervisor.node.state, 'running')
  assert.equal(supervisor.node.deviceOnline, true)
  assert.equal(supervisor.node.pid, spawned[1].child.pid)
})

test('real managed child exit 75 is restarted once and then stops cleanly', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-supervisor-real-restart-'))
  const statePath = path.join(dataDir, 'starts.json')
  const childScript = path.join(dataDir, 'managed-node-fixture.cjs')
  fs.writeFileSync(childScript, [
    "const fs = require('node:fs')",
    "const statePath = process.env.TETHER_FIXTURE_STATE",
    "if (process.env.TETHER_NODE_MANAGED !== '1') process.exit(92)",
    "const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { starts: 0 }",
    'state.starts += 1',
    "fs.writeFileSync(statePath, JSON.stringify(state))",
    'process.exit(state.starts === 1 ? 75 : 0)'
  ].join('\n'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const supervisor = new Supervisor({
    repoRoot: root,
    dataDir: path.join(dataDir, 'logs-home'),
    env: { TETHER_PYTHON: process.execPath, TETHER_FIXTURE_STATE: statePath }
  })
  supervisor.mode = 'standalone'
  const child = supervisor.spawnProcess('node', [childScript])
  supervisor.procs.node = child
  supervisor.node = { state: 'running', pid: child.pid, deviceOnline: true }
  let spawnError = null
  child.once('error', (error) => { spawnError = error })
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    if (fs.existsSync(statePath)) {
      try {
        if (JSON.parse(fs.readFileSync(statePath, 'utf8')).starts >= 2 && supervisor.node.state === 'stopped') break
      } catch (_) { /* wait for the fixture write */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (spawnError && spawnError.code === 'EPERM') { t.skip('sandbox denied process creation with EPERM'); return }
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  assert.equal(state.starts, 2)
  assert.equal(supervisor.node.state, 'stopped')
})
