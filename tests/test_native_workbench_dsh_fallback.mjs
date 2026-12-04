import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { SocksClient } = require('../apps/tether-app/node_modules/socks')
const { createNativeWorkbench } = require('../apps/tether-app/native-workbench.js')

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function fixture({ serviceId = 'dsh', dialError = new Error('connect ECONNREFUSED 10.224.0.2:52000'),
  openStatus = 200, badCa = false, beforeBootstrap = async () => {}, documentStatus = null } = {}) {
  const requests = []
  const sessions = []
  const ca = 'test CA'
  const fingerprint = crypto.createHash('sha256').update(ca).digest('hex')
  const descriptor = {
    protocol: 1, target_id: 'target-1', id: serviceId, state: 'ready', transport: 'caddy-easytier',
    endpoint: 'https://10.224.0.2:52000/', network_id: 'network-1', grant_id: 'grant-1',
    lease_expires_at: Date.now() / 1000 + 120,
    bootstrap: { method: 'POST', url: 'https://10.224.0.2:52000/__tether/bootstrap',
      ticket: 'one-time', expires_at: Date.now() / 1000 + 60 },
    tls: { root_ca_pem: ca, root_ca_sha256: badCa ? '0'.repeat(64) : fingerprint,
      epoch: fingerprint.slice(0, 16) }
  }
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname
    requests.push({ path, method: options.method })
    if (path.endsWith('/fs/service_catalog')) return response(200, {
      protocol: 1, target_id: 'target-1', services: [{ id: serviceId, state: 'ready' }]
    })
    if (path.endsWith('/fs/service_open')) return response(openStatus, openStatus === 200
      ? descriptor : { detail: { code: 'forbidden' } })
    if (path.endsWith('/fs/service_revoke')) return response(204, null)
    if (path.endsWith('/dsh/surface')) return response(200, {
      available: true, url: 'https://g24001.controller.test/tether-connect?ticket=surface-one'
    })
    throw new Error('unexpected request: ' + path)
  }
  const getServiceSession = () => {
    const session = {
      setProxy: async () => {}, closeAllConnections: async () => {},
      clearStorageData: async () => {}, clearCache: async () => {},
      fetch: async () => { throw new Error('private bootstrap must not run after failed dial') },
      cookies: { get: async () => [{ name: '__Host-tether_test', httpOnly: true, secure: true,
        path: '/', domain: 'g24001.controller.test' }] }
    }
    sessions.push(session)
    return session
  }
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://controller.test', loginSession: { fetch: fetcher }, getServiceSession,
    createBootstrapContents: () => {
      let url = ''
      let navigate
      return { contents: { session: sessions.at(-1), loadURL: async () => {
        await beforeBootstrap()
        url = 'https://g24001.controller.test/?tether_native=1'
        if (documentStatus !== null) {
          navigate({}, url, documentStatus)
          return new Promise(() => {}) // subresources never finish
        }
      }, getURL: () => url, on: (name, fn) => { if (name === 'did-navigate') navigate = fn }, stop: () => {} },
      destroy: () => {} }
    },
    getActorId: async () => 'owner-1', getLocalDeviceId: async () => 'local-1',
    getSourceRoute: async () => ({ protocol: 1, state: 'ready', device_id: 'local-1',
      network_id: 'network-1', socks_proxy: { host: '127.0.0.1', port: 41000 } })
  })
  return { workbench, requests, sessions, dialError }
}

test('DSH gateway validates the committed page without waiting for hidden subresources', async () => {
  const ready = fixture({ documentStatus: 200 })
  const opened = await ready.workbench.openDshSurface('target-1')
  assert.equal(opened.endpoint, 'https://g24001.controller.test/?tether_native=1')
  const failed = fixture({ documentStatus: 503 })
  await assert.rejects(failed.workbench.openDshSurface('target-1'))
})

