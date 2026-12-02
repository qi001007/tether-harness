const { spawn, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { probeLocalNodeApiStatus, waitForLocalNodeApi } = require('./startup-readiness.js')

function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  else {
    try { process.kill(-pid, 'SIGTERM') } catch (_) { try { process.kill(pid, 'SIGTERM') } catch (_) { /* gone */ } }
  }
}

class Supervisor {
  constructor({ repoRoot, dataDir, env, managedNode, fetchImpl, spawnChild = spawn, preserveManagedNodeOnExit = false }) {
    this.repoRoot = repoRoot
    this.dataDir = dataDir
    this.logsDir = path.join(dataDir, 'logs')
    this.baseEnv = env
    this.spawnChild = spawnChild
    this.fetchImpl = fetchImpl
    this.preserveManagedNodeOnExit = preserveManagedNodeOnExit
    this.port = Number(env.TETHER_PORT || 18890)
    this.remoteUrl = (env.TETHER_CONTROLLER_URL || '').replace(/\/+$/, '')
    this.accessToken = env.TETHER_ACCESS_TOKEN || ''
    this.insecureTls = ['1', 'true', 'yes'].includes(String(env.TETHER_INSECURE_TLS || '').toLowerCase())
    this.device = env.TETHER_DEVICE || os.hostname()
    this.nodeToken = env.TETHER_NODE_TOKEN || ''
    this.userToken = env.TETHER_USER_TOKEN || ''
    this.nodeMode = env.TETHER_NODE_MODE === 'external' ? 'external' : 'managed'
    this.nodeWorkspace = path.join(preserveManagedNodeOnExit ? dataDir : repoRoot, 'work-local')
    this.nodeDatabase = path.join(dataDir, 'node-hub.db')
    this.nodeSettings = {}
    if (managedNode) {
      if (this.nodeMode !== 'managed' || !path.isAbsolute(managedNode.workspace || '')
          || !path.isAbsolute(managedNode.database || '') || !fs.statSync(managedNode.workspace).isDirectory()
          || !fs.statSync(managedNode.database).isFile()) {
        throw new Error('无法打开原节点工作区或数据库')
      }
      if (!Number.isInteger(managedNode.consolePort) || managedNode.consolePort < 1 || managedNode.consolePort > 65535
          || (managedNode.localApiToken != null && !/^[^\s]{32,}$/.test(managedNode.localApiToken))) {
        throw new Error('原节点本机服务配置无效')
      }
      this.nodeWorkspace = managedNode.workspace
      this.nodeDatabase = managedNode.database
      // Executables and update ownership always come from the installed App.
      for (const key of ['DSH_HOME', 'DSH_PROVIDER', 'DSH_MODEL', 'TETHER_WORKSPACES_ROOT',
        'TETHER_CROC_RELAY', 'TETHER_MESH_QUIC_NETWORK', 'TETHER_MESH_MEMBER_WSS',
        'TETHER_UPDATE_CHANNEL', 'TETHER_UPDATE_MANIFEST_URL', 'RCLONE_MULTI_THREAD_CUTOFF',
        'RCLONE_MULTI_THREAD_CHUNK_SIZE', 'RCLONE_MULTI_THREAD_STREAMS']) {
        if (typeof managedNode.environment?.[key] === 'string') this.nodeSettings[key] = managedNode.environment[key]
      }
    }
    this.hubWss = env.TETHER_HUB_WSS || (this.remoteUrl ? this.remoteUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws/node' : '')
    const externalPort = env.TETHER_CONSOLE_PORT
    const externalToken = env.TETHER_LOCAL_API_TOKEN
    this.externalLocalApiConfigured = false
    if (this.nodeMode === 'external' && (externalPort !== undefined || externalToken !== undefined)) {
      if (!/^[0-9]{1,5}$/.test(String(externalPort || '')) || Number(externalPort) < 1 || Number(externalPort) > 65535
          || typeof externalToken !== 'string' || !/^[A-Za-z0-9._~-]{32,}$/.test(externalToken)) {
        throw new Error('invalid external local Node API configuration')
      }
      this.externalLocalApiConfigured = true
    }
    this.consolePort = managedNode?.consolePort || Number(externalPort || 18894)
    this.managedNodeStateDir = path.join(dataDir, 'private')
    this.managedNodeStatePath = path.join(this.managedNodeStateDir, 'managed-node-process.json')
    this.managedNodeStopPath = path.join(this.managedNodeStateDir, 'managed-node-stop')
    this.managedNodeState = this.readManagedNodeState()
    this.localApiToken = this.externalLocalApiConfigured ? externalToken
      : this.managedNodeState && this.managedNodeState.token || managedNode?.localApiToken || crypto.randomBytes(24).toString('hex')
    this.python = env.TETHER_PYTHON || path.join(repoRoot, '.venv', 'Scripts', 'python.exe')
    this.appUpdateBridge = null
    if (!fs.existsSync(this.python)) this.python = process.platform === 'win32' ? 'python' : 'python3'
    this.childPython = this.python
    if (process.platform === 'win32') {
      const windowless = String(this.python).replace(/python\.exe$/i, 'pythonw.exe')
      if (windowless !== this.python && fs.existsSync(windowless)) this.childPython = windowless
    }
    this.mode = null
    this.controller = { state: 'stopped', pid: 0, port: this.port, managed: false }
    this.node = { state: 'stopped', pid: 0, deviceOnline: false }
    this.onlineDeviceCount = null
    this.lastError = ''
    this.lastProbe = { status: 'unknown', durationMs: null, checkedAt: null }
    this.procs = { controller: null, node: null }
    this.procArgs = { controller: null, node: null }
    this.timer = null
    this.localHealthTimer = null
    this.localHealthGeneration = 0
    this.localHealthTask = null
    this.localHealthListeners = new Set()
    this.readyLocalApi = null
    this.nextLocalRecovery = 0
    this.localRecoveryDelay = 1000
    this.localRecoveryChild = null
    this.managedRecoverySuspended = false
    this.devNodeLauncher = this.nodeMode === 'external' && this.externalLocalApiConfigured
      && env.TETHER_NODE_UPDATE_OWNER === 'source'
      && path.isAbsolute(env.TETHER_DEV_NODE_LAUNCHER || '')
      && path.isAbsolute(env.TETHER_DEV_NODE_PYTHON || '')
      ? [env.TETHER_DEV_NODE_PYTHON, env.TETHER_DEV_NODE_LAUNCHER] : null
    fs.mkdirSync(this.logsDir, { recursive: true })
  }

  baseUrl() {
    return this.remoteUrl || 'http://127.0.0.1:' + this.port
  }

  hasLocalNodeApi() {
    return this.nodeMode === 'external'
      ? this.externalLocalApiConfigured
      : this.node.state === 'running'
  }

  onLocalApiHealth(listener) {
    this.localHealthListeners.add(listener)
    return () => this.localHealthListeners.delete(listener)
  }

  setLocalApiHealth(api) {
    const previous = this.readyLocalApi
    if (previous?.port === api?.port && previous?.device === api?.device && previous?.token === api?.token) return
    this.readyLocalApi = api
    for (const listener of this.localHealthListeners) listener(api)
  }

  startLocalNodeMonitoring() {
    if (this.localHealthTimer || !this.remoteUrl || (this.nodeMode === 'external' && !this.externalLocalApiConfigured)) return
    this.localHealthTimer = setInterval(() => void this.checkLocalNodeHealth(), 4000)
    this.localHealthTimer.unref?.()
    void this.checkLocalNodeHealth()
  }

  stopLocalNodeMonitoring() {
    this.localHealthGeneration += 1
    clearInterval(this.localHealthTimer)
    this.localHealthTimer = null
    this.localHealthTask = null
    this.setLocalApiHealth(null)
  }

  checkLocalNodeHealth() {
    if (!this.localHealthTimer || this.shuttingDown) return Promise.resolve(this.readyLocalApi)
    if (this.localHealthTask) return this.localHealthTask
    const generation = this.localHealthGeneration
    const api = { port: this.consolePort, device: this.device, token: this.localApiToken }
    const isCurrent = () => this.localHealthTimer && this.localHealthGeneration === generation
      && api.port === this.consolePort && api.device === this.device && api.token === this.localApiToken
    const task = (async () => {
      const status = await probeLocalNodeApiStatus({ ...api, verifyDevice: true })
      if (!isCurrent()) return this.readyLocalApi
      this.setLocalApiHealth(status === 'ready' ? api : null)
      if (status === 'ready') {
        this.nextLocalRecovery = 0
        this.localRecoveryDelay = 1000
      } else if (status === 'absent' && Date.now() >= this.nextLocalRecovery) {
        if (this.tryLocalNodeRecovery()) {
          this.nextLocalRecovery = Date.now() + this.localRecoveryDelay
          this.localRecoveryDelay = Math.min(this.localRecoveryDelay * 2, 30000)
        }
      }
      return this.readyLocalApi
    })().catch(() => this.readyLocalApi).finally(() => {
      if (this.localHealthTask === task) this.localHealthTask = null
    })
    this.localHealthTask = task
    return task
  }

  tryLocalNodeRecovery() {
    if (this.mode !== 'hub') return false
    if (this.nodeMode === 'external') {
      if (!this.devNodeLauncher || this.localRecoveryChild) return false
      const [python, launcher] = this.devNodeLauncher
      const child = this.spawnChild(python, [launcher, '--ensure-node', String(this.consolePort), this.device], {
        cwd: this.repoRoot, env: this.baseEnv, windowsHide: true, stdio: 'ignore'
      })
      this.localRecoveryChild = child
      const done = () => {
        if (this.localRecoveryChild === child) this.localRecoveryChild = null
      }
      child.once('exit', done)
      child.once('error', done)
      return true
    }
    if (this.managedRecoverySuspended || this.wasManagedStopRequested(this.node.pid)
        || !this.procArgs.node || this.procs.node
        || (this.node.pid && this.processAlive(this.node.pid))) return false
    if (this.managedNodeState?.invalid || (this.managedNodeState?.pid && this.processAlive(this.managedNodeState.pid))) return false
    try {
      this.startHubNode()
    } catch (_) {
      this.node = { state: 'error', pid: 0, deviceOnline: false }
      this.lastError = '无法恢复受管 Node；请检查本机 Node 日志。'
    }
    return true
  }

  safeServiceUrl(value) {
    try { const url = new URL(value); return url.origin + url.pathname.replace(/\/$/, '') } catch (_) { return '本机 Controller' }
  }

  async requestState(timeout = 2500, onFailure) {
    const url = new URL(this.baseUrl() + '/api/state')
    const client = url.protocol === 'https:' ? https : http
    const headers = {}
    if (this.accessToken) headers.authorization = 'Bearer ' + this.accessToken
    // Keep the standalone controller and explicit insecure-TLS configurations
    // on the existing transport with its per-request certificate setting.
    if (this.remoteUrl && this.fetchImpl && !this.insecureTls) {
      try {
        const response = await this.fetchImpl(url, {
          headers, redirect: 'error', signal: AbortSignal.timeout(timeout * 2)
        })
        if (response.status === 200) return await response.json()
        await response.body?.cancel()
        onFailure?.(response.status === 401 || response.status === 403 ? 'auth' : 'unreachable')
      } catch (_) {
        onFailure?.('unreachable')
      }
      return null
    }
    return new Promise((resolve) => {
      const req = client.get({
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        headers,
        rejectUnauthorized: url.protocol === 'https:' ? !this.insecureTls : undefined
      }, (res) => {
        if (res.statusCode !== 200) { if (onFailure) onFailure(res.statusCode === 401 || res.statusCode === 403 ? 'auth' : 'unreachable'); res.resume(); resolve(null); return }
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => { body += chunk })
        res.on('end', () => { try { resolve(JSON.parse(body)) } catch (_) { if (onFailure) onFailure('unreachable'); resolve(null) } })
      })
      req.setTimeout(timeout, () => { if (onFailure) onFailure('unreachable'); req.destroy(); resolve(null) })
      req.on('error', () => { if (onFailure) onFailure('unreachable'); resolve(null) })
    })
  }

