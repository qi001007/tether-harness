import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createLocalPluginUpdateHandler, selectedProfile } from './local-updates.js'
export const name = 'tether-dsh-surface'
// Account service name changed from `accountController` (0.2.1) to `deepseekAccount` (0.2.2),
// and this Cordis build treats all keys in `inject` as required; bind account services optionally inside apply().
export const inject = ['webServer', 'connection']

const SURFACE_INSTANCE_TOKEN = crypto.randomUUID().replace(/-/g, '')

function isLoopbackOrigin(value) {
  let url
  try { url = new URL(value) } catch (_) { return false }
  if (url.protocol !== 'http:' || url.username || url.password) return false
  if (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') return false
  const port = Number(url.port || 80)
  return port > 0 && port <= 65535 && url.pathname === '/' && !url.search && !url.hash
}

function descriptorPath() {
  const root = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(root, 'storages', 'tether', 'native-surface.json')
}

function identityDirectory() {
  const root = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(root, 'storages', 'tether')
}

function pidIsAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

function processStartedAt() {
  const started = Date.now() - Math.max(0, process.uptime() * 1000)
  return Math.round(started)
}

function loadedPluginVersion() {
  try {
    const manifest = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
    return typeof manifest.version === 'string' && manifest.version && manifest.version.length <= 64
      ? manifest.version : null
  } catch (_) { return null }
}


function readLocalDeviceId({ directory = identityDirectory(), now = Date.now(), isPidAlive = pidIsAlive } = {}) {
  let names
  try { names = fs.readdirSync(directory) } catch (_) { return null }
  const ids = new Set()
  for (const name of names) {
    const match = /^node-identity-(\d+)\.json$/.exec(name)
    if (!match) continue
    const file = path.join(directory, name)
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > 4096) continue
      const descriptor = JSON.parse(fs.readFileSync(file, 'utf8'))
      const pid = Number(match[1])
      if (descriptor.version !== 1 || descriptor.pid !== pid || !Number.isSafeInteger(pid) || pid <= 0
          || typeof descriptor.device_id !== 'string' || !descriptor.device_id || descriptor.device_id.length > 256
          || /[\u0000-\u001f\u007f]/.test(descriptor.device_id)
          || !Number.isFinite(descriptor.updated_at) || now - descriptor.updated_at > 12000
          || descriptor.updated_at - now > 5000 || !isPidAlive(pid)) continue
      ids.add(descriptor.device_id)
    } catch (_) { /* invalid, stale, or racing descriptor is unknown */ }
  }
  return ids.size === 1 ? ids.values().next().value : null
}

function installedProfile() {
  const root = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  return selectedProfile(packageRoot, root) || null
}

// DSH replaces this module in place when the profile files change, so the
// descriptor always reports the version the running host actually loaded.
function workspaceEntry(ctx, origin) {
  // DSH 0.3 moved browser authentication out of Connection. Ask the
  // registered provider for the same local entry that DSH Web uses.
  if (typeof ctx.connection.authenticatedUrl === 'function') return ctx.connection.authenticatedUrl(origin)
  const entries = []
  ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries)
  for (const entry of entries) {
    if (!entry?.open || typeof entry.url !== 'string' || !URL.canParse(entry.url)) continue
    const url = new URL(entry.url)
    if (url.origin === new URL(origin).origin && url.pathname === '/' && !url.username && !url.password
        && url.searchParams.get('token')) return url.href
  }
  throw new Error('DSH did not provide an authenticated local workspace entry')
}

