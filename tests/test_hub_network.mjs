import test from 'node:test'
import assert from 'node:assert/strict'
import { createHubNetwork, discoverSystemProxySync, parseWindowsProxyServer } from '../apps/tether-app/hub-network.js'

const hub = 'https://hub.example/api/state'
const proxyUrl = 'http://127.0.0.1:7890'

test('normalizes Windows proxy addresses and prefers the HTTPS destination rule', () => {
  assert.equal(parseWindowsProxyServer('127.0.0.1:7890'), proxyUrl)
  assert.equal(parseWindowsProxyServer('http=localhost:8080; https=127.0.0.1:7890'), proxyUrl)
  assert.equal(parseWindowsProxyServer('http=[::1]:7890'), 'http://[::1]:7890')
  assert.equal(parseWindowsProxyServer('https=https://proxy.example:8443'), 'https://proxy.example:8443')
  for (const invalid of ['', 'DIRECT; PROXY localhost:7890', 'localhost:99999',
    'http://user:password@localhost:7890', 'http://localhost:7890/path', 'ftp://localhost']) {
    assert.equal(parseWindowsProxyServer(invalid), '')
  }
})

test('discovers environment and enabled Windows registry proxies', () => {
  assert.equal(discoverSystemProxySync({ env: { https_proxy: proxyUrl }, platform: 'win32',
    execFileSync: () => assert.fail('environment already provides a proxy') }), proxyUrl)
  assert.equal(discoverSystemProxySync({ env: {}, platform: 'win32', execFileSync: () =>
    ' ProxyEnable REG_DWORD 0x1\r\n ProxyServer REG_SZ 127.0.0.1:7890\r\n' }), proxyUrl)
})

function fixture({ mode = 'auto', legacy, proxy = proxyUrl, direct, proxied }) {
  const calls = []
  const logs = []
  const env = { TETHER_PROXY_MODE: mode }
  if (legacy !== undefined) env.TETHER_USE_SYSTEM_PROXY = legacy
  if (proxy) env.HTTPS_PROXY = proxy
  const network = createHubNetwork({ rawEnv: env, platform: 'linux', fetchImpl: async (...args) => {
    calls.push('direct')
    if (direct) return direct(...args)
    return new Response('direct')
  }, getSession: () => ({ setProxy: async () => {}, fetch: async (...args) => {
    calls.push('proxy')
    if (proxied) return proxied(...args)
    return new Response('proxy')
  } }), log: (message) => logs.push(message) })
  return { network, calls, logs }
}

test('auto uses detected proxy first and keeps direct out of the first request', async () => {
  const { network, calls } = fixture({})
  assert.equal(await (await network.fetch(hub)).text(), 'proxy')
  assert.deepEqual(calls, ['proxy'])
})

test('a slow fleet snapshot stays on the configured route in auto and proxy modes', async () => {
  for (const mode of ['auto', 'proxy']) {
    const { network, calls } = fixture({ mode, proxied: async (_url, { signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2150)
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
      })
      return new Response('verified')
    } })
    assert.equal(await (await network.fetch(hub)).text(), 'verified')
    assert.deepEqual(calls, ['proxy'])
  }
})

test('auto falls back to direct after proxy transport failure and uses direct in its window', async () => {
  let proxyFails = true
  const { network, calls } = fixture({ proxied: async () => {
    if (proxyFails) throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
    return new Response('proxy')
  } })
  assert.equal(await (await network.fetch(hub)).text(), 'direct')
  proxyFails = false
  assert.equal(await (await network.fetch(hub)).text(), 'direct')
  assert.deepEqual(calls, ['proxy', 'direct', 'direct'])
})

test('one GET probes after cooldown while concurrent Hub requests stay direct', async (t) => {
  let now = 20_000
  t.mock.method(Date, 'now', () => now)
  let checkProxy = async () => { throw new Error('net::ERR_PROXY_CONNECTION_FAILED') }
  const { network, calls, logs } = fixture({ proxied: () => checkProxy() })
  assert.equal(await (await network.fetch(hub)).text(), 'direct')

  now += 60_000
  let finishProbe
  checkProxy = () => new Promise((resolve, reject) => { finishProbe = () => reject(new Error('net::ERR_TIMED_OUT')) })
  await network.fetch(hub, { method: 'POST', body: '{}' })
  const retry = network.fetch(hub)
  const concurrent = await Promise.all([network.fetch(hub), network.fetch(hub), network.fetch(hub)])
  assert.deepEqual(await Promise.all(concurrent.map((response) => response.text())), ['direct', 'direct', 'direct'])
  assert.deepEqual(calls, ['proxy', 'direct', 'direct', 'direct', 'direct', 'direct', 'proxy'])
  finishProbe()
  assert.equal(await (await retry).text(), 'direct')
  assert.equal(logs.length, 2, 'one warning per cooldown, even when polling sends a burst')

  now += 60_000
  checkProxy = async () => new Response('proxy recovered')
  assert.equal(await (await network.fetch(hub)).text(), 'proxy recovered')
  assert.equal(await (await network.fetch(hub)).text(), 'proxy recovered')
  assert.equal(logs.length, 2)
})