test('DSH uses a new authorized Surface session only after an unreachable private dial', async () => {
  const original = SocksClient.createConnection
  const state = fixture()
  SocksClient.createConnection = async () => { throw state.dialError }
  try {
    const opened = await state.workbench.open('target-1', 'dsh')
    assert.equal(opened.serviceId, 'dsh')
    assert.equal(opened.endpoint, 'https://g24001.controller.test/?tether_native=1')
    assert.equal(state.requests.filter((item) => item.path.endsWith('/dsh/surface')).length, 1)
    assert.equal(state.requests.filter((item) => item.path.endsWith('/fs/service_revoke')).length, 1)
    assert.equal(state.sessions.length, 2, 'the Surface uses a fresh isolated session')
    const guest = { session: state.sessions[1], getURL: () => opened.endpoint }
    assert.equal(state.workbench.guestPolicy(guest).serviceId, 'dsh-native')
    assert.equal(state.workbench.allowGuest(opened.partition, opened.endpoint), true)
    const normal = await state.workbench.openDshSurface('target-1')
    assert.notEqual(normal.partition, opened.partition, 'the explicit gateway and the mesh fallback alias own separate sessions')
    await state.workbench.close('target-1', 'dsh', opened.grantId)
    assert.equal(state.workbench.allowGuest(normal.partition, normal.endpoint), true)
    await state.workbench.close('target-1', 'dsh-native', normal.grantId)
  } finally {
    SocksClient.createConnection = original
  }
})

test('overlapping native DSH opens share one gateway request and one bootstrap result', async () => {
  let started
  const didStart = new Promise((resolve) => { started = resolve })
  let finish
  const mayFinish = new Promise((resolve) => { finish = resolve })
  const state = fixture({ beforeBootstrap: () => { started(); return mayFinish } })
  const first = state.workbench.openDshSurface('target-1')
  await didStart
  const second = state.workbench.openDshSurface('target-1')
  await new Promise(setImmediate)
  assert.equal(state.requests.filter((item) => item.path.endsWith('/dsh/surface')).length, 1)
  assert.equal(state.sessions.length, 1)
  finish()
  const [opened, coalesced] = await Promise.all([first, second])
  assert.equal(opened, coalesced)
  assert.equal(state.workbench.allowGuest(opened.partition, opened.endpoint), true)
  await state.workbench.close('target-1', 'dsh-native', opened.grantId)
})

test('DSH authorization and certificate metadata failures do not request Surface', async () => {
  for (const options of [{ openStatus: 403 }, { badCa: true }]) {
    const state = fixture(options)
    await assert.rejects(state.workbench.open('target-1', 'dsh'))
    assert.equal(state.requests.some((item) => item.path.endsWith('/dsh/surface')), false)
  }
})

test('another service never uses DSH Surface when its private dial fails', async () => {
  const original = SocksClient.createConnection
  const state = fixture({ serviceId: 'herdr' })
  SocksClient.createConnection = async () => { throw state.dialError }
  try {
    await assert.rejects(state.workbench.open('target-1', 'herdr'))
    assert.equal(state.requests.some((item) => item.path.endsWith('/dsh/surface')), false)
  } finally {
    SocksClient.createConnection = original
  }
})

test('SOCKS authentication failure does not downgrade a DSH session', async () => {
  const original = SocksClient.createConnection
  const state = fixture({ dialError: new Error('Socks5 Authentication failed') })
  SocksClient.createConnection = async () => { throw state.dialError }
  try {
    await assert.rejects(state.workbench.open('target-1', 'dsh'))
    assert.equal(state.requests.some((item) => item.path.endsWith('/dsh/surface')), false)
  } finally {
    SocksClient.createConnection = original
  }
})