  async healthy() {
    return await this.requestState()
  }

  async probe() {
    const started = Date.now()
    let errorKind = 'unreachable'
    const state = await this.requestState(2500, (kind) => { errorKind = kind })
    const durationMs = Date.now() - started
    this.lastProbe = { status: state ? 'online' : 'offline', errorKind: state ? null : errorKind, durationMs, checkedAt: new Date().toISOString() }
    this.controller.state = state ? 'online' : 'offline'
    if (this.mode === 'hub' || this.mode === 'external') this.node.deviceOnline = state ? this.deviceOnline(state) : null
    if (!state) this.lastError = errorKind === 'auth' ? '认证失败' : '服务不可达或响应超时'
    else this.lastError = ''
    return { ...this.snapshot(), lastProbe: { ...this.lastProbe } }
  }

  spawnProcess(name, args) {
    const log = fs.openSync(path.join(this.logsDir, name + '.log'), 'a')
    const env = {
      ...this.baseEnv,
      PYTHONPATH: this.repoRoot,
      PYTHONIOENCODING: 'utf-8',
      TETHER_PORT: String(this.port),
      TETHER_HOST: this.baseEnv.TETHER_HOST || '0.0.0.0',
      TETHER_NODE_TOKEN: this.baseEnv.TETHER_NODE_TOKEN || ''
    }
    if (name === 'node') {
      Object.assign(env, this.nodeSettings)
      env.TETHER_NODE_MANAGED = '1'
      env.TETHER_LOCAL_API_TOKEN = this.localApiToken
      if (this.appUpdateBridge) {
        env.TETHER_APP_UPDATE_BRIDGE_URL = this.appUpdateBridge.url
        env.TETHER_APP_UPDATE_BRIDGE_TOKEN = this.appUpdateBridge.token
      }
    }
    this.procArgs[name] = args.slice()
    const child = this.spawnChild(this.childPython, args, {
      cwd: this.repoRoot,
      env,
      windowsHide: true,
      detached: (process.platform !== 'win32') || (name === 'node' && this.preserveManagedNodeOnExit && this.mode === 'hub'),
      stdio: ['ignore', log, log]
    })
    const exited = (code) => {
      if (this.procs[name] !== child) return
      this.procs[name] = null
      if (name === 'node' && this.wasManagedStopRequested(child.pid)) this.managedRecoverySuspended = true
      if (name === 'node') this.clearManagedNodeState(child.pid)
      const target = name === 'controller' ? this.controller : this.node
      target.state = code === 0 ? 'stopped' : 'error'
      target.pid = 0
      if (name === 'node' && this.mode === 'hub') {
        this.setLocalApiHealth(null)
        if (code !== 0) this.lastError = '受管 Node 已退出；请检查本机 Node 日志。'
        void this.checkLocalNodeHealth()
        return
      }
      if (name === 'node' && code === 75 && this.mode && this.procArgs.node) {
        const online = this.node.deviceOnline
        target.state = 'restarting'
        setTimeout(() => {
          if (this.mode === null || this.procs.node) return
          const replacement = this.spawnProcess('node', this.procArgs.node || [])
          this.procs.node = replacement
          if (this.preserveManagedNodeOnExit && this.mode === 'hub') {
            try { this.saveManagedNodeState(replacement.pid) }
            catch (error) {
              this.procs.node = null
              killTree(replacement.pid)
              this.node = { state: 'error', pid: 0, deviceOnline: false }
              this.lastError = error.message
              return
            }
            replacement.unref()
          }
          this.node = { state: 'running', pid: replacement.pid, deviceOnline: online }
        }, 250)
        return
      }
      if (code !== 0) this.lastError = name + ' exited with code ' + code + '; see ' + path.join(this.logsDir, name + '.log')
    }
    child.on('exit', exited)
    child.on('error', () => exited(-1))
    return child
  }

