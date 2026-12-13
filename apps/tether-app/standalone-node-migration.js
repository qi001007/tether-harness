const { execFile, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const { createInterface } = require('node:readline')

const exec = promisify(execFile)
const adoptionInProgress = new Set()
const retryDelays = [0, 2000, 5000]
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function ownerDevice(state, id) {
  const device = state.devices?.find((entry) => entry.device_id === id)
  return device?.online && state.user?.user_id && device.owner_id === state.user.user_id ? device : null
}

// A previous rollback can leave a saved managed workspace but no standalone process.
// Never take over a separately configured external service or create a new database.
function canResumeManagedNode(config, device, port) {
  const saved = config.managedNode
  if (config.nodeMode !== 'external' || config.externalNode || config.device !== device
      || !saved || saved.consolePort !== port || !(config.nodeToken || config.userToken)
      || !path.isAbsolute(saved.workspace || '') || !path.isAbsolute(saved.database || '')
      || !/^[^\s]{32,}$/.test(saved.localApiToken || '')) return false
  return fs.statSync(saved.workspace, { throwIfNoEntry: false })?.isDirectory() === true
    && fs.statSync(saved.database, { throwIfNoEntry: false })?.isFile() === true
}

function idleForMigration(state, sessions, transfers, copy, device) {
  const jobs = Array.isArray(transfers) ? transfers : transfers?.jobs ?? transfers?.items
  return idleRuns(state, device) && Array.isArray(sessions?.sessions) && Array.isArray(jobs)
    && sessions.sessions.every((item) => ['idle', 'completed'].includes(item?.status))
    && jobs.every((item) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(item?.state))
    && ['idle', 'completed', 'failed', 'cancelled'].includes(copy?.state)
}

function idleRuns(state, device) {
  return Array.isArray(state?.runs) && !state.runs.some((item) =>
    item?.device_id === device && ['queued', 'dispatching', 'running', 'cancelling'].includes(item.state))
}

function decodePlan(stdout) {
  const encoding = stdout[1] === 0 || (stdout[0] === 0xff && stdout[1] === 0xfe) ? 'utf-16le' : 'utf-8'
  return JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(stdout).trim())
}

async function retryPreflight(run, onUnavailable, wait, canSwitch) {
  for (const waitMs of retryDelays) {
    if (!canSwitch()) return false
    if (waitMs) await wait(waitMs)
    if (!canSwitch()) return false
    try {
      return await run()
    } catch (error) {
      if (onUnavailable(error) === false) return false
    }
  }
  return false
}

function probeFailure(error) {
  if (error?.code === 'NODE_ADOPTION_LOGIN_REQUIRED') return 'login required'
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) return 'HTTP ' + error.status
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'request timed out'
  if (error?.code === 'OIDC_REFRESH_UNAVAILABLE') return 'login refresh unavailable'
  return 'request failed'
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (_) { return null }
}

function deferredIdentity(app, config, device) {
  if (!device || config?.device !== device || config.nodeMode !== 'external' || config.externalNode || config.managedNode) return null
  try {
    return { device, controller: new URL(config.url).origin, version: app.getVersion(),
      appExe: fs.realpathSync.native(app.getPath('exe')).toLowerCase() }
  } catch (_) { return null }
}

function sameDeferredIdentity(saved, identity) {
  return !!identity && Object.keys(identity).every((key) => saved?.[key] === identity[key])
}

function fingerprintPlan(plan) {
  const paths = [plan.legacy_executable, plan.listener_executable, plan.workspace, plan.database]
  if (!paths.every((value) => typeof value === 'string' && path.isAbsolute(value))
      || !Number.isInteger(plan.console_port) || plan.console_port < 1 || plan.console_port > 65535) return ''
  return createHash('sha256').update(JSON.stringify([...paths.map((value) => value.toLowerCase()), plan.console_port])).digest('hex')
}

function completedStandaloneInstall(dataDir, version, startedAt) {
  const receipt = readJson(path.join(dataDir, 'updates', 'windows-app-receipt.json'))
  const completedAt = Date.parse(receipt?.updated_at)
  return receipt?.status === 'completed' && receipt.target_version === version && !!receipt.from_version
    && receipt.from_version !== version && Number.isFinite(startedAt) && completedAt >= startedAt
}