function publish(ctx) {
  const { webServer } = ctx
  const origin = webServer.getOrigin()
  if (!isLoopbackOrigin(origin)) throw new Error('tether-dsh-surface requires a plain HTTP loopback DSH listener')
  const pluginVersion = loadedPluginVersion()
  const descriptor = {
    version: 1,
    pid: process.pid,
    pid_started_at: processStartedAt(),
    instance_token: SURFACE_INSTANCE_TOKEN,
    profile: installedProfile(),
    origin,
    authenticated_url: workspaceEntry(ctx, origin),
    ...(pluginVersion ? { plugin_version: pluginVersion } : {}),
    hot_reload: true,
    updated_at: Date.now()
  }
  const target = descriptorPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  let current
  try { current = JSON.parse(fs.readFileSync(target, 'utf8')) } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('tether-dsh-surface descriptor is unreadable; refusing to replace it')
  }
  if (current && (current.pid !== process.pid || current.origin !== origin)) {
    let hostAlive = true
    try { process.kill(current.pid, 0) } catch (error) {
      if (error.code === 'ESRCH') hostAlive = false
      else if (error.code !== 'EPERM') throw error
    }
    if (hostAlive) throw new Error('tether-dsh-surface descriptor belongs to another live DSH host; refusing to replace it')
    const latest = JSON.parse(fs.readFileSync(target, 'utf8'))
    if (latest.pid !== current.pid || latest.origin !== current.origin) throw new Error('tether-dsh-surface descriptor changed during startup; refusing to replace it')
    fs.unlinkSync(target)
    current = undefined
  }
  const temp = path.join(path.dirname(target), `.native-surface-${process.pid}-${Date.now()}.tmp`)
  fs.writeFileSync(temp, JSON.stringify(descriptor), { mode: 0o600, flag: 'wx' })
  try {
    if (current) fs.unlinkSync(target)
    fs.linkSync(temp, target)
    fs.unlinkSync(temp)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch (_) { /* already moved */ }
    if (error.code === 'EEXIST') throw new Error('tether-dsh-surface descriptor appeared during startup; refusing to replace it')
    throw error
  }
  return () => {
    try {
      const latest = JSON.parse(fs.readFileSync(target, 'utf8'))
      if (latest.pid === process.pid && latest.instance_token === SURFACE_INSTANCE_TOKEN
          && latest.origin === origin) fs.unlinkSync(target)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

function registerRpc(connection, owner, route, handler) {
  if (connection && typeof connection.register === 'function') {
    return connection.register(owner, route, handler)
  }
  if (connection?.rpc && typeof connection.rpc.handle === 'function') {
    return connection.rpc.handle(route, handler)
  }
  throw new Error('tether-dsh-surface requires the DSH connection RPC registration API for ' + route)
}

const workspaceFailure = (code, message) => ({ ok: false, error: { code, message, details: {} } })
const workspacePathActions = new Set(['path-preview', 'path-apply', 'path-restore'])

function workspaceSnapshot(file) {
  const bytes = fs.readFileSync(file)
  const document = JSON.parse(bytes.toString('utf8'), (_key, value) => {
    if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
      throw new Error('Workspace contains a JSON number the Host cannot preserve.')
    }
    return value
  })
  const hasKeys = (value, keys) => value && typeof value === 'object'
    && !Array.isArray(value) && isDeepStrictEqual(Object.keys(value).sort(), keys.split(','))
  if (!hasKeys(document, 'global,tables,unit') || !hasKeys(document.unit, 'name,version')
      || document.unit.name !== 'workspace' || document.unit.version !== 2
      || !hasKeys(document.tables, 'workspaces') || !document.tables.workspaces
      || typeof document.tables.workspaces !== 'object' || Array.isArray(document.tables.workspaces)
      || !document.global || typeof document.global !== 'object' || Array.isArray(document.global)
      || document.global.pendingMutation != null) {
    throw new Error('Workspace storage shape cannot be kept intact by the native JSON backend.')
  }
  return { document, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }
}

async function repairWorkspacePath(ctx, action, payload) {
  const { workspaceId, oldPath, targetPath, requiredMembers, sessionIds, sha256, hostBinding } = payload || {}
  const preview = action === 'path-preview'
  const restore = action === 'path-restore'
  if (typeof workspaceId !== 'string' || !workspaceId || !Array.isArray(requiredMembers)
      || !requiredMembers.every((id) => typeof id === 'string' && id)
      || ![oldPath, targetPath].every((item) => typeof item === 'string' && path.isAbsolute(item))
      || (!preview && (typeof sha256 !== 'string' || !Array.isArray(sessionIds) || hostBinding !== SURFACE_INSTANCE_TOKEN))) {
    return workspaceFailure('bad_args', 'Workspace identity, absolute paths and a matching Host preview are required.')
  }
  const file = path.resolve(path.dirname(descriptorPath()), '..', 'workspace.json')
  const home = path.dirname(path.dirname(file))
  const inspect = (current) => {
    const snapshot = workspaceSnapshot(file)
    const rows = snapshot.document.tables.workspaces
    const raw = Object.hasOwn(rows, workspaceId) ? rows[workspaceId] : undefined
    if (!raw || !current || !Array.isArray(raw.sessionIds)
        || Object.keys(current).some((key) => !isDeepStrictEqual(raw[key], current[key]))
        || !requiredMembers.every((id) => raw.sessionIds.includes(id))) {
      throw new Error('Workspace row or required members changed.')
    }
    if (raw.path !== oldPath && (restore || raw.path !== targetPath)) throw new Error('Stored workspace path changed.')
    const canonical = fs.realpathSync.native(raw.path)
    if ((restore ? fs.realpathSync.native(targetPath) !== canonical || raw.path !== canonical
                 : targetPath !== canonical) || !fs.statSync(canonical).isDirectory()) {
      throw new Error('The supplied paths do not select the expected directory.')
    }
    const matches = Object.entries(rows).filter(([, row]) => {
      try { return fs.realpathSync.native(row.path) === canonical }
      catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
        throw error
      }
    })
    if (matches.length !== 1 || matches[0][0] !== workspaceId) throw new Error('Workspace directory is ambiguous.')
    if (!preview && (snapshot.sha256 !== sha256 || !isDeepStrictEqual(raw.sessionIds, sessionIds))) {
      throw new Error('Workspace bytes or ordered members changed since preview.')
    }
    return { ...snapshot, raw }
  }
  try {
    const table = ctx.get('storageDomain')?.get('workspace')?.table('workspaces')
    if (!table) return workspaceFailure('upgrade_required', 'The native workspace table is not open.')
    const before = inspect(table.get(workspaceId))
    const value = { workspaceId, home, hostBinding: SURFACE_INSTANCE_TOKEN, hostPid: process.pid, oldPath: before.raw.path,
      targetPath, sessionIds: before.raw.sessionIds, sha256: before.sha256 }
    if (before.raw.path === targetPath) return { ok: true, value: { ...value, state: 'already' } }
    if (preview) return { ok: true, value: { ...value, state: 'preview' } }
    let expected
    await table.update(workspaceId, (current) => {
      const inSlot = inspect(current)
      expected = inSlot.document
      const next = { ...inSlot.raw, ...current, path: targetPath }
      expected.tables.workspaces[workspaceId] = next
      return next
    })
    const after = workspaceSnapshot(file)
    if (!isDeepStrictEqual(after.document, expected)) {
      return workspaceFailure('workspace/path-verify-failed', 'Committed workspace storage has an unexpected difference.')
    }
    return { ok: true, value: { ...value, state: 'updated', afterSha256: after.sha256 } }
  } catch (error) {
    return workspaceFailure('workspace/path-refused', error.message)
  }
}