test('a SOCKS5 unreachable response is an eligible private dial failure', async () => {
  const original = SocksClient.createConnection
  const state = fixture({ dialError: new Error('Socks5 proxy rejected connection - HostUnreachable') })
  SocksClient.createConnection = async () => { throw state.dialError }
  try {
    const opened = await state.workbench.open('target-1', 'dsh')
    assert.equal(opened.serviceId, 'dsh')
    assert.equal(state.requests.some((item) => item.path.endsWith('/dsh/surface')), true)
    await state.workbench.close('target-1', 'dsh', opened.grantId)
  } finally {
    SocksClient.createConnection = original
  }
})

function modernFixture({ beforeGateway = async () => {} } = {}) {
  const requests = []
  const sessions = new Map()
  let meshFilter
  const session = {
    setProxy: async () => {}, closeAllConnections: async () => {},
    clearStorageData: async () => {}, clearCache: async () => {},
    setCertificateVerifyProc: () => {},
    webRequest: { onBeforeRequest: (_filter, listener) => { meshFilter = listener } },
    cookies: { get: async () => [] },
    fetch: async (url) => {
      const path = new URL(url).pathname
      requests.push({ path, method: 'POST' })
      return { ok: true, status: 204, json: async () => ({}) }
    }
  }
  const ca = 'test CA'
  const fingerprint = crypto.createHash('sha256').update(ca).digest('hex')
  const descriptor = {
    protocol: 1, target_id: 'target-1', id: 'dsh', state: 'ready', transport: 'caddy-easytier',
    endpoint: 'https://10.224.0.2:52000/', network_id: 'network-1', grant_id: 'grant-1',
    lease_expires_at: Date.now() / 1000 + 6 * 60,
    bootstrap: { method: 'POST', url: 'https://10.224.0.2:52000/__tether/bootstrap',
      ticket: 'one-time', expires_at: Date.now() / 1000 + 60 },
    tls: { root_ca_pem: ca, root_ca_sha256: fingerprint, epoch: fingerprint.slice(0, 16) }
  }
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname
    requests.push({ path, method: options.method, body: options.body })
    if (path.endsWith('/fs/service_catalog')) return response(200, {
      protocol: 1, target_id: 'target-1', services: [{ id: 'dsh', state: 'ready' }]
    })
    if (path.endsWith('/fs/service_open')) return response(200, descriptor)
    if (path.endsWith('/fs/service_renew')) return response(200, {
      grant_id: 'grant-1', state: 'ready', lease_expires_at: Date.now() / 1000 + 3600
    })
    if (path.endsWith('/fs/service_revoke') || path.endsWith('/fs/service_close')) return response(204, null)
    if (path.endsWith('/dsh/surface')) return response(200, {
      available: true, url: 'https://g24001.controller.test/tether-connect?ticket=fixture'
    })
    throw new Error('unexpected request: ' + path)
  }
  const gatewaySession = { setProxy: async () => {}, closeAllConnections: async () => {}, cookies: {
    get: async () => [{ name: '__Host-tether_fixture', httpOnly: true, secure: true, path: '/', domain: 'g24001.controller.test' }]
  } }
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://controller.test', loginSession: { fetch: fetcher },
    getServiceSession: (partition) => {
      if (!sessions.has(partition)) sessions.set(partition, sessions.size === 0 ? session : gatewaySession)
      return sessions.get(partition)
    },
    createBootstrapContents: (partition) => {
      let url = ''
      return { contents: { session: sessions.get(partition), getURL: () => url, on() {}, stop() {}, loadURL: async (ticket) => {
        await beforeGateway()
        if (sessions.get(partition) === session) meshFilter?.({ url: ticket }, ({ cancel }) => {
          if (cancel) throw new Error('mesh filter blocked the gateway')
        })
        url = 'https://g24001.controller.test/?tether_native=1'
      } }, destroy() {} }
    },
    getActorId: async () => 'owner-1', getLocalDeviceId: async () => 'local-1',
    getSourceRoute: async () => ({ protocol: 1, state: 'ready', device_id: 'local-1',
      network_id: 'network-1', socks_proxy: { host: '127.0.0.1', port: 41000 } })
  })
  return { workbench, requests, session }
}

