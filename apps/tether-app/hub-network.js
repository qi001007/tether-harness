const { execFileSync: runFileSync } = require('node:child_process')

const proxyKeys = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']

function parseWindowsProxyServer(raw) {
  const value = String(raw || '').trim()
  const entries = value.split(';').map((entry) => entry.trim())
  const candidates = entries.some((entry) => /^(?:http|https)\s*=/i.test(entry))
    ? ['https', 'http'].flatMap((scheme) => entries
      .filter((entry) => new RegExp('^' + scheme + '\\s*=', 'i').test(entry))
      .map((entry) => entry.slice(entry.indexOf('=') + 1).trim()))
    : [value]
  for (const candidate of candidates) {
    if (!candidate || /[\s,;\\]/.test(candidate)) continue
    try {
      const url = new URL(candidate.includes('://') ? candidate : 'http://' + candidate)
      if (!['http:', 'https:', 'socks4:', 'socks5:'].includes(url.protocol)
          || !url.hostname || url.username || url.password
          || (url.pathname && url.pathname !== '/') || url.search || url.hash) continue
      return url.protocol + '//' + url.host
    } catch (_) { /* invalid proxy address */ }
  }
  return ''
}

function discoverSystemProxySync({ env = process.env, platform = process.platform, execFileSync = runFileSync } = {}) {
  for (const key of proxyKeys) {
    const proxy = parseWindowsProxyServer(env[key])
    if (proxy) return proxy
  }
  if (platform !== 'win32') return ''
  try {
    const settings = execFileSync('reg.exe', [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    ], { timeout: 500, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    if (!/^\s*ProxyEnable[ \t]+REG_DWORD[ \t]+(?:0x1|1)[ \t]*\r?$/im.test(settings)) return ''
    const server = /^\s*ProxyServer[ \t]+REG_SZ[ \t]+([^\r\n]+)/im.exec(settings)
    return parseWindowsProxyServer(server?.[1])
  } catch (_) { return '' }
}

function isTransportError(error) {
  return error?.name === 'AbortError' || error?.name === 'TimeoutError'
    || (error?.message === 'fetch failed' && error.cause?.message !== 'unexpected redirect')
    || /^net::ERR_/.test(error?.message || '')
}

async function fetchWithHeaderTimeout(fetcher, input, init, timeout) {
  const controller = new AbortController()
  const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(new DOMException('Network response timed out', 'TimeoutError')), timeout)
  try {
    return await fetcher(input, { ...init, signal })
  } finally {
    clearTimeout(timer)
  }
}

function createHubNetwork({ rawEnv = process.env, getSession, fetchImpl = globalThis.fetch,
  log = () => {}, platform, execFileSync } = {}) {
  const mode = rawEnv.TETHER_PROXY_MODE === 'proxy' || rawEnv.TETHER_PROXY_MODE === 'direct'
    ? rawEnv.TETHER_PROXY_MODE : (rawEnv.TETHER_USE_SYSTEM_PROXY === '1' ? 'proxy'
    : rawEnv.TETHER_USE_SYSTEM_PROXY === '0' ? 'direct' : 'auto')
  let proxyUrl = ''
  let lastProxyCheckAt = 0
  let proxySession
  const routes = new Map()

  function refreshProxy() {
    const now = Date.now()
    if (now - lastProxyCheckAt > 10_000) {
      const discovered = discoverSystemProxySync({ env: rawEnv, platform, execFileSync })
      lastProxyCheckAt = now
      if (discovered !== proxyUrl) {
        proxyUrl = discovered
        proxySession = null
        routes.clear()
      }
    }
    return proxyUrl
  }

  async function proxyFetch(input, init, headerTimeout) {
    proxySession ??= Promise.resolve().then(async () => {
      const sess = getSession('tether-hub-net')
      await sess.setProxy({ proxyRules: proxyUrl, proxyBypassRules: '<local>' })
      return sess
    }).catch((error) => {
      proxySession = null
      throw error
    })
    const sess = await proxySession
    init.signal?.throwIfAborted()
    if (!headerTimeout) return sess.fetch(input, init)
    return fetchWithHeaderTimeout(sess.fetch.bind(sess), input, init, mode === 'proxy' ? 12_000 : headerTimeout)
  }

  async function fetchHub(input, init = {}, { allowReplay = true } = {}) {
    const url = new URL(input?.url ?? input)
    const currentProxy = refreshProxy()
    if (url.protocol !== 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      return fetchImpl(input, init)
    }
    if (mode === 'direct' || !currentProxy) return fetchImpl(input, init)
    const signal = init.signal ?? input?.signal
    signal?.throwIfAborted()
    const options = { ...init, signal }
    const body = options.body ?? input?.body
    const replayable = !body?.getReader && !body?.pipe && !body?.[Symbol.asyncIterator]
    const deviceRequest = url.pathname.startsWith('/api/devices/')
    // Device work and single-use exchanges have their own deadlines.
    // Give fleet snapshots more time to assemble sessions and runs.
    const headerTimeout = deviceRequest || !allowReplay ? 0 : (url.pathname === '/api/state' ? 8000 : 2000)
    // The quick proxy check is too short for a cold TLS connection on Wi-Fi.
    const authRead = url.pathname === '/api/auth/me' || url.pathname.endsWith('/.well-known/openid-configuration')
    const directTimeout = authRead && headerTimeout ? 8000 : headerTimeout
    if (mode === 'proxy') return proxyFetch(input, options, headerTimeout)
    let route = routes.get(url.origin)
    if (!route) routes.set(url.origin, route = { directUntil: 0, probing: false })
    const cooldown = route.directUntil !== 0
    const method = String(options.method ?? input?.method ?? 'GET').toUpperCase()
    const probing = route.probing
    // One normal read probes recovery while the rest of the polling burst stays direct.
    const probe = cooldown && headerTimeout && route.directUntil <= Date.now() && !probing && method === 'GET' && replayable
    if (cooldown && !probe) {
      try {
        if (!headerTimeout) return await fetchImpl(input, options)
        return await fetchWithHeaderTimeout(fetchImpl, input, options, directTimeout)
      } catch (error) {
        if (!isTransportError(error) || !replayable || probing || route.probing) throw error
        if (!allowReplay) {
          if (!signal?.aborted || signal.reason?.name === 'TimeoutError') route.directUntil = 0
          throw error
        }
        if (signal?.aborted) throw error
        const response = await proxyFetch(input, options, headerTimeout)
        route.directUntil = 0
        return response
      }
    }
    if (probe) route.probing = true
    try {
      const response = await proxyFetch(input, options, headerTimeout)
      if (probe) route.directUntil = 0
      return response
    } catch (error) {
      if ((signal?.aborted && (allowReplay || signal.reason?.name !== 'TimeoutError')) || !isTransportError(error) || !replayable) throw error
      const now = Date.now()
      if (route.directUntil <= now) {
        route.directUntil = now + 60_000
        log(allowReplay ? 'Hub network proxy failed; falling back to direct' : 'Hub network proxy failed; using direct for later requests')
      }
      if (!allowReplay) throw error
      if (authRead && directTimeout) return fetchWithHeaderTimeout(fetchImpl, input, options, directTimeout)
      return fetchImpl(input, options)
    } finally {
      if (probe) route.probing = false
    }
  }

  function windowProxySettings(destination) {
    const currentProxy = refreshProxy()
    // The sign-in window has a separate Electron session. Reuse the route
    // chosen for this issuer, without changing the OS proxy or other sites.
    if (mode === 'auto' && destination && routes.get(new URL(destination).origin)?.directUntil) {
      return { mode: 'direct' }
    }
    if (mode !== 'direct' && currentProxy) return { proxyRules: currentProxy, proxyBypassRules: '<local>' }
    return { mode: mode === 'direct' ? 'direct' : 'system' }
  }
  return { fetch: fetchHub, windowProxySettings, resetProxyPreference: () => routes.clear() }
}

module.exports = { parseWindowsProxyServer, discoverSystemProxySync, createHubNetwork, isTransportError }