  setAppUpdateBridge(bridge) {
    const url = String(bridge && bridge.url || '')
    const token = String(bridge && bridge.token || '')
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/update$/.test(url)
        || !/^[a-f0-9]{64}$/.test(token)) {
      throw Object.assign(new Error('Invalid APP update bridge'), { code: 'app_update_bridge_invalid' })
    }
    this.appUpdateBridge = { url, token }
  }

  readManagedNodeState() {
    if (!fs.existsSync(this.managedNodeStatePath)) return null
    try {
      const state = JSON.parse(fs.readFileSync(this.managedNodeStatePath, 'utf8'))
      if (!Number.isSafeInteger(state.pid) || state.pid <= 0 || typeof state.token !== 'string'
          || state.token.length < 32 || typeof state.device !== 'string' || typeof state.dataDir !== 'string') return { invalid: true }
      return state
    } catch (_) { return { invalid: true } }
  }

  secureManagedNodeStatePath(target, directory = false) {
    if (process.platform !== 'win32') {
      try { fs.chmodSync(target, directory ? 0o700 : 0o600) } catch (error) { throw new Error('Cannot protect the managed Node identity file: ' + error.message) }
      return
    }
    const user = process.env.USERNAME
    if (!user) throw new Error('Cannot determine the Windows account for managed Node file permissions')
    const account = (process.env.USERDOMAIN || '.') + '\\' + user
    const rule = account + (directory ? ':(OI)(CI)F' : ':F')
    const result = spawnSync('icacls.exe', [target, '/inheritance:r', '/grant:r', rule], { windowsHide: true, stdio: 'ignore' })
    if (result.status !== 0) throw new Error('Windows denied private permissions for the managed Node identity file')
  }

  saveManagedNodeState(pid) {
    // A frozen Windows Node may serve its console from a child of the
    // bootloader. Persist the original spawn PID for tree termination.
    const identity = this.processIdentity(pid)
    const startedAt = this.managedNodeState?.pid === pid ? this.managedNodeState.startedAt : new Date().toISOString()
    this.writeManagedNodeState({ pid, token: this.localApiToken, device: this.device,
      dataDir: path.resolve(this.dataDir), controllerUrl: this.remoteUrl,
      port: this.consolePort, startedAt,
      ...(identity ? { processCreatedAt: identity.created, processPath: identity.path } : {}) })
  }

  writeManagedNodeState(state) {
    fs.mkdirSync(this.managedNodeStateDir, { recursive: true, mode: 0o700 })
    this.secureManagedNodeStatePath(this.managedNodeStateDir, true)
    const temporary = this.managedNodeStatePath + '.tmp'
    try { fs.unlinkSync(temporary) } catch (_) { /* no incomplete write */ }
    const fd = fs.openSync(temporary, 'wx', 0o600)
    fs.closeSync(fd)
    this.secureManagedNodeStatePath(temporary)
    fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
    fs.renameSync(temporary, this.managedNodeStatePath)
    this.managedNodeState = state
  }

  clearManagedNodeState(pid) {
    const state = this.readManagedNodeState()
    if (state && state.pid === pid) {
      try { fs.unlinkSync(this.managedNodeStatePath) } catch (_) { /* already cleared */ }
      this.managedNodeState = null
    }
  }

  wasManagedStopRequested(pid) {
    if (!this.preserveManagedNodeOnExit || !pid) return false
    try { return fs.readFileSync(this.managedNodeStopPath, 'utf8') === String(pid) } catch (_) { return false }
  }

  markManagedStop(pid) {
    if (!this.preserveManagedNodeOnExit || !pid) return
    fs.writeFileSync(this.managedNodeStopPath, String(pid), { mode: 0o600 })
  }

  processAlive(pid) {
    try { process.kill(pid, 0); return true } catch (error) { return error && error.code === 'EPERM' }
  }

  processIdentity(pid) {
    if (process.platform === 'win32') {
      const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $p=Get-Process -Id ${pid} -ErrorAction Stop; ConvertTo-Json -Compress @{created=$p.StartTime.ToUniversalTime().ToString('o');path=$p.Path}`
      const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000
      })
      if (result.status !== 0) return null
      try {
        const value = JSON.parse(String(result.stdout || '').trim())
        return value.created && value.path ? { created: value.created, path: path.resolve(value.path) } : null
      } catch (_) { return null }
    }
    if (process.platform === 'linux') {
      try {
        const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
        const end = stat.lastIndexOf(')')
        const startTicks = stat.slice(end + 2).trim().split(/\s+/)[19]
        const executable = fs.realpathSync('/proc/' + pid + '/exe')
        return startTicks && executable ? { created: startTicks, path: executable } : null
      } catch (_) { return null }
    }
    if (process.platform === 'darwin') {
      const result = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
      const created = String(result.stdout || '').trim()
      return result.status === 0 && created ? { created, path: path.resolve(this.python) } : null
    }
    return null
  }

  sameManagedNodeProcess(state) {
    const identity = this.processIdentity(state.pid)
    if (!identity || !state.processCreatedAt || !state.processPath) return false
    const normalize = (value) => path.resolve(value).toLowerCase()
    const sameCreationTime = process.platform === 'win32'
      ? Date.parse(identity.created) === Date.parse(state.processCreatedAt) : identity.created === state.processCreatedAt
    return sameCreationTime && normalize(identity.path) === normalize(state.processPath)
  }

  managedNodeIdentityToVerify(state) {
    if (state.processCreatedAt || state.processPath) {
      return this.sameManagedNodeProcess(state) ? state : null
    }
    const identity = this.processIdentity(state.pid)
    if (!identity) return null
    let expectedPath, actualPath
    try {
      expectedPath = fs.realpathSync.native(this.childPython)
      actualPath = fs.realpathSync.native(identity.path)
    } catch (_) { return null }
    const correctPath = process.platform === 'win32'
      ? actualPath.toLowerCase() === expectedPath.toLowerCase() : actualPath === expectedPath
    if (!correctPath) return null
    // Only Windows reports both creation times in the same clock. A record
    // without a saved OS identity can only attach to its original process.
    const ageAtSave = Date.parse(state.startedAt) - Date.parse(identity.created)
    if (process.platform !== 'win32' || !(ageAtSave >= 0 && ageAtSave <= 30_000)) return null
    return { ...state, processCreatedAt: identity.created, processPath: identity.path }
  }

  async attachManagedNode() {
    const state = this.managedNodeState
    if (!state) return false
    if (state.invalid) throw Object.assign(new Error('受管 Node 身份文件无效；为避免启动重复设备，已停止自动启动。'), { code: 'managed_node_state_invalid' })
    const matches = state.device === this.device && state.dataDir === path.resolve(this.dataDir)
      && state.controllerUrl === this.remoteUrl && state.port === this.consolePort
    if (!matches) {
      if (this.processAlive(state.pid)) throw Object.assign(new Error('已有受管 Node 身份与当前 Hub 配置不一致，请先从原 APP 停止该 Node。'), { code: 'managed_node_identity_mismatch' })
      this.clearManagedNodeState(state.pid)
      return false
    }
    if (!this.processAlive(state.pid)) {
      this.clearManagedNodeState(state.pid)
      return false
    }
    const verifiedState = this.managedNodeIdentityToVerify(state)
    if (!verifiedState) {
      throw Object.assign(new Error('保存的 Node PID、创建时间或可执行路径不匹配；为避免误接管或重复设备，已停止自动启动。'), { code: 'managed_node_process_mismatch' })
    }
    const ready = await waitForLocalNodeApi({ port: state.port, device: state.device, token: state.token }, { timeoutMs: 2500 })
    if (ready) {
      if (!this.sameManagedNodeProcess(verifiedState)) {
        throw Object.assign(new Error('本地身份探测期间 Node 进程发生变化，已停止自动启动。'), { code: 'managed_node_process_mismatch' })
      }
      if (verifiedState !== state) this.writeManagedNodeState(verifiedState)
      this.localApiToken = state.token
      this.node = { state: 'running', pid: state.pid, deviceOnline: null }
      this.lastError = ''
      return true
    }
    if (this.processAlive(state.pid)) {
      throw Object.assign(new Error('已有受管 Node 进程未通过本地身份探测；为避免启动重复设备，已停止自动启动。'), { code: 'managed_node_unverified' })
    }
    this.clearManagedNodeState(state.pid)
    return false
  }

  async stopManagedNode() {
    const child = this.procs.node
    const state = this.managedNodeState
    if (!child && !state) {
      this.managedRecoverySuspended = true
      return { stopped: false }
    }
    if (!child && state && state.invalid) throw Object.assign(new Error('受管 Node 身份文件无效，不能安全停止进程。'), { code: 'managed_node_state_invalid' })
    const pid = child && child.pid || state && state.pid
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Object.assign(new Error('受管 Node PID 无效，不能安全停止进程。'), { code: 'managed_node_process_mismatch' })
    if (!this.processAlive(pid)) {
      this.managedRecoverySuspended = true
      this.clearManagedNodeState(pid)
      if (child) this.procs.node = null
      return { stopped: false }
    }
    const verifiedState = !child && state ? this.managedNodeIdentityToVerify(state) : null
    if ((!child && !verifiedState) || (state && state.pid !== pid)) {
      throw Object.assign(new Error('受管 Node 创建时间或可执行路径不匹配，拒绝停止该PID。'), { code: 'managed_node_process_mismatch' })
    }
    const token = state && state.token || this.localApiToken
    const ready = await waitForLocalNodeApi({ port: this.consolePort, device: this.device, token }, { timeoutMs: 1500 })
    if (!ready) throw Object.assign(new Error('受管 Node 身份探测失败，拒绝停止未确认进程。'), { code: 'managed_node_unverified' })
    // A live child handle is already tied to this spawn. A reopened App only
    // has a saved PID and needs independent OS identity checks before killing it.
    const sameProcess = child
      ? this.procs.node === child && child.exitCode === null && child.signalCode === null
      : this.sameManagedNodeProcess(verifiedState)
    if (!sameProcess) {
      throw Object.assign(new Error('本地身份探测期间 Node 进程发生变化，拒绝停止该PID。'), { code: 'managed_node_process_mismatch' })
    }
    this.markManagedStop(pid)
    this.managedRecoverySuspended = true
    this.setLocalApiHealth(null)
    if (child) this.procs.node = null
    killTree(pid)
    const nodeStillRunning = async () => this.processAlive(pid)
      || await waitForLocalNodeApi({ port: this.consolePort, device: this.device, token }, { timeoutMs: 250 })
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && await nodeStillRunning()) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (await nodeStillRunning()) {
      throw Object.assign(new Error('受管 Node 进程或本地服务在停止请求后仍在运行。'), { code: 'managed_node_stop_pending' })
    }
    this.clearManagedNodeState(pid)
    this.node = { state: 'stopped', pid: 0, deviceOnline: false }
    return { stopped: true }
  }

  async start() {
    if (this.startPromise) return this.startPromise
    if (this.managedRecoverySuspended) {
      this.managedRecoverySuspended = false
      if (this.wasManagedStopRequested(this.node.pid || this.managedNodeState?.pid)) {
        try { fs.unlinkSync(this.managedNodeStopPath) } catch (_) { /* already cleared */ }
      }
      void this.checkLocalNodeHealth()
    }
    this.startPromise = this.startServices()
    try { return await this.startPromise } finally { this.startPromise = null }
  }

  async startServices() {
    if (this.controller.state === 'online' || this.controller.state === 'starting') return this.snapshot()
    if (this.remoteUrl) {
      this.mode = 'hub'
      // The configured source Node is local even while the Hub is unreachable.
      if (this.nodeMode === 'external') this.startLocalNodeMonitoring()
      const probe = await this.healthy()
      if (this.shuttingDown) return this.snapshot()
      this.onlineDeviceCount = this.onlineDevices(probe)
      const parsed = new URL(this.remoteUrl)
      this.controller = {
        state: probe ? 'online' : 'offline',
        pid: 0,
        managed: false,
        url: this.remoteUrl,
        port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
      }
      this.node = { state: 'external', pid: 0, deviceOnline: this.deviceOnline(probe) }
      this.lastError = probe ? '' : '远端 Hub 不可达或请求超时'
      if (this.nodeMode !== 'external' && (this.nodeToken || this.userToken) && this.hubWss) {
        if (this.nodeToken) this.baseEnv.TETHER_NODE_TOKEN = this.nodeToken
        if (this.userToken) this.baseEnv.TETHER_USER_TOKEN = this.userToken
        this.procArgs.node = [
          '-m', 'tether.node.agent',
          '--workspace', this.nodeWorkspace,
          '--agent', this.baseEnv.TETHER_AGENT || 'dsh',
          '--device', this.device,
          '--controller', this.hubWss,
          '--console-port', String(this.consolePort),
          '--db', this.nodeDatabase
        ]
        let attached = false
        if (this.preserveManagedNodeOnExit) {
          try { attached = await this.attachManagedNode() }
          catch (error) {
            this.node = { state: 'error', pid: this.managedNodeState && this.managedNodeState.pid || 0, deviceOnline: false }
            this.lastError = error.message
            this.startPolling()
            this.startLocalNodeMonitoring()
            return this.snapshot()
          }
        }
        if (this.shuttingDown) return this.snapshot()
        if (attached) {
          this.startPolling()
          this.startLocalNodeMonitoring()
          return this.snapshot()
        }
        const availability = await probeLocalNodeApiStatus({
          port: this.consolePort, device: this.device, token: this.localApiToken
        })
        if (this.shuttingDown) return this.snapshot()
        if (availability === 'absent') {
          try { this.startHubNode() } catch (error) {
            this.node = { state: 'error', pid: 0, deviceOnline: false }
            this.lastError = error.message
          }
        } else if (availability === 'unverified') {
          this.node.state = 'error'
          this.lastError = '本机 Node 端口被占用或身份未通过验证。'
        }
      }
      this.startPolling()
      this.startLocalNodeMonitoring()
      return this.snapshot()
    }
    fs.mkdirSync(this.logsDir, { recursive: true })
    const state = await this.healthy()
    if (this.shuttingDown) return this.snapshot()
    this.onlineDeviceCount = this.onlineDevices(state)
    if (state) {
      this.mode = 'external'
      this.controller = { state: 'online', pid: 0, port: this.port, managed: false }
      this.node = { state: 'external', pid: 0, deviceOnline: this.deviceOnline(state) }
      this.startPolling()
      return this.snapshot()
    }

    this.mode = 'standalone'
    this.controller = { state: 'starting', pid: 0, port: this.port, managed: true }
    this.node = { state: 'starting', pid: 0, deviceOnline: false }
    this.lastError = ''
    const serverCheck = spawnSync(this.childPython, ['-c', 'import importlib.util; raise SystemExit(0 if importlib.util.find_spec("tether_server.controller.app") else 1)'], {
      cwd: this.repoRoot, env: this.baseEnv, encoding: 'utf8', windowsHide: true
    })
    if (serverCheck.status !== 0) {
      this.mode = 'missing-server'
      this.controller = { state: 'error', pid: 0, port: this.port, managed: false }
      this.node = { state: 'stopped', pid: 0, deviceOnline: false }
      this.lastError = '未检测到本地私有服务组件。请配置 Hub，或在 APP 使用的 Python 环境中安装私有 tether-harness-server 组件。'
      return this.snapshot()
    }

    const controller = this.spawnProcess('controller', [
      '-m', 'uvicorn', 'tether_server.controller.app:app',
      '--host', this.baseEnv.TETHER_HOST || '127.0.0.1', '--port', String(this.port), '--log-level', 'info'
    ])
    this.procs.controller = controller
    this.controller.pid = controller.pid

    const deadline = Date.now() + 60000
    let ready = false
    while (Date.now() < deadline) {
      if (!this.procs.controller) break
      const probe = await this.healthy()
      if (!this.procs.controller) return this.snapshot()
      if (probe) { ready = true; break }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    if (!ready) {
      this.controller.state = 'error'
      this.lastError = 'controller did not become healthy within 60s; see ' + path.join(this.logsDir, 'controller.log')
      this.stop()
      return this.snapshot()
    }

    this.controller.state = 'online'
    const node = this.spawnProcess('node', [
      '-m', 'tether.node.agent',
      '--workspace', this.nodeWorkspace,
      '--agent', this.baseEnv.TETHER_AGENT || 'dsh',
      '--device', this.device,
      '--controller', 'ws://127.0.0.1:' + this.port + '/ws/node',
      '--console-port', String(this.port + 3),
      '--db', path.join(this.dataDir, 'node-local.db')
    ])
    this.procs.node = node
    this.node = { state: 'running', pid: node.pid, deviceOnline: false }
    this.startPolling()
    return this.snapshot()
  }

  startHubNode() {
    const online = this.node.deviceOnline
    const child = this.spawnProcess('node', this.procArgs.node)
    this.procs.node = child
    if (this.preserveManagedNodeOnExit && child.pid) {
      try { this.saveManagedNodeState(child.pid) }
      catch (error) { this.procs.node = null; killTree(child.pid); throw error }
      child.unref()
    }
    this.node = { state: 'running', pid: child.pid || 0, deviceOnline: online }
  }

  deviceOnline(state) {
    const devices = state && state.devices
    if (!Array.isArray(devices)) return null
    return devices.some((item) => item && item.device_id === this.device && item.online)
  }

  onlineDevices(state) {
    const devices = state && state.devices
    return Array.isArray(devices) ? devices.filter((item) => item && item.online).length : null
  }

  startPolling() {
    if (this.timer) return
    this.timer = setInterval(async () => {
      const state = await this.healthy()
      this.onlineDeviceCount = this.onlineDevices(state)
      if (this.mode === 'hub') {
        this.controller.state = state ? 'online' : 'offline'
        this.node.deviceOnline = this.deviceOnline(state)
        this.lastError = state ? '' : '远端 Hub 不可达或请求超时'
        return
      }
      if (state) {
        if (this.controller.state !== 'online') this.controller.state = 'online'
        if (this.mode === 'standalone' && this.node.state === 'running') this.node.deviceOnline = this.deviceOnline(state)
        if (this.mode === 'external') this.node.deviceOnline = this.deviceOnline(state)
      } else if (this.mode === 'external') {
        this.controller.state = 'offline'
      }
    }, 4000)
  }

  async stop() {
    this.stopLocalNodeMonitoring()
    if (this.remoteUrl) await this.startPromise?.catch(() => {})
    this.stopLocalNodeMonitoring()
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    for (const name of ['node', 'controller']) {
      const child = this.procs[name]
      if (!child) continue
      this.procs[name] = null
      if (name === 'node') this.markManagedStop(child.pid)
      killTree(child.pid)
      if (name === 'node') this.clearManagedNodeState(child.pid)
    }
    if (!this.procs.node && this.managedNodeState && !this.managedNodeState.invalid && this.preserveManagedNodeOnExit) {
      const state = this.managedNodeState
      const matches = state.device === this.device && state.dataDir === path.resolve(this.dataDir)
        && state.controllerUrl === this.remoteUrl && state.port === this.consolePort
      if (matches && this.processAlive(state.pid) && this.sameManagedNodeProcess(state)
          && await waitForLocalNodeApi({ port: state.port, device: state.device, token: state.token }, { timeoutMs: 1200 })) {
        this.markManagedStop(state.pid)
        killTree(state.pid)
        this.clearManagedNodeState(state.pid)
      }
    }
    this.controller = { state: 'stopped', pid: 0, port: this.port, managed: false }
    this.node = { state: 'stopped', pid: 0, deviceOnline: false }
    this.onlineDeviceCount = null
    this.mode = null
    this.procArgs.node = null
    return this.snapshot()
  }

  stopSync() {
    this.shuttingDown = true
    this.stopLocalNodeMonitoring()
    for (const name of ['node', 'controller']) {
      const child = this.procs[name]
      if (child && name === 'node' && this.preserveManagedNodeOnExit && this.mode === 'hub') {
        try {
          if (!this.managedNodeState || this.managedNodeState.pid !== child.pid || !this.managedNodeState.processCreatedAt) {
            this.saveManagedNodeState(child.pid)
          }
          child.unref()
        } catch (_) { killTree(child.pid) }
      } else if (child) killTree(child.pid)
      this.procs[name] = null
    }
    if (this.timer) clearInterval(this.timer)
  }

  async restart() {
    await this.stop()
    return this.start()
  }

  snapshot() {
    const controller = { ...this.controller }
    if (controller.url) controller.url = this.safeServiceUrl(controller.url)
    return {
      mode: this.mode,
      remoteUrl: this.remoteUrl ? this.safeServiceUrl(this.remoteUrl) : '',
      controller,
      node: { ...this.node },
      onlineDeviceCount: this.onlineDeviceCount,
      python: this.python,
      logsDir: this.logsDir,
      device: this.device,
      error: this.lastError,
      lastProbe: { ...this.lastProbe },
      endpoints: { api: this.safeServiceUrl(this.baseUrl()), plugin: 'http://127.0.0.1:18890' }
    }
  }
}

module.exports = { Supervisor }