function withFakePrivateTls(callback) {
  const original = SocksClient.createConnection
  const tls = require('node:tls')
  const originalConnect = tls.connect
  SocksClient.createConnection = async () => ({ socket: { destroy() {}, end() {}, on() {} } })
  tls.connect = () => {
    const listeners = {}
    return {
      setTimeout() {}, end() {}, destroy() {},
      once(event, listener) {
        if (event === 'secureConnect') setImmediate(() => listener())
        else listeners[event] = listener
        return this
      },
      getPeerCertificate() { return { raw: Buffer.from('leaf-cert') } }
    }
  }
  return Promise.resolve().then(callback).finally(() => {
    SocksClient.createConnection = original
    tls.connect = originalConnect
  })
}

test('a freshly attached webview on about:blank stays bound to its native mesh grant', async () => {
  await withFakePrivateTls(async () => {
    const state = modernFixture()
    const opened = await state.workbench.open('target-1', 'dsh')
    assert.equal(opened.serviceId, 'dsh')
    for (const guestUrl of ['', 'about:blank']) {
      const guest = { session: state.session, getURL: () => guestUrl }
      assert.equal(state.workbench.guestPolicy(guest).managed, true, 'pre-navigation guest must attach')
    }
    const navigated = { session: state.session, getURL: () => 'https://10.224.0.2:52000/chat' }
    assert.equal(state.workbench.guestPolicy(navigated).serviceId, 'dsh')
    const foreign = { session: state.session, getURL: () => 'https://evil.example/' }
    assert.throws(() => state.workbench.guestPolicy(foreign), /guest 与活动授权不匹配/)
    await state.workbench.close('target-1', 'dsh', opened.grantId)
  })
})

test('a mesh origin filter does not block a gateway on the same device', async () => {
  await withFakePrivateTls(async () => {
    let attempts = 0
    const state = modernFixture({ beforeGateway: async () => {
      if (++attempts === 1) throw new Error('temporary gateway failure')
    } })
    const mesh = await state.workbench.open('target-1', 'dsh')
    await assert.rejects(state.workbench.openDshSurface('target-1'), /票据兑换失败/)
    assert.equal(state.workbench.guestPolicy({ session: state.session, getURL: () => mesh.endpoint }).serviceId, 'dsh')
    const gateway = await state.workbench.openDshSurface('target-1')
    assert.notEqual(gateway.partition, mesh.partition)
    assert.equal(state.workbench.guestPolicy({ session: state.session, getURL: () => mesh.endpoint }).serviceId, 'dsh')
    assert.equal(state.workbench.allowGuest(gateway.partition, mesh.endpoint), false)
    await state.workbench.close('target-1', 'dsh', mesh.grantId)
    assert.equal(state.workbench.allowGuest(gateway.partition, gateway.endpoint), true)
    await state.workbench.close('target-1', 'dsh-native', gateway.grantId)
  })
})

test('a hidden surface keeps its view heartbeat and renews the lease before expiry', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  await withFakePrivateTls(async () => {
    const state = modernFixture()
    const opened = await state.workbench.open('target-1', 'dsh')
    await state.workbench.view('target-1', 'dsh', false)
    const before = state.requests.filter((item) => item.path === '/__tether/view').length
    t.mock.timers.tick(60000)
    await new Promise((resolve) => setImmediate(resolve))
    const after = state.requests.filter((item) => item.path === '/__tether/view').length
    assert.ok(after > before, 'hidden view must still ping /__tether/view')
    assert.ok(state.requests.some((item) => item.path.endsWith('/fs/service_renew')),
      'lease inside the renewal window must be extended')
    await state.workbench.close('target-1', 'dsh', opened.grantId)
  })
})

