import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply, internals } from '../packages/tether-dsh-surface/lib/index.js'
import { createDshLocalIdentityBridge } from '../packages/tether-ui/src/hosts/dsh.js'

function context(origin) {
  let dispose
  const handlers = new Map()
  return {
    webServer: { getOrigin: () => origin },
    connection: {
      authenticatedUrl: (value) => `${value}/?auth=private-value`,
      rpc: { handle(channel, handler) {
        assert.equal(typeof handler, 'function')
        handlers.set(channel, handler)
        return () => Promise.resolve()
      } }
    },
    get: () => undefined,
    effect(register) { dispose = register() },
    handlers,
    cleanup() { dispose?.() }
  }
}

test('companion publishes a private descriptor, protects another live host, replaces stale hosts, and cleans its own entry', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-dsh-surface-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const descriptor = internals.descriptorPath()
  try {
    assert.equal(internals.isLoopbackOrigin('http://127.0.0.1:3080'), true)
    assert.equal(internals.isLoopbackOrigin('http://[::1]:3080'), true)
    assert.equal(internals.isLoopbackOrigin('http://localhost:3080'), false)
    assert.equal(internals.isLoopbackOrigin('http://0.0.0.0:3080'), false)
    assert.equal(internals.isLoopbackOrigin('https://127.0.0.1:3080'), false)

    const ctx = context('http://127.0.0.1:3080')
    apply(ctx)
    const published = JSON.parse(fs.readFileSync(descriptor, 'utf8'))
    assert.equal(published.version, 1)
    assert.equal(published.pid, process.pid)
    assert.equal(published.profile, null)
    assert.equal(published.origin, 'http://127.0.0.1:3080')
    assert.match(published.authenticated_url, /auth=private-value/)
    if (process.platform !== 'win32') assert.equal(fs.statSync(descriptor).mode & 0o777, 0o600)

    fs.writeFileSync(descriptor, JSON.stringify({ version: 1, pid: process.pid, origin: 'http://127.0.0.1:9999' }))
    assert.throws(() => apply(context('http://127.0.0.1:3080')), /another live DSH host/)
    assert.equal(JSON.parse(fs.readFileSync(descriptor, 'utf8')).origin, 'http://127.0.0.1:9999')

    fs.writeFileSync(descriptor, JSON.stringify({ version: 1, pid: 2147483647, origin: 'http://127.0.0.1:9999' }))
    const restarted = context('http://127.0.0.1:3080')
    apply(restarted)
    assert.equal(JSON.parse(fs.readFileSync(descriptor, 'utf8')).pid, process.pid)
    restarted.cleanup()
    assert.equal(fs.existsSync(descriptor), false)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('local identity RPC is owner-only and resolves only one fresh live Node identity', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-dsh-owner-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const directory = path.join(home, 'storages', 'tether')
  fs.mkdirSync(directory, { recursive: true })
  const now = Date.now()
  const write = (pid, device_id, updated_at = now) => fs.writeFileSync(path.join(directory, `node-identity-${pid}.json`), JSON.stringify({ version: 1, pid, device_id, updated_at }))
  try {
    write(101, 'LAPTOP-01')
    assert.equal(internals.readLocalDeviceId({ directory, now, isPidAlive: () => true }), 'LAPTOP-01')
    write(202, 'DESKTOP-LOCAL')
    assert.equal(internals.readLocalDeviceId({ directory, now, isPidAlive: () => true }), null)
    fs.unlinkSync(path.join(directory, 'node-identity-202.json'))
    write(101, 'LAPTOP-01', now - 12001)
    assert.equal(internals.readLocalDeviceId({ directory, now, isPidAlive: () => true }), null)
    write(101, 'LAPTOP-01')
    const dead = internals.readLocalDeviceId({ directory, now, isPidAlive: () => false })
    assert.equal(dead, null)
    fs.rmSync(path.join(directory, 'node-identity-101.json'), { force: true })
    write(process.pid, 'LAPTOP-01')

    const ctx = context('http://127.0.0.1:3080')
    apply(ctx)
    const identity = ctx.handlers.get('/tether-identity')
    assert.equal(typeof identity, 'function')
    const denied = identity('get', {}, null, { principal: { kind: 'guest' } })
    assert.equal(denied.ok, false)
    assert.equal(denied.error.code, 'forbidden')
    const allowed = identity('get', {}, null, { principal: { kind: 'owner' } })
    assert.deepEqual(allowed, { ok: true, value: { device_id: 'LAPTOP-01' } })
    assert.equal(JSON.stringify(allowed).includes('token'), false)
    const bridge = createDshLocalIdentityBridge(() => ({
      call: async (channel, action) => {
        assert.equal(channel, '/tether-identity')
        return identity(action, {}, null, { principal: { kind: 'owner' } })
      }
    }))
    assert.equal(await bridge(), 'LAPTOP-01')
    const deniedBridge = createDshLocalIdentityBridge(() => ({
      call: async (channel, action) => identity(action, {}, null, { principal: { kind: 'guest' } })
    }))
    assert.equal(await deniedBridge(), null)
    ctx.cleanup()
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('companion registers authenticated RPCs through the current HostConnectionService API without an rpc property', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-dsh-register-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const registered = []
  const ctx = {
    connection: {
      authenticatedUrl: (value) => value,
      register(context, channel, handler) {
        assert.equal(context, ctx)
        registered.push({ channel, handler })
        return () => {}
      }
    },
    webServer: { getOrigin: () => 'http://127.0.0.1:34568' },
    effect: (register) => register(),
    get: () => undefined,
  }
  try {
    apply(ctx)
    assert.deepEqual(registered.map(({ channel }) => channel), [
      '/tether-updates', '/tether-identity', '/tether-dsh-account-status', '/tether-dsh-workspace',
    ])
    assert.ok(registered.every(({ handler }) => typeof handler === 'function'))
    assert.throws(() => internals.registerRpc({}, ctx, '/missing', () => {}), /requires the DSH connection RPC registration API/)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('account bridge binds one official callback to the current owner attempt', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-dsh-account-'))
  const oldHome = process.env.DSH_HOME
  const oldFetch = globalThis.fetch
  process.env.DSH_HOME = home
  const ctx = context('http://127.0.0.1:34568')
  let attempt
  let forwarded = 0
  ctx.accountController = {
    getState: async () => ({ status: attempt?.phase === 'succeeded' ? 'credential-stored' : 'signed-out', attempt }),
    async startSignIn(_client, origin) {
      assert.equal(origin, 'http://127.0.0.1:45678')
      attempt = { id: 'native-attempt', phase: 'waiting-browser', authorizeUrl: 'safe-test-value' }
      return this.getState()
    },
    async cancelSignIn(id) {
      assert.equal(id, 'native-attempt')
      attempt = undefined
    },
  }
  globalThis.fetch = async (url, options) => {
    forwarded += 1
    assert.equal(url.origin, 'http://127.0.0.1:34568')
    assert.equal(url.pathname, '/oauth/callback')
    assert.equal(url.searchParams.get('code'), 'test-code')
    assert.equal(options.redirect, 'manual')
    if (url.searchParams.get('state') !== 'valid-state') return { status: 400 }
    attempt.phase = 'succeeded'
    return { status: 302 }
  }
  try {
    apply(ctx)
    const token = JSON.parse(fs.readFileSync(path.join(home, 'storages', 'tether', 'native-surface.json'))).instance_token
    const handler = ctx.handlers.get('/tether-dsh-account-status')
    const args = { request_id: 'c'.repeat(32), callback_origin: 'http://127.0.0.1:45678', instance_token: token }
    const owner = { principal: { kind: 'owner' } }
    assert.equal((await handler('start', args, null, {})).error.code, 'forbidden')
    assert.equal((await handler('start', { ...args, instance_token: 'wrong' }, null, owner)).error.code, 'host_changed')
    assert.equal((await handler('start', args, null, owner)).value.phase, 'waiting-browser')
    const callback = { ...args, code: 'test-code', state: 'invalid-state' }
    assert.equal((await handler('callback', { ...callback, request_id: 'd'.repeat(32) }, null, owner)).error.code, 'account_cancelled')
    assert.equal((await handler('callback', callback, null, owner)).value.callback_rejected, true)
    assert.equal((await handler('callback', { ...callback, state: 'valid-state' }, null, owner)).value.phase, 'succeeded')
    assert.equal((await handler('callback', callback, null, owner)).error.code, 'account_cancelled')
    assert.equal(forwarded, 2)
  } finally {
    ctx.cleanup()
    globalThis.fetch = oldFetch
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('owner attaches one existing DSH ID through the workspace SDK', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-dsh-attach-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const ctx = context('http://127.0.0.1:3080')
  const canonical = fs.realpathSync.native(home)
  const original = { id: 'original', cwd: canonical }
  const workspace = {
    id: 'native-workspace', path: canonical, sessionIds: [],
    async attachSession(id) {
      assert.equal(id, original.id)
      if (!this.sessionIds.includes(id)) this.sessionIds.push(id)
    },
  }
  const unrelated = { id: 'other-workspace', path: path.join(canonical, 'other'), sessionIds: [] }
  const registry = {
    archivedSessionIds: [],
    get: (id) => registry.list().find((item) => item.id === id),
    list: () => [workspace, unrelated],
  }
  let events = [{ type: 'turn/start' }]
  const sessionQuery = {
    async readSession(id) {
      assert.equal(id, original.id)
      return { session: original, events }
    },
  }
  ctx.get = (key) => ({ workspaceRegistry: registry, sessionQuery })[key]
  try {
    apply(ctx)
    const invoke = (workspaceId, kind = 'owner', action = 'attach', options = {}) => ctx.handlers.get('/tether-dsh-workspace')(
      action, { workspaceId, sessionId: original.id, ...options }, null, { principal: { kind } })
    assert.equal((await invoke(workspace.id, 'guest')).error.code, 'forbidden')
    assert.equal((await invoke(unrelated.id)).error.code, 'forbidden')
    assert.deepEqual(await invoke(workspace.id, 'owner', 'inspect'), {
      ok: true, value: { sessionId: original.id, workspaceId: workspace.id, delegationDepth: 0 },
    })
    original.delegationDepth = 1
    for (const action of ['inspect', 'attach']) {
      assert.equal((await invoke(workspace.id, 'owner', action)).error.code, 'session/not-eligible')
    }
    delete original.delegationDepth
    assert.deepEqual(workspace.sessionIds, [])
    const receipt = { ok: true, value: { sessionId: original.id, workspaceId: workspace.id } }
    assert.deepEqual(await invoke(workspace.id), receipt)
    assert.deepEqual(await invoke(workspace.id), receipt)
    assert.deepEqual(workspace.sessionIds, [original.id])
    registry.archivedSessionIds.push(original.id)
    assert.equal((await invoke(workspace.id)).error.code, 'session/not-eligible')
    assert.equal((await invoke(workspace.id, 'owner', 'attach', { allowDraft: true })).error.code, 'session/not-eligible')
    registry.archivedSessionIds.length = 0
    events = [{ type: 'session/title' }]
    assert.equal((await invoke(workspace.id)).error.code, 'session/not-eligible')
    assert.equal((await invoke(unrelated.id, 'owner', 'attach', { allowDraft: true })).error.code, 'forbidden')
    assert.equal((await invoke(workspace.id, 'guest', 'attach', { allowDraft: true })).error.code, 'forbidden')
    assert.deepEqual(await invoke(workspace.id, 'owner', 'attach', { allowDraft: true }), receipt)
  } finally {
    ctx.cleanup()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('owner previews, applies and restores only a native workspace path', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-dsh-repair-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const ctx = context('http://127.0.0.1:3080')
  const file = path.join(home, 'storages', 'workspace.json')
  const alias = path.join(home, 'alias')
  const target = path.join(home, 'actual')
  const workspaceId = 'original-workspace'
  fs.mkdirSync(target)
  fs.symlinkSync(target, alias, 'junction')
  const canonical = fs.realpathSync.native(target)
  let current = { path: alias, title: 'project', sessionIds: ['b', 'a'], createdAt: '1', updatedAt: '2' }
  const original = { unit: { name: 'workspace', version: 2 },
    global: { workspaceIds: [workspaceId], archivedSessionIds: ['a'], extension: { keep: true } },
    tables: { workspaces: { [workspaceId]: { ...current, future: { keep: [1, 2] } } } } }
  const save = (value) => fs.writeFileSync(file, JSON.stringify(value))
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const { future, ...known } = original.tables.workspaces[workspaceId]
  current = known
  let writes = 0
  let driftInSlot = false
  let unexpectedWrite = false
  const table = {
    get(id) { assert.equal(id, workspaceId); return current },
    async update(id, update) {
      assert.equal(id, workspaceId)
      if (driftInSlot) save({ ...read(), global: { ...original.global, concurrent: true } })
      const next = update(current)
      const doc = read()
      doc.tables.workspaces[id] = next
      if (unexpectedWrite) doc.global.extra = true
      save(doc)
      const { future: _extension, ...known } = next
      current = known
      writes++
    },
  }
  ctx.get = (key) => key === 'storageDomain' ? { get(domain) {
    assert.equal(domain, 'workspace')
    return { table(name) { assert.equal(name, 'workspaces'); return table } }
  } } : undefined
  try {
    apply(ctx)
    save(original)
    const invoke = (action, entry, kind = 'owner') => ctx.handlers.get('/tether-dsh-workspace')(
      action, entry, null, { principal: { kind } })
    const entry = { workspaceId, oldPath: alias, targetPath: canonical, requiredMembers: ['a'] }
    assert.equal((await invoke('path-preview', entry, 'guest')).error.code, 'forbidden')
    assert.equal((await invoke('path-preview', { ...entry, requiredMembers: ['other'] })).ok, false)
    save({ ...original, tables: { ...original.tables, foreign: {} } })
    assert.equal((await invoke('path-preview', entry)).ok, false)
    save({ ...original, unit: { ...original.unit, foreign: true } })
    assert.equal((await invoke('path-preview', entry)).ok, false)
    save({ ...original, tables: { workspaces: { ...original.tables.workspaces, duplicate: { path: canonical } } } })
    assert.equal((await invoke('path-preview', entry)).ok, false)
    save(original)
    const preview = (await invoke('path-preview', entry)).value
    assert.deepEqual(preview.sessionIds, ['b', 'a'])
    assert.equal(writes, 0)
    assert.equal((await invoke('path-apply', { ...entry, ...preview, hostBinding: 'other' })).ok, false)
    assert.equal((await invoke('path-apply', { ...entry, ...preview, sessionIds: ['a', 'b'] })).ok, false)
    driftInSlot = true
    assert.equal((await invoke('path-apply', { ...entry, ...preview })).ok, false)
    assert.equal(writes, 0)
    driftInSlot = false
    save(original)
    const result = (await invoke('path-apply', { ...entry, ...preview })).value
    assert.equal(result.state, 'updated')
    const after = structuredClone(original)
    after.tables.workspaces[workspaceId].path = canonical
    assert.deepEqual(read(), after)
    const ready = (await invoke('path-preview', entry)).value
    assert.equal(ready.state, 'already')
    assert.equal(ready.sha256, result.afterSha256)
    assert.equal((await invoke('path-apply', { ...entry, ...ready })).value.state, 'already')
    assert.equal(writes, 1)
    assert.equal((await invoke('path-restore', { ...entry, ...ready, targetPath: alias })).value.state, 'updated')
    assert.deepEqual(read(), original)
    unexpectedWrite = true
    const retry = (await invoke('path-preview', entry)).value
    assert.equal((await invoke('path-apply', { ...entry, ...retry })).error.code, 'workspace/path-verify-failed')
  } finally {
    ctx.cleanup()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})