async function attachExistingSession(ctx, action, payload, _signal, peer) {
  const fail = workspaceFailure
  if (peer?.principal?.kind !== 'owner') {
    return fail('forbidden', 'Only the Host owner may attach an existing DSH session.')
  }
  if (workspacePathActions.has(action)) return repairWorkspacePath(ctx, action, payload)
  const { workspaceId, sessionId } = payload || {}
  const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 200
    && id === id.trim() && !/[\\/\u0000-\u001f\u007f]/.test(id)
  if (!['inspect', 'attach'].includes(action) || !validId(workspaceId) || !validId(sessionId)) {
    return fail('bad_args', 'A workspace ID and existing session ID are required.')
  }
  const registry = ctx.get('workspaceRegistry')
  const query = ctx.get('sessionQuery')
  if (!registry || !query) return fail('upgrade_required', 'Existing session attachment is unavailable.')
  const workspace = registry.get(workspaceId)
  if (!workspace) return fail('workspace/not-found', 'Native DSH workspace not found.')
  try {
    const { session, events } = await query.readSession(sessionId)
    const delegationDepth = session.delegationDepth ?? 0
    if (session.id !== sessionId || session.parentSession || session.origin === 'subagent' || delegationDepth > 0
        || !session.cwd || (payload.allowDraft !== true && !events.some((event) => event.type === 'turn/start'))) {
      return fail('session/not-eligible', 'Only an existing non-empty top-level session may be attached.')
    }
    const cwd = await fs.promises.realpath(session.cwd)
    const workspaces = registry.list()
    if (cwd !== workspace.path || workspaces.filter((item) => item.path === cwd).length !== 1
        || workspaces.some((item) => item.id !== workspaceId && item.sessionIds.includes(sessionId))) {
      return fail('forbidden', 'Native DSH session belongs to a different or ambiguous project.')
    }
    if (registry.archivedSessionIds.includes(sessionId)) {
      return fail('session/not-eligible', 'An archived session cannot be attached.')
    }
    if (action === 'inspect') {
      return { ok: true, value: { sessionId, workspaceId, delegationDepth } }
    }
    if (!workspace.sessionIds.includes(sessionId)) await workspace.attachSession(sessionId)
    return { ok: true, value: { sessionId, workspaceId } }
  } catch (_) {
    return fail('session/workspace-attach-failed', 'The Host could not attach the existing session.')
  }
}