test('the Hub DSH surface reuses one stable partition per actor, target, and generation', async () => {
  const original = SocksClient.createConnection
  SocksClient.createConnection = async () => { throw new Error('connect ECONNREFUSED 10.224.0.2:52000') }
  try {
    const state = fixture()
    const first = await state.workbench.open('target-1', 'dsh')
    assert.match(first.partition, /^persist:tether-wb-[a-f0-9]{40}$/)
    await state.workbench.close('target-1', 'dsh', first.grantId)
    const second = await state.workbench.open('target-1', 'dsh')
    assert.equal(second.partition, first.partition, 'reopen must not mint a random partition')
    await state.workbench.close('target-1', 'dsh', second.grantId)
  } finally {
    SocksClient.createConnection = original
  }
})

function localDshFixture({ getActorId = async () => 'owner-1', accountFetch } = {}) {
  const requests = []
  const sessionCalls = { cleared: 0, closed: 0 }
  const origin = 'http://127.0.0.1:50669'
  const token = 'a'.repeat(43)
  const descriptor = {
    available: true, url: `${origin}/?token=${token}`,
    pid: 9400, profile: 'desktop', updated_at: Date.now() / 1000
  }
  const session = {
    setProxy: async () => {}, closeAllConnections: async () => { sessionCalls.closed += 1 },
    clearStorageData: async () => { sessionCalls.cleared += 1 },
    cookies: { get: async () => [{ name: 'dsh-auth-test', value: 'redacted-cookie', domain: '127.0.0.1', path: '/' }] }
  }
  const localApiSession = {
    fetch: async (url, options = {}) => {
      const path = new URL(url).pathname
      requests.push({ path, method: options.method || 'GET', host: new URL(url).host })
      if (path === '/api/devices/local-1/dsh/surface') return response(200, descriptor)
      throw new Error('unexpected local request: ' + path)
    }
  }
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://controller.test',
    loginSession: { fetch: accountFetch || (async () => { throw new Error('local DSH bootstrap must not use Hub loginSession') }) },
    getServiceSession: () => session,
    createBootstrapContents: () => {
      throw new Error('local DSH must let the guest consume authenticated_url')
    },
    getActorId,
    getLocalDeviceId: async () => 'local-1',
    getSourceRoute: async () => { throw new Error('local DSH bootstrap must not request a mesh route') },
    getLocalNodeApiBase: () => 'http://127.0.0.1:18894',
    localApiSession
  })
  return { workbench, requests, sessionCalls }
}

test('DSH login cancelled during actor lookup never starts a target challenge', async () => {
  let blocked = false, release
  let calls = 0
  const { workbench } = localDshFixture({
    getActorId: () => blocked ? new Promise((done) => { release = done }) : 'owner-1',
    accountFetch: async () => { calls++; throw new Error('unexpected target call') },
  })
  const { grantId } = await workbench.openDshSurface('local-1')
  blocked = true
  const login = workbench.startDshAccountLogin('local-1', grantId, null, () => { calls++ })
  workbench.cancelDshAccountLogin(grantId)
  assert.deepEqual(await login, { ok: false, code: 'account_cancelled' })
  release('owner-1')
  await new Promise(setImmediate)
  assert.equal(calls, 0)
})

test('DSH status requires a current grant and matching target receipt', async () => {
  let calls = 0
  const { workbench } = localDshFixture({ accountFetch: async () => {
    calls++
    return response(200, { device_id: 'local-1', state: 'logged_in', instance: { profile: 'web', pid: 44, port: 43000 } })
  } })
  const { grantId } = await workbench.openDshSurface('local-1')
  assert.equal((await workbench.accountStatus('local-1', null, 'unknown-grant')).state, 'unknown')
  assert.equal(calls, 0)
  assert.deepEqual(await workbench.accountStatus('local-1', null, grantId),
    { ok: true, state: 'unknown', reason: 'host_changed' })
  assert.equal(calls, 1)
})