function saveDeferredAdoption(file, identity, fingerprint) {
  const temporary = file + '.tmp'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(temporary, JSON.stringify({ ...identity, fingerprint }), { mode: 0o600 })
  fs.renameSync(temporary, file)
}

async function finishStandaloneUpgrade({
  app, dataDir, resources, device, nodeMode, updated, read, restoreLoginStart, log,
  resumeDeferred = true, completedInstall = false, readConfig = () => null, canSwitch = () => true,
  execImpl = exec, spawnImpl = spawn, wait = delay, systemRoot = process.env.SystemRoot
}) {
  const stateFile = path.join(dataDir, 'private', 'standalone-node-migration.json')
  const deferredFile = path.join(dataDir, 'private', 'standalone-node-adoption-pending.json')
  const config = nodeMode === 'external' ? readConfig() : null
  const identity = deferredIdentity(app, config, device)
  const deferred = !updated && resumeDeferred ? readJson(deferredFile) : null
  const resuming = sameDeferredIdentity(deferred, identity) && !fs.existsSync(stateFile)
  if (!updated && resumeDeferred && !resuming && fs.existsSync(deferredFile)) fs.unlinkSync(deferredFile)
  if (config?.externalNode) return
  const adopting = nodeMode === 'external' && (updated || resuming)
  if (!adopting && (nodeMode !== 'managed' || !fs.existsSync(stateFile))) return
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = path.join(resources, 'tools', 'migrate-standalone-node.ps1')
  const args = (action) => ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Action', action, '-AppExe', app.getPath('exe'), '-AppDataDir', dataDir]
  const options = { windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024 }
  if (!adopting) {
    // The detached helper starts this instance before it can record the health result.
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
      const journal = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''))
      if (journal.device !== device || !['switching', 'awaiting_online', 'rollback_requested'].includes(journal.phase)) return
      if (fs.realpathSync.native(journal.appExe).toLowerCase() !== fs.realpathSync.native(app.getPath('exe')).toLowerCase()) return
      if (journal.phase === 'rollback_requested') { app.quit(); return }
      if (journal.phase === 'awaiting_online') {
        const installed = ownerDevice(await read('/api/state').catch(() => ({})), device)
        const caps = installed?.capabilities
        if (caps?.node_update_owner === 'app_installer' && caps.node_version === app.getVersion()
            && caps.app_version === app.getVersion()) {
          if (journal.hadLogonTask) restoreLoginStart()
          await execImpl(powershell, [...args('Confirm'), '-HubOnlineVerified'], options)
          return
        }
      }
      await wait(2000)
    }
    return
  }
  const adoptionKey = path.resolve(dataDir).toLowerCase()
  if (adoptionInProgress.has(adoptionKey)) return
  adoptionInProgress.add(adoptionKey)
  let helperStarted = false
  try {
    const planned = await retryPreflight(async () => {
      let stdout
      try {
        ({ stdout } = await execImpl(powershell, args('Plan'), { ...options, timeout: 25000, encoding: 'buffer' }))
      } catch (error) {
        if (!/TETHER_MIGRATION_(?:LEGACY_(?:PAIRING_MISMATCH|TASK_WRONG_OWNER)|APP_CONFIG_WRONG_OWNER|JOURNAL_WRONG_OWNER|MIGRATION_ALREADY_RUNNING)\b/.test(String(error?.stderr || ''))) throw error
        log('Standalone Node migration plan refused')
        return false
      }
      const plan = decodePlan(stdout)
      if (plan?.status !== 'plan') throw new Error('invalid plan')
      if (plan.device !== device || plan.switch_ready !== true) {
        log('Standalone Node migration plan refused')
        return false
      }
      return plan
    }, () => log('Standalone Node migration plan unavailable'), wait, canSwitch)
    if (!planned) return
    const fingerprint = fingerprintPlan(planned)
    if (resuming && (!fingerprint || deferred.fingerprint !== fingerprint)) {
      fs.unlinkSync(deferredFile)
      return
    }

    const prefix = '/api/devices/' + encodeURIComponent(device)
    let readStep
    const readForPreflight = (step, route, body) => {
      readStep = step
      return read(route, body, true)
    }
    const verified = await retryPreflight(async () => {
      const checkOwner = (state, userId = state?.user?.user_id) => {
        const found = state?.devices?.find((item) => item?.device_id === device)
        if (!found || !userId) throw new Error('missing owner status')
        if (state.user?.user_id !== userId || found.owner_id !== userId) return false
        if (!ownerDevice(state, device)) throw new Error('node offline')
        return idleRuns(state, device)
      }
      const state = await readForPreflight('owner state', '/api/state')
      if (checkOwner(state)) {
        const sessions = await readForPreflight('DSH sessions', prefix + '/dsh/sessions')
        if (!Array.isArray(sessions?.sessions) || sessions.sessions.some((item) => !['idle', 'completed'].includes(item?.status))) {
          log('Standalone Node migration owner checks refused')
          return false
        }
        const transfers = await readForPreflight('transfer jobs', prefix + '/fs/transfer_job_list', {})
        const copy = await readForPreflight('copy status', prefix + '/fs/transfer_status', {})
        const matching = [sessions, transfers, copy].every((result) =>
          (result?.device_id == null || result.device_id === device) && (result?.target_id == null || result.target_id === device))
        if (matching && idleForMigration(state, sessions, transfers, copy, device)
            && checkOwner(await readForPreflight('owner recheck', '/api/state'), state.user.user_id)) return true
      }
      log('Standalone Node migration owner checks refused')
      return false
    }, (error) => {
      log('Standalone Node migration ' + readStep + ' unavailable (' + probeFailure(error) + ')')
      if (updated && completedInstall && fingerprint && readStep === 'owner state' && error?.code === 'NODE_ADOPTION_LOGIN_REQUIRED'
          && !fs.existsSync(stateFile) && sameDeferredIdentity(identity, deferredIdentity(app, readConfig(), device))) {
        saveDeferredAdoption(deferredFile, identity, fingerprint)
        log('Standalone Node migration deferred until a later startup')
      }
      return ![401, 403, 404, 405, 501].includes(error?.status)
    }, wait, canSwitch)
    if (!verified || !canSwitch()) return
    if (resuming) {
      if (fs.existsSync(stateFile) || !sameDeferredIdentity(deferred, deferredIdentity(app, readConfig(), device))) return
      // Consume before starting the helper: a failed switch or rollback may not trigger a second handoff.
      fs.unlinkSync(deferredFile)
    }

    const node = path.join(resources, 'tether-runtime', 'components', 'nodejs', 'node.exe')
    const helper = spawnImpl(node, [path.join(resources, 'tools', 'standalone-node-helper.cjs'), dataDir, String(process.pid)],
      { windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    helperStarted = true
    let ready = false
    helper.once('error', () => {
      adoptionInProgress.delete(adoptionKey)
      log('Standalone Node migration switch could not start')
    })
    helper.once('exit', (code) => {
      adoptionInProgress.delete(adoptionKey)
      if (!ready) log('Standalone Node migration switch did not request handoff')
      else if (Number.isInteger(code) && code !== 0) log('Standalone Node migration switch failed (exit ' + code + ')')
    })
    const output = createInterface({ input: helper.stdout })
    output.on('line', (line) => {
      if (!ready && line === 'TETHER_MIGRATION_READY') {
        ready = true
        output.close()
        if (!canSwitch()) {
          // The helper has announced readiness but is still waiting for this APP to exit.
          helper.kill()
          log('Standalone Node migration deferred before handoff')
          return
        }
        helper.unref()
        app.quit()
      }
    })
  } finally {
    if (!helperStarted) adoptionInProgress.delete(adoptionKey)
  }
}

module.exports = { finishStandaloneUpgrade, idleForMigration, ownerDevice, canResumeManagedNode, completedStandaloneInstall }
