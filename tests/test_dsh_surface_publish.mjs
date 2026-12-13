import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply, inject, internals } from '../packages/tether-dsh-surface/lib/index.js'

test('surface only hard-injects webServer and connection so account service renames never block activation', () => {
  assert.deepEqual(inject, ['webServer', 'connection'])
})

test('DSH 0.3 publishes only its local browser entry once the profile loader settles', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-surface-030-'))
  const previousHome = process.env.DSH_HOME
  const origin = 'http://127.0.0.1:34567'
  const webServer = { getOrigin: () => origin }
  const routes = []
  const dispose = []
  const entry = new URL(origin)
  entry.searchParams.set('token', crypto.randomUUID())
  const ctx = {
    connection: { rpc: { handle(route) { routes.push(route); return () => {} } } },
    webServer,
    effect(fn) { dispose.push(fn()) },
    get: name => name === 'loader' ? { await: () => Promise.resolve() } : undefined,
    emit(server, name, base, entries) {
      assert.equal(server, webServer)
      assert.equal(name, 'webserver/entry-url')
      assert.equal(base, origin)
      entries.push({ open: true, url: entry.href.replace('34567', '34568') },
        { open: true, url: base }, { open: true, url: entry.href })
    },
  }
  try {
    process.env.DSH_HOME = home
    apply(ctx)
    assert.ok(routes.includes('/tether-dsh-workspace'))
    assert.equal(fs.existsSync(internals.descriptorPath()), false)
    await Promise.resolve()
    const descriptor = JSON.parse(fs.readFileSync(internals.descriptorPath(), 'utf8'))
    assert.ok(descriptor.authenticated_url === entry.href)
    dispose.splice(0).reverse().forEach(close => close?.())
    assert.equal(fs.existsSync(internals.descriptorPath()), false)
    assert.throws(() => apply({ ...ctx, get: () => undefined, emit(server, name, base, entries) {
      entries.push({ open: true, url: entry.href.replace('34567', '34568') })
    } }), /^Error: DSH did not provide an authenticated local workspace entry$/)
    assert.equal(fs.existsSync(internals.descriptorPath()), false)
  } finally {
    dispose.reverse().forEach(close => close?.())
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('surface publishes its descriptor with the current connection API and resolves the host profile', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-surface-'))
  const profile = path.join(home, 'profiles', 'desktop')
  fs.mkdirSync(profile, { recursive: true })
  const previousHome = process.env.DSH_HOME
  const previousArgv = process.argv
  const registered = []
  process.env.DSH_HOME = home
  process.argv = [...previousArgv, profile]
  const identityDir = path.join(home, 'storages', 'tether')
  fs.mkdirSync(identityDir, { recursive: true })
  fs.writeFileSync(path.join(identityDir, `node-identity-${process.pid}.json`), JSON.stringify({
    version: 1, pid: process.pid, device_id: 'DESKTOP-LOCAL', updated_at: Date.now()
  }))
  let cleanup
  try {
    const ctx = {
      connection: {
        authenticatedUrl: (origin) => origin + '/?token=fixture',
        register(_owner, channel, handler) { registered.push({ channel, handler }); assert.equal(typeof handler, 'function'); return () => {} }
      },
      webServer: { getOrigin: () => 'http://127.0.0.1:34567' },
      accountController: { getState: async () => ({ status: 'credential-stored', links: {}, attempt: { phase: 'succeeded' } }) },
      effect: (fn) => { cleanup = fn() },
      get: () => undefined,
    }
    apply(ctx)
    assert.deepEqual(registered.map(item => item.channel), [
      '/tether-updates', '/tether-identity', '/tether-dsh-account-status', '/tether-dsh-workspace'
    ])
    const identity = registered.find(item => item.channel === '/tether-identity').handler
    assert.deepEqual(identity('get', {}, undefined, { principal: { kind: 'user' } }).error.code, 'forbidden')
    assert.deepEqual(identity('get', {}, undefined, { principal: { kind: 'owner' } }).value, { device_id: 'DESKTOP-LOCAL' })
    const account = registered.find(item => item.channel === '/tether-dsh-account-status').handler
    assert.equal((await account('get', {}, undefined, { principal: { kind: 'user' } })).error.code, 'forbidden')
    assert.deepEqual((await account('get', {}, undefined, { principal: { kind: 'owner' } })).value, {
      state: 'logged_in', reason: 'credential-stored', attempt_phase: 'succeeded', error_code: null
    })
    const descriptor = JSON.parse(fs.readFileSync(internals.descriptorPath(), 'utf8'))
    assert.equal(descriptor.version, 1)
    assert.equal(descriptor.pid, process.pid)
    assert.match(descriptor.instance_token, /^[0-9a-f]{32}$/)
    assert.ok(Number.isFinite(descriptor.pid_started_at) && descriptor.pid_started_at <= Date.now())
    assert.equal(descriptor.profile, 'desktop')
    assert.equal(descriptor.origin, 'http://127.0.0.1:34567')
    assert.equal(descriptor.authenticated_url, 'http://127.0.0.1:34567/?token=fixture')
    const manifest = JSON.parse(fs.readFileSync(new URL('../packages/tether-dsh-surface/package.json', import.meta.url), 'utf8'))
    assert.equal(descriptor.plugin_version, manifest.version)
    assert.equal(descriptor.hot_reload, true)
    cleanup()
    assert.equal(fs.existsSync(internals.descriptorPath()), false)
  } finally {
    process.argv = previousArgv
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('surface publishes descriptor without any account service and binds 0.2.2 deepseekAccount dynamically', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-surface-022-'))
  const profile = path.join(home, 'profiles', 'desktop')
  fs.mkdirSync(profile, { recursive: true })
  const previousHome = process.env.DSH_HOME
  const previousArgv = process.argv
  const registered = []
  const injectors = new Map()
  process.env.DSH_HOME = home
  process.argv = [...previousArgv, profile]
  let cleanup
  try {
    const ctx = {
      connection: {
        authenticatedUrl: (origin) => origin + '/?token=fixture',
        register(_owner, channel, handler) { registered.push({ channel, handler }); return () => {} }
      },
      webServer: { getOrigin: () => 'http://127.0.0.1:34568' },
      inject(deps, callback) {
        if (deps.length === 1) injectors.set(deps[0], callback)
      },
      effect: (fn) => { cleanup = fn() },
      get: () => undefined,
    }
    apply(ctx)

    // Descriptor must exist immediately even before any account service arrives.
    const descriptor = JSON.parse(fs.readFileSync(internals.descriptorPath(), 'utf8'))
    assert.equal(descriptor.origin, 'http://127.0.0.1:34568')

    const account = registered.find(item => item.channel === '/tether-dsh-account-status').handler
    const missing = await account('get', {}, undefined, { principal: { kind: 'owner' } })
    assert.deepEqual(missing, {
      ok: true,
      value: { state: 'unknown', reason: 'account_status_unavailable', error_code: 'unavailable' }
    })
    const unavailableLogin = await account('start', {
      instance_token: descriptor.instance_token,
      request_id: 'a'.repeat(32),
      callback_origin: 'http://127.0.0.1:45678',
    }, undefined, { principal: { kind: 'owner' } })
    assert.equal(unavailableLogin.ok, false)
    assert.equal(unavailableLogin.error.code, 'account_login_unavailable')

    // Simulate DSH 0.2.2-rc.5 providing deepseekAccount after tether-dsh-surface activated.
    let stateCallCount = 0
    const deepseekAccount = {
      getState: async () => {
        stateCallCount += 1
        return { status: 'credential-stored', links: {}, attempt: null }
      },
      getProfile: async () => ({ status: 'ready', user: { id: 'u1' } }),
      startSignIn: async () => ({ attempt: { id: 'att-1', phase: 'waiting-browser', authorizeUrl: 'https://example.test/auth' } }),
      cancelSignIn: async () => {},
    }
    const bindDeepseek = injectors.get('deepseekAccount')
    assert.equal(typeof bindDeepseek, 'function')
    bindDeepseek({ deepseekAccount, effect: () => {} })

    const ready = await account('get', {}, undefined, { principal: { kind: 'owner' } })
    assert.deepEqual(ready, {
      ok: true,
      value: { state: 'logged_in', reason: 'profile_confirmed', attempt_phase: null, error_code: null }
    })
    assert.equal(stateCallCount, 1)

    const started = await account('start', {
      instance_token: descriptor.instance_token,
      request_id: 'b'.repeat(32),
      callback_origin: 'http://127.0.0.1:45678',
    }, undefined, { principal: { kind: 'owner' } })
    assert.equal(started.ok, false)
    assert.equal(started.error.code, 'account_login_busy')

    cleanup()
    assert.equal(fs.existsSync(internals.descriptorPath()), false)
  } finally {
    process.argv = previousArgv
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    fs.rmSync(home, { recursive: true, force: true })
  }
})