test('DSH browser passes only the matching challenge state, once', async () => {
  const actions = []
  let origin
  const { workbench } = localDshFixture({ accountFetch: async (_url, options) => {
    const request = JSON.parse(options.body)
    actions.push(request.action)
    if (request.action === 'start') origin = request.callback_origin
    const phase = request.action === 'callback' ? 'succeeded' : 'waiting-browser'
    return response(200, { device_id: 'local-1', instance: request.instance, phase,
      authorize_url: 'https://platform.deepseek.com/dsh/authorize?state=fixture-state' })
  } })
  const { grantId } = await workbench.openDshSurface('local-1')
  let opened
  const browser = new Promise((done) => { opened = done })
  const result = workbench.startDshAccountLogin('local-1', grantId, null, () => opened(true))
  try {
    assert.equal(await Promise.race([browser, result]), true)
    const callback = origin + '/oauth/callback?code=fixture&state='
    const callbackStatus = (state) => new Promise((resolve, reject) => {
      const request = http.get(callback + state, { agent: false }, (response) => {
        response.resume()
        request.once('close', () => resolve(response.statusCode))
      })
      request.once('error', reject)
    })
    assert.equal(await callbackStatus('wrong'), 400)
    assert.deepEqual(actions, ['start', 'challenge'])
    assert.equal(await callbackStatus('fixture-state'), 200)
    assert.deepEqual(await result, { ok: true })
    assert.deepEqual(actions, ['start', 'challenge', 'callback'])
  } finally {
    workbench.cancelDshAccountLogin(grantId)
  }
})

test('opening a ready local DSH reads its surface only once', async () => {
  const state = localDshFixture()
  const opened = await state.workbench.open('local-1', 'dsh')
  assert.equal(opened.localDirect, true)
  assert.equal(state.requests.filter((item) => item.path.endsWith('/dsh/surface')).length, 1)
})

test('local DSH bootstrap hands authenticated_url to the workbench partition without Hub', async () => {
  const state = localDshFixture()
  const opened = await state.workbench.openDshSurface('local-1')
  assert.equal(opened.localDirect, true)
  assert.equal(opened.endpoint, 'http://127.0.0.1:50669/?token=' + 'a'.repeat(43))
  assert.equal(opened.nativeEndpoint, 'http://127.0.0.1:50669/?tether_native=1')
  assert.match(opened.partition, /^persist:tether-wb-[a-f0-9]{40}$/)
  assert.equal(state.requests.filter((item) => item.path === '/api/devices/local-1/dsh/surface').length, 1)
  assert.equal(state.workbench.allowGuest(opened.partition, opened.endpoint), true,
    'the guest must consume authenticated_url inside the target wb partition')
  assert.equal(state.workbench.allowGuest(opened.partition, opened.nativeEndpoint), true,
    'the 303 landing may re-enter the exact tether_native page in the same partition')
  assert.equal(state.workbench.allowGuest(opened.partition, 'http://127.0.0.1:50669/login'), true,
    'same-origin DSH login routes stay allowed in the local workbench partition')
  assert.equal(state.workbench.allowGuest(opened.partition, 'http://127.0.0.1:50669/tether-connect?ticket=x'), false)
  assert.equal(state.workbench.allowGuest(opened.partition, 'http://127.0.0.1:59999/'), false)

  const second = await state.workbench.openDshSurface('local-1')
  assert.equal(second.partition, opened.partition, 'local DSH uses the stable actor/target partition')

  await state.workbench.close('local-1', 'dsh-native', second.grantId)
  assert.equal(state.sessionCalls.cleared, 2, 'reopen and close clear gateway cookies on fallback mock session')
  assert.equal(state.sessionCalls.closed, 2)
})

