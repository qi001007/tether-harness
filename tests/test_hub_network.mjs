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

function fixture({ mode = 'auto', legacy, proxy = proxyUrl, direct, proxied, now = () => Date.now() }) {
  const calls = []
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
  } }), log: () => {} })
  return { network, calls, now }
}

test('auto uses detected proxy first and keeps direct out of the first request', async () => {
  const { network, calls } = fixture({})
  assert.equal(await (await network.fetch(hub)).text(), 'proxy')
  assert.deepEqual(calls, ['proxy'])
})

test('a required proxy accepts an identity response slower than the auto route probe', async () => {
  const { network, calls } = fixture({ mode: 'proxy', proxied: async (_url, { signal }) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 2150)
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
    return new Response('verified')
  } })
  assert.equal(await (await network.fetch(hub)).text(), 'verified')
  assert.deepEqual(calls, ['proxy'])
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