test('a Hub proxy failure does not change the route for a different HTTPS origin', async () => {
  const { network, calls } = fixture({ proxied: async (url) => {
    if (url === hub) throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
    return new Response('proxy')
  } })
  await network.fetch(hub)
  assert.equal(await (await network.fetch('https://issuer.example/openid')).text(), 'proxy')
  assert.deepEqual(calls, ['proxy', 'direct', 'proxy'])
})

test('the Tether login window follows issuer discovery across proxy failure and recovery', async (t) => {
  let now = 30_000
  t.mock.method(Date, 'now', () => now)
  const issuer = 'https://auth.example'
  const discover = issuer + '/.well-known/openid-configuration'
  let offline = true
  const { network, calls } = fixture({ proxied: async () => {
    if (offline) throw new Error('net::ERR_CONNECTION_RESET')
    return new Response('ok')
  } })
  await network.fetch(discover)
  await network.fetch(issuer + '/device', { method: 'POST' }, { allowReplay: false })
  assert.deepEqual(calls, ['proxy', 'direct', 'direct'])
  assert.deepEqual(network.windowProxySettings(issuer + '/verify'), { mode: 'direct' })
  assert.equal(network.windowProxySettings(hub).proxyRules, proxyUrl)
  now += 61_000
  offline = false
  await network.fetch(discover)
  assert.equal(network.windowProxySettings(issuer + '/verify').proxyRules, proxyUrl)
})

test('slow device work keeps the caller deadline on both routes and never probes a broken proxy', async (t) => {
  let now = 20_000
  t.mock.method(Date, 'now', () => now)
  const signal = AbortSignal.timeout(25_000)
  const session = 'https://hub.example/api/devices/laptop/dsh/sessions'
  const hardware = 'https://hub.example/api/devices/laptop/fs/hardware_info'
  const read = (url, options) => {
    if (url !== hub) assert.equal(options.signal, signal)
    return new Response('ok')
  }
  const { network, calls } = fixture({ direct: read, proxied: (url, options) => {
    if (url === hub) throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
    return read(url, options)
  } })
  await network.fetch(session, { signal })
  await network.fetch(hub)
  await network.fetch(hardware, { method: 'POST', body: '{}', signal })
  now += 61_000
  await network.fetch(session, { signal })
  assert.deepEqual(calls, ['proxy', 'proxy', 'direct', 'direct', 'direct'])
})

test('a single-use exchange only changes routes for a later attempt', async () => {
  const down = () => { throw new Error('net::ERR_CONNECTION_RESET') }
  const { network, calls } = fixture({ direct: down, proxied: down })
  const exchange = () => network.fetch(hub, { method: 'POST', body: 'once' }, { allowReplay: false })
  for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(exchange(), /ERR_CONNECTION_RESET/)
  assert.deepEqual(calls, ['proxy', 'direct', 'proxy'])
})

test('auto with no detected proxy goes directly to fetch', async () => {
  const { network, calls } = fixture({ proxy: '' })
  await network.fetch(hub)
  assert.deepEqual(calls, ['direct'])
})

test('direct mode and legacy zero force direct despite detected proxy', async () => {
  for (const options of [{ mode: 'direct' }, { mode: 'auto', legacy: '0' }]) {
    const { network, calls } = fixture(options)
    await network.fetch(hub)
    assert.deepEqual(calls, ['direct'])
  }
})

test('proxy URL changes invalidate its session and loopback and HTTP always bypass proxy', async () => {
  let sessions = 0
  const realNow = Date.now
  let now = 20_000
  Date.now = () => now
  const calls = []
  const env = { HTTPS_PROXY: proxyUrl, TETHER_PROXY_MODE: 'auto' }
  const network = createHubNetwork({ rawEnv: env,
    fetchImpl: async () => { calls.push('direct'); return new Response('direct') },
    getSession: () => { sessions++; return { setProxy: async () => {}, fetch: async () => new Response('proxy') } } })
  assert.equal(await (await network.fetch(hub)).text(), 'proxy')
  env.HTTPS_PROXY = 'http://127.0.0.1:7891'
  now += 10_001
  await network.fetch(hub)
  assert.equal(sessions, 2)
  assert.equal(await (await network.fetch('http://127.0.0.1:18894/state')).text(), 'direct')
  assert.equal(await (await network.fetch('https://[::1]:18894/state')).text(), 'direct')
  assert.equal(await (await network.fetch('http://hub.example/state')).text(), 'direct')
  assert.deepEqual(calls, ['direct', 'direct', 'direct'])
  Date.now = realNow
})