test('DSH close removes only __Host-tether_ gateway cookies and preserves dsh-auth login cookies', async () => {
  const removed = []
  const cookieJar = [
    { name: '__Host-tether_gw', domain: '127.0.0.1', path: '/', secure: false, value: 'gw-1' },
    { name: 'dsh-auth-session', domain: '127.0.0.1', path: '/', secure: false, value: 'keep-me' }
  ]
  let fullCleared = 0
  const session = {
    cookies: {
      get: async () => [...cookieJar],
      remove: async (url, name) => { removed.push([url, name]) }
    },
    closeAllConnections: async () => {},
    setProxy: async () => {},
    clearStorageData: async () => { fullCleared += 1 }
  }
  const token = 'b'.repeat(43)
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://hub.example',
    loginSession: { fetch: async () => { throw new Error('must not call Hub') } },
    getServiceSession: () => session,
    createBootstrapContents: () => { throw new Error('unused') },
    getActorId: async () => 'owner-1',
    getLocalDeviceId: async () => 'local-1',
    getSourceRoute: async () => { throw new Error('unused') },
    getLocalNodeApiBase: () => 'http://127.0.0.1:18894',
    localApiSession: {
      fetch: async () => ({
        ok: true, status: 200,
        json: async () => ({
          available: true, origin: 'http://127.0.0.1:50669', pid: 9400, profile: 'desktop',
          authenticated_url: 'http://127.0.0.1:50669/?token=' + token
        })
      })
    }
  })
  const opened = await workbench.openDshSurface('local-1')
  await workbench.close('local-1', 'dsh-native', opened.grantId)
  assert.deepEqual(removed, [['http://127.0.0.1/', '__Host-tether_gw']], 'only gateway cookie is removed on close')
  assert.equal(fullCleared, 0, 'close must not wipe full storage or dsh-auth cookies')

  const reopened = await workbench.openDshSurface('local-1')
  assert.equal(reopened.partition, opened.partition, 'reopen reuses the exact same stable DSH partition')
  await workbench.clearActor('owner-1')
  assert.equal(fullCleared, 1, 'explicit logout via clearActor still wipes full partition storage')
})

test('local workbench open("dsh") starts stopped Windows desktop DSH via loopback without Hub', async () => {
  const calls = []
  let started = false
  const token = 'c'.repeat(43)
  const session = {
    setProxy: async () => {},
    closeAllConnections: async () => {},
    clearStorageData: async () => {},
    cookies: { get: async () => [], remove: async () => {} }
  }
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://controller.test',
    loginSession: { fetch: async () => { throw new Error('local DSH open must not call Hub') } },
    getServiceSession: () => session,
    createBootstrapContents: () => { throw new Error('unused') },
    getActorId: async () => 'owner-1',
    getLocalDeviceId: async () => 'local-1',
    getSourceRoute: async () => { throw new Error('local DSH open must not require mesh') },
    getLocalNodeApiBase: () => 'http://127.0.0.1:18894',
    localApiSession: {
      fetch: async (url, options = {}) => {
        const path = new URL(url).pathname
        calls.push({ path })
        if (path === '/api/devices/local-1/dsh/surface') {
          if (!started) return response(404, { available: false, reason: 'stopped' })
          return response(200, { available: true, url: `http://127.0.0.1:50669/?token=${token}`, pid: 4242, updated_at: Date.now() / 1000 })
        }
        if (path === '/api/devices/local-1/fs/dsh_status') return response(200, { installed: true, running: false })
        if (path === '/api/devices/local-1/fs/dsh_start') {
          started = true
          return response(200, { running: true, pid: 4242 })
        }
        throw new Error('unexpected local request: ' + path)
      }
    }
  })

  const opened = await workbench.open('local-1', 'dsh')
  assert.equal(opened.localDirect, true)
  assert.equal(opened.endpoint, `http://127.0.0.1:50669/?token=${token}`)
  assert.equal(calls.some((item) => item.path === '/api/devices/local-1/fs/dsh_start'), true, 'starts installed Windows desktop DSH')
})