function readOptionalService(ctx, serviceName) {
  try {
    const service = ctx?.get?.(serviceName)
    if (service) return service
  } catch (_) { /* ignore missing get() */ }
  try {
    return ctx?.[serviceName] ?? null
  } catch (_) {
    // Cordis context proxies throw when reading a service not listed in `inject`.
    return null
  }
}

function resolveAccountService(boundAccounts, ctx) {
  return (
    boundAccounts.get('deepseekAccount')
    ?? boundAccounts.get('accountController')
    ?? readOptionalService(ctx, 'deepseekAccount')
    ?? readOptionalService(ctx, 'accountController')
    ?? null
  )
}

export function apply(ctx) {
  let disposed = false
  let dispose
  const connection = ctx.connection
  const disposeUpdates = registerRpc(connection, ctx, '/tether-updates', createLocalPluginUpdateHandler({ env: process.env }))
  const disposeIdentity = registerRpc(connection, ctx, '/tether-identity', (action, _payload, _signal, peer) => {
    if (peer?.principal?.kind !== 'owner') {
      return { ok: false, error: { code: 'forbidden', message: 'Only the Host owner may read local Tether identity.', details: {} } }
    }
    if (action !== 'get') throw new Error('unsupported local identity operation')
    return { ok: true, value: { device_id: readLocalDeviceId() } }
  })
  const boundAccounts = new Map()
  const bindAccountService = (serviceName) => {
    if (typeof ctx.inject !== 'function') return
    try {
      ctx.inject([serviceName], (accountCtx) => {
        const candidate = accountCtx?.[serviceName] ?? accountCtx?.get?.(serviceName)
        if (!candidate) return
        boundAccounts.set(serviceName, candidate)
        accountCtx.effect?.(() => () => {
          if (boundAccounts.get(serviceName) === candidate) boundAccounts.delete(serviceName)
        })
      })
    } catch (_) { /* optional account binding never blocks surface activation */ }
  }
  bindAccountService('deepseekAccount')
  bindAccountService('accountController')
  const resolveAccount = () => resolveAccountService(boundAccounts, ctx)
  const client = { version: '0.2.1-rc.5', locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 }
  const activePhases = ['initializing', 'waiting-browser', 'exchanging', 'committing']
  const disposeAccountInstance = ctx.webServer.register?.({
    kind: 'exact',
    path: '/tether-dsh-account-instance',
    handler(req, res) {
      if (req.method !== 'GET') { res.writeHead(405).end(); return }
      const origin = new URL(ctx.webServer.getOrigin())
      const body = JSON.stringify({ pid: process.pid, port: Number(origin.port), profile: installedProfile() })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(body)
    },
  })
  if (typeof disposeAccountInstance === 'function') ctx.effect(() => disposeAccountInstance)
  let login
  const cancelLogin = async (current) => {
    if (login !== current) return
    login = undefined
    clearTimeout(current.timer)
    const account = current.account ?? resolveAccount()
    if (current.attemptId && typeof account?.cancelSignIn === 'function') {
      await account.cancelSignIn(current.attemptId)
    }
  }
  const disposeAccount = registerRpc(connection, ctx, '/tether-dsh-account-status', async (method, payload, _signal, peer) => {
    if (peer?.principal?.kind !== 'owner') {
      return { ok: false, error: { code: 'forbidden', message: 'Only the Host owner may read DSH account presence.', details: {} } }
    }
    const args = payload?.args || payload || {}
    const action = args.action || method
    const account = resolveAccount()
    const supportsLogin = typeof account?.startSignIn === 'function' && typeof account?.cancelSignIn === 'function'
    try {
      if (action !== 'get') {
        if (!supportsLogin) return workspaceFailure('account_login_unavailable', 'Update the target DSH and its Tether surface plugin.')
        if (args.instance_token !== SURFACE_INSTANCE_TOKEN || !/^[a-f0-9]{32}$/.test(args.request_id || '')) {
          return workspaceFailure('host_changed', 'Open the selected DSH Host again.')
        }
        if (action === 'start') {
          if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(args.callback_origin || '')
              || !isLoopbackOrigin(args.callback_origin)) return workspaceFailure('bad_args', 'Invalid callback origin.')
          if (login) return workspaceFailure('account_login_busy', 'A sign-in is already running.')
          const current = { id: args.request_id, account }
          login = current
          try {
            const previous = await account.getState()
            if (previous.status !== 'signed-out' || activePhases.includes(previous.attempt?.phase)) {
              return workspaceFailure('account_login_busy', 'Use the current account or finish the existing sign-in.')
            }
            const next = await account.startSignIn(client, args.callback_origin, 'desktop')
            current.attemptId = next.attempt?.id
            if (!current.attemptId || !activePhases.includes(next.attempt.phase)) {
              return workspaceFailure('account_login_unavailable', 'The target DSH could not start the official sign-in.')
            }
            if (login !== current) {
              await account.cancelSignIn(current.attemptId)
              return workspaceFailure('account_cancelled', 'Sign-in was cancelled.')
            }
            current.timer = setTimeout(() => { void cancelLogin(current).catch(() => {}) }, 180_000)
            current.timer.unref?.()
            return { ok: true, value: { phase: next.attempt.phase } }
          } finally {
            if (!current.timer && login === current) login = undefined
          }
        }
        const current = login
        if (!current || current.id !== args.request_id) return workspaceFailure('account_cancelled', 'Sign-in has ended.')
        if (action === 'cancel') {
          await cancelLogin(current)
          return { ok: true, value: { phase: 'cancelled' } }
        }
        const activeAccount = current.account ?? account
        const view = await activeAccount.getState()
        const attempt = view.attempt
        if (!attempt || attempt.id !== current.attemptId || login !== current) {
          return workspaceFailure('account_cancelled', 'Sign-in has ended.')
        }
        if (action === 'challenge') {
          return { ok: true, value: { phase: attempt.phase,
            ...(attempt.phase === 'waiting-browser' ? { authorize_url: attempt.authorizeUrl } : {}) } }
        }
        if (action === 'callback' && attempt.phase === 'waiting-browser' && !current.callbackPending
            && typeof args.code === 'string' && args.code.length > 0 && args.code.length <= 2048
            && typeof args.state === 'string' && args.state.length > 0 && args.state.length <= 512) {
          const origin = ctx.webServer.getOrigin()
          if (!isLoopbackOrigin(origin)) return workspaceFailure('host_changed', 'Open the selected DSH Host again.')
          const url = new URL('/oauth/callback', origin)
          url.search = new URLSearchParams({ code: args.code, state: args.state })
          current.callbackPending = true
          const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(25_000) })
          const completed = await activeAccount.getState()
          // The SDK owns the OAuth state. A 400 before it accepts the code
          // leaves this very same attempt waiting for the genuine callback.
          if (login === current && response.status === 400 && completed.attempt?.id === current.attemptId
              && completed.attempt.phase === 'waiting-browser') {
            current.callbackPending = false
            return { ok: true, value: { phase: 'waiting-browser', callback_rejected: true } }
          }
          if (login === current && response.status === 302 && completed.attempt?.id === current.attemptId
              && completed.attempt.phase === 'succeeded' && completed.status === 'credential-stored') {
            login = undefined
            clearTimeout(current.timer)
            return { ok: true, value: { phase: 'succeeded' } }
          }
          return workspaceFailure('account_exchange_failed', 'The target DSH did not confirm the sign-in.')
        }
        return workspaceFailure('bad_args', 'Unsupported DSH account action.')
      }
      if (!account || typeof account.getState !== 'function') {
        return { ok: true, value: { state: 'unknown', reason: 'account_status_unavailable', error_code: 'unavailable' } }
      }
      const view = await account.getState()
      const status = view && view.status
      if (status !== 'signed-out' && status !== 'credential-stored') {
        return { ok: true, value: { state: 'unknown', reason: 'invalid_account_projection', error_code: null } }
      }
      const attemptPhase = view.attempt && typeof view.attempt.phase === 'string' ? view.attempt.phase : null
      const errorCode = view.attempt && typeof view.attempt.errorCode === 'string' ? view.attempt.errorCode : null
      const profile = status === 'credential-stored' && attemptPhase !== 'succeeded' && typeof account.getProfile === 'function'
        ? await account.getProfile(client) : null
      const confirmed = attemptPhase === 'succeeded' || profile?.status === 'ready'
      return { ok: true, value: {
        state: status === 'signed-out' ? 'logged_out' : confirmed ? 'logged_in' : 'unknown',
        reason: !confirmed && status === 'credential-stored' ? 'credential_unverified'
          : profile?.status === 'ready' ? 'profile_confirmed' : status,
        attempt_phase: attemptPhase,
        error_code: errorCode
      } }
    } catch (error) {
      return { ok: true, value: { state: 'unknown', reason: 'account_status_unavailable',
        error_code: String(error && error.code || 'unavailable').slice(0, 64) } }
    }
  })
  const disposeWorkspace = registerRpc(connection, ctx, '/tether-dsh-workspace',
    (action, payload, signal, peer) => attachExistingSession(ctx, action, payload, signal, peer))
  ctx.effect(() => () => {
    disposed = true
    if (login) void cancelLogin(login).catch(() => {})
    dispose?.()
    void disposeUpdates?.()
    void disposeIdentity?.()
    void disposeAccount?.()
    void disposeWorkspace?.()
  })
  const start = () => {
    if (!disposed) dispose = publish(ctx)
    if (disposed) dispose?.()
  }
  const settled = ctx.get('loader')?.await()
  if (settled === undefined) start()
  else Promise.resolve(settled).then(start).catch((error) => {
    console.error('tether-dsh-surface could not publish its descriptor:', error.message)
  })
}

export const internals = { isLoopbackOrigin, descriptorPath, installedProfile, identityDirectory, readLocalDeviceId, registerRpc, loadedPluginVersion }
