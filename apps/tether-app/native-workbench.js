'use strict'

const crypto = require('node:crypto')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const tls = require('node:tls')
const { X509Certificate } = require('node:crypto')
const { SocksClient } = require('socks')

const SERVICE_IDS = new Set(['dsh', 'codeg', 'herdr', 'files', 'desktop'])

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function normalizedFingerprint(value) {
  return String(value || '').replace(/^sha256[:=]/i, '').replace(/[^a-f0-9]/gi, '').toLowerCase()
}

function isMeshDialUnavailable(error) {
  const message = String(error && error.message || '')
  return /\b(?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT)\b/.test(message)
    || /^Socks5 proxy rejected connection - (?:NetworkUnreachable|HostUnreachable|ConnectionRefused)$/.test(message)
    || message === 'Proxy connection timed out'
}

function codegStartInterrupted(error) {
  if (!error || error.name === 'AbortError' || [401, 403].includes(error.status)) return false
  if (['node_timeout', 'device_offline', 'hub_unavailable'].includes(error.code)) return true
  if (error.status) return !error.code && [408, 502, 503, 504].includes(error.status)
  const networkError = error.cause || error
  return error.name === 'TimeoutError' || /fetch failed|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_CONNECTION|ERR_TIMED_OUT/i
    .test(`${networkError.code || ''} ${networkError.message || ''}`)
}

function expiryMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value * 1000
  const text = String(value || '')
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000
  return Date.parse(text)
}

function apiUrl(base, targetId, operation) {
  return new URL('/api/devices/' + encodeURIComponent(targetId) + '/fs/' + operation, base).toString()
}

function surfaceApiUrl(base, targetId) {
  return new URL('/api/devices/' + encodeURIComponent(targetId) + '/dsh/surface', base).toString()
}

function localDshSurfaceBootstrap(descriptor) {
  if (!descriptor || descriptor.available !== true) return null
  const authValue = typeof descriptor.authenticated_url === 'string' ? descriptor.authenticated_url : descriptor.url
  if (typeof authValue !== 'string') return null
  let origin, auth
  try {
    auth = new URL(authValue)
    origin = new URL(typeof descriptor.origin === 'string' ? descriptor.origin : auth.origin)
  } catch (_) { return null }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname.toLowerCase())
  const token = auth.searchParams.get('token')
  const expected = new URL('/?tether_native=1', origin.origin)
  if (origin.protocol !== 'http:' || !loopback || origin.username || origin.password || origin.hash
      || !Number.isInteger(Number(origin.port)) || Number(origin.port) <= 0 || Number(origin.port) > 65535
      || auth.origin !== origin.origin || auth.pathname !== '/' || auth.hash || auth.username || auth.password
      || [...auth.searchParams.keys()].length !== 1 || !token || !/^[A-Za-z0-9_-]{16,512}$/.test(token)) return null
  return {
    origin, auth, endpoint: expected, pid: Number(descriptor.pid) || 0,
    profile: typeof descriptor.profile === 'string' ? descriptor.profile : ''
  }
}

function strictLegacyCodegUrl(value) {
  if (typeof value !== 'string') return null
  const match = /^http:\/\/((?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}):([1-9]\d{0,4})\/token\.html\?token=([^&#]+)$/.exec(value)
  if (!match || match[1].split('.').some((part) => Number(part) > 255) || Number(match[2]) > 65535) return null
  let parsed
  try { parsed = new URL(value) } catch (_) { return null }
  const effectivePort = parsed.port || (parsed.protocol === 'http:' ? '80' : '')
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password || parsed.hash
      || parsed.hostname !== match[1] || effectivePort !== match[2]
      || parsed.pathname !== '/token.html' || [...parsed.searchParams.keys()].length !== 1
      || !parsed.searchParams.get('token')) return null
  return parsed
}

function legacyRuntimeUrl(value) {
  const parsed = new URL(value)
  parsed.searchParams.delete('next')
  return parsed.toString()
}

function legacyGuestNext(record) {
  const contents = record?.guest?.prepared && record.guest.contents
  if (!contents || contents.isDestroyed && contents.isDestroyed()
      || contents.session !== record.serviceSession || typeof contents.getURL !== 'function') return '/workspace?tether_home=1'
  try {
    const url = new URL(contents.getURL())
    const endpoint = new URL(record.endpoint)
    if (url.origin !== endpoint.origin || url.pathname !== '/workspace') return '/workspace?tether_home=1'
    const markers = url.searchParams.getAll('tether_home')
    if (markers.length === 0) return '/workspace'
    if (markers.length === 1 && markers[0] === '1') return '/workspace?tether_home=1'
  } catch (_) { /* an invalid or uncommitted guest route opens the default home */ }
  return '/workspace?tether_home=1'
}

const CODEG_AUTH_RECOVERY_HASH = '#tether_action=refresh_codeg_auth'
const CODEG_WORKBENCH_REOPEN_HASH = '#tether_action=reopen_codeg_workbench'

function legacyCodegService(status, targetId, options = {}) {
  const base = { id: 'codeg', agent_busy: false, view_only_reason: '', updated_at: null,
    legacy: true }
  if (!status || typeof status !== 'object' || Array.isArray(status)
      || (status.device_id && status.device_id !== targetId)) {
    return { ...base, state: 'failed', reason: '旧节点返回了无效的 Codeg 状态。', reason_code: 'legacy_status_invalid' }
  }
  if (status.running === true) {
    // A mesh-less node publishes a loopback token URL for its own APP. Remote
    // viewers must still use the mesh URL, so only the local open path opts in.
    const usableUrl = strictLegacyCodegUrl(status.url)
      || (options.allowLoopback === true
        ? (strictLegacyCodegUrl(status.loopback_url) || options.fallbackUrl || null) : null)
    if (status.installed === true && usableUrl) {
      return { ...base, state: 'ready', reason: '', reason_code: '', open_mode: 'legacy-codeg' }
    }
    return { ...base, state: 'failed', reason: '旧节点 Codeg 运行状态不一致。', reason_code: 'legacy_status_invalid' }
  }
  if (status.running !== false) {
    return { ...base, state: 'failed', reason: '旧节点返回了无效的 Codeg 状态。', reason_code: 'legacy_status_invalid' }
  }
  if (status.installed === false) {
    return { ...base, state: 'missing', reason: '目标节点未安装 Codeg。', reason_code: 'legacy_codeg_missing' }
  }
  if (status.installed === true) {
    return { ...base, state: 'stopped', reason: '目标节点 Codeg 已停止。', reason_code: 'legacy_codeg_stopped' }
  }
  return { ...base, state: 'failed', reason: '旧节点返回了无效的 Codeg 状态。', reason_code: 'legacy_status_invalid' }
}

function ipv4Number(value) {
  if (!net.isIPv4(value)) return null
  return value.split('.').reduce((result, part) => ((result << 8) | Number(part)) >>> 0, 0)
}

function isPrivateIPv4(value) {
  const ip = ipv4Number(value)
  if (ip === null) return false
  const first = ip >>> 24
  const second = (ip >>> 16) & 255
  return first === 10 || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
}

function hasLocalEasyTierRoute(targetHost) {
  const target = ipv4Number(targetHost)
  if (target === null || !isPrivateIPv4(targetHost)) return false
  return Object.entries(os.networkInterfaces()).some(([name, interfaces]) => /^et[_-]|easytier/i.test(name)
    && Array.isArray(interfaces) && interfaces.some((item) => {
      if (!item || item.internal || !(item.family === 'IPv4' || item.family === 4)
          || !isPrivateIPv4(item.address)) return false
      const address = ipv4Number(item.address)
      const mask = ipv4Number(item.netmask)
      return address !== null && mask !== null && (address & mask) === (target & mask)
    }))
}

async function postJson(fetcher, url, body, { signal } = {}) {
  const request = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
    redirect: 'error'
  }
  if (signal) request.signal = signal
  const response = await fetcher(url, request)
  if (!response.ok) {
    const error = new Error('服务授权请求失败（HTTP ' + response.status + '）')
    error.status = response.status
    try {
      const payload = await response.json()
      const detail = payload && payload.detail
      const code = detail && typeof detail === 'object' ? detail.code : payload && payload.code
      const message = detail && typeof detail === 'object' ? detail.error : payload && payload.error
      if (typeof code === 'string') error.code = code
      if (typeof message === 'string' && message) error.message = message
    } catch (_) { /* preserve only a structured error code */ }
    throw error
  }
  return response.status === 204 ? null : response.json()
}

const FILE_OPERATIONS = new Set(['list', 'drives', 'workspaces', 'stat', 'fingerprint', 'preview',
  'preview_content', 'mkdir', 'rename', 'delete', 'copy', 'content_get', 'content_put'])
const TEXT_ENCODINGS = new Set(['utf-8', 'utf-8-bom', 'utf-16-le', 'utf-16-be', 'gb18030'])
const NEWLINE_MODES = new Set(['lf', 'crlf', 'cr'])

function bytesFromRequest(value) {
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return null
}

function verifyEndpoint(descriptor, targetId, serviceId) {
  if (!descriptor || descriptor.protocol !== 1 || descriptor.target_id !== targetId || descriptor.id !== serviceId
      || descriptor.state !== 'ready' || descriptor.transport !== 'caddy-easytier') {
    throw new Error((descriptor && descriptor.reason) || '目标服务尚未就绪或授权失败。')
  }
  const endpoint = new URL(descriptor.endpoint)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash
      || (serviceId !== 'desktop' && endpoint.search)
      || (serviceId !== 'desktop' && endpoint.pathname !== '/')) throw new Error('服务端返回的工作台 origin 无效。')
  if (serviceId === 'desktop') {
    const query = new URLSearchParams(endpoint.search)
    if (!['/sharing', '/default/sharing'].includes(endpoint.pathname) || !query.get('c')) {
      throw new Error('服务端返回的远程桌面 guest 页面无效。')
    }
    if (!['prompt', 'none'].includes(descriptor.consent) || typeof descriptor.view_only !== 'boolean') {
      throw new Error('服务端返回的远程桌面授权状态无效。')
    }
    if (!Number.isFinite(expiryMillis(descriptor.native_session_expires_at))
        || expiryMillis(descriptor.native_session_expires_at) <= Date.now()) {
      throw new Error('远程桌面会话缺少有效的到期时间。')
    }
  }
  const origin = new URL('/', endpoint)
  const bootstrap = descriptor.bootstrap
  const bootstrapUrl = bootstrap && new URL(bootstrap.url)
  if (!bootstrap || bootstrap.method !== 'POST' || !bootstrap.ticket || !bootstrap.expires_at
      || !bootstrapUrl || bootstrapUrl.origin !== origin.origin || bootstrapUrl.pathname !== '/__tether/bootstrap') {
    throw new Error('服务端没有提供有效的一次性工作台 bootstrap。')
  }
  if (!Number.isFinite(expiryMillis(bootstrap.expires_at)) || expiryMillis(bootstrap.expires_at) <= Date.now()) {
    throw new Error('工作台 bootstrap 票据已过期。')
  }
  const caPem = descriptor.tls && descriptor.tls.root_ca_pem
  const expectedCa = normalizedFingerprint(descriptor.tls && descriptor.tls.root_ca_sha256)
  if (!caPem || !expectedCa) throw new Error('服务端缺少工作台 TLS 信任信息。')
  const actualCa = sha256(Buffer.from(caPem, 'utf8'))
  if (actualCa !== expectedCa) throw new Error('工作台 TLS 根证书指纹不匹配。')
  if (String(descriptor.tls.epoch || '') !== actualCa.slice(0, 16)) throw new Error('工作台 TLS 信任版本与根证书不匹配。')
  if (typeof descriptor.network_id !== 'string' || !descriptor.network_id) {
    throw new Error('服务端没有提供可信网络标识。')
  }
  return { endpoint, origin, bootstrapUrl, caPem, epoch: descriptor.tls.epoch,
    networkId: descriptor.network_id,
    nativeSessionExpiresAt: serviceId === 'desktop' ? expiryMillis(descriptor.native_session_expires_at) : null }
}

function validateSourceRoute(route, networkId, sourceDeviceId) {
  const proxy = route && route.socks_proxy
  if (!route || route.protocol !== 1 || route.state !== 'ready'
      || route.network_id !== networkId || route.device_id !== sourceDeviceId
      || !proxy || proxy.host !== '127.0.0.1' || !Number.isInteger(proxy.port)
      || proxy.port < 1 || proxy.port > 65535) {
    throw new Error('本机没有就绪的目标网络 SOCKS 路由。')
  }
  return { host: proxy.host, port: proxy.port }
}

async function verifyMeshCertificate(endpoint, caPem, proxy, expectedLeaf) {
  const peer = await new Promise((resolve, reject) => {
    const port = Number(endpoint.port || 443)
    let secureSocket = null
    let settled = false
    const timeout = setTimeout(() => {
      if (secureSocket) secureSocket.destroy(new Error('工作台 TLS 握手超时。'))
      const error = new Error('工作台 SOCKS/TLS 连接超时。')
      if (!secureSocket) error.code = 'mesh_dial_unreachable'
      finish(reject, error)
    }, 5000)
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      callback(value)
    }
    SocksClient.createConnection({
      proxy: { host: proxy.host, port: proxy.port, type: 5 },
      command: 'connect',
      destination: { host: endpoint.hostname, port },
      timeout: 5000
    }).then(({ socket }) => {
      if (settled) { socket.destroy(); return }
      try {
        secureSocket = tls.connect({ socket, host: endpoint.hostname,
          servername: net.isIP(endpoint.hostname) ? undefined : endpoint.hostname,
          ca: caPem, rejectUnauthorized: true })
        secureSocket.setTimeout(5000, () => secureSocket.destroy(new Error('工作台 TLS 握手超时。')))
        secureSocket.once('secureConnect', () => {
          const certificate = secureSocket.getPeerCertificate(true)
          secureSocket.end()
          finish(resolve, certificate)
        })
        secureSocket.once('error', (error) => finish(reject, error))
      } catch (error) {
        socket.destroy()
        finish(reject, error)
      }
    }).catch((error) => {
      if (isMeshDialUnavailable(error)) error.code = 'mesh_dial_unreachable'
      finish(reject, error)
    })
  })
  if (!peer || !peer.raw) throw new Error('工作台没有返回有效 TLS 证书。')
  const current = sha256(peer.raw)
  if (expectedLeaf && current !== expectedLeaf) throw new Error('工作台 TLS 证书与当前握手不匹配。')
  return current
}

function installCertificatePin(serviceSession, endpoint, caPem, proxy, initialPinnedLeaf = '') {
  const expectedHost = endpoint.hostname.toLowerCase()
  let pinnedLeaf = String(initialPinnedLeaf || '').toLowerCase()
  serviceSession.setCertificateVerifyProc((request, callback) => {
    try {
      if (String(request.hostname || '').toLowerCase() !== expectedHost) {
        callback(-3)
        return
      }
      if (!request.certificate || !request.certificate.data) {
        callback(-2)
        return
      }
      const actual = sha256(new X509Certificate(request.certificate.data).raw)
      if (pinnedLeaf && actual === pinnedLeaf) {
        callback(0)
        return
      }
      void verifyMeshCertificate(endpoint, caPem, proxy, actual).then((verifiedLeaf) => {
        pinnedLeaf = verifiedLeaf || actual
        callback(0)
      }, () => callback(-2))
    } catch (_) {
      callback(-2)
    }
  })
  serviceSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let allowed = false
    try {
      const url = new URL(details.url)
      const origin = new URL(endpoint.origin)
      allowed = ['https:', 'wss:'].includes(url.protocol) && url.hostname === origin.hostname && url.port === origin.port
    } catch (_) { /* reject invalid URLs */ }
    callback({ cancel: !allowed })
  })
}

function installLegacyOriginGuard(serviceSession, endpoint) {
  if (!serviceSession.webRequest || typeof serviceSession.webRequest.onBeforeRequest !== 'function') {
    throw new Error('Electron 服务请求隔离不可用。')
  }
  serviceSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let allowed = false
    try {
      const target = new URL(details.url)
      allowed = !target.username && !target.password && !target.hash
        && ['http:', 'ws:'].includes(target.protocol)
        && target.hostname === endpoint.hostname && target.port === endpoint.port
    } catch (_) { /* reject invalid URLs */ }
    callback({ cancel: !allowed })
  })
}

async function configureSocksProxy(serviceSession, proxy) {
  if (!serviceSession || typeof serviceSession.setProxy !== 'function') throw new Error('Electron SOCKS 服务隔离不可用。')
  await serviceSession.setProxy({
    mode: 'fixed_servers',
    proxyRules: 'socks5://' + proxy.host + ':' + proxy.port,
    proxyBypassRules: '<-loopback>'
  })
}

async function resetServiceSession(serviceSession) {
  if (!serviceSession) return
  if (typeof serviceSession.closeAllConnections === 'function') await serviceSession.closeAllConnections()
  if (typeof serviceSession.setProxy === 'function') await serviceSession.setProxy({ mode: 'direct' })
}

async function clearGatewayCookiesOnly(serviceSession) {
  if (!serviceSession) return
  if (serviceSession.cookies && typeof serviceSession.cookies.get === 'function'
      && typeof serviceSession.cookies.remove === 'function') {
    const cookies = await serviceSession.cookies.get({})
    if (Array.isArray(cookies)) {
      await Promise.allSettled(cookies
        .filter((cookie) => cookie && typeof cookie.name === 'string' && cookie.name.startsWith('__Host-tether_'))
        .map((cookie) => {
          const host = String(cookie.domain || '').replace(/^\./, '')
          if (!host) return Promise.resolve()
          const proto = cookie.secure ? 'https://' : 'http://'
          const cookiePath = cookie.path && String(cookie.path).startsWith('/') ? cookie.path : '/'
          return serviceSession.cookies.remove(proto + host + cookiePath, cookie.name)
        }))
    }
    return
  }
  if (typeof serviceSession.clearStorageData === 'function') {
    await serviceSession.clearStorageData({ storages: ['cookies'] })
  }
}

function createNativeWorkbench({ controllerUrl, loginSession, getServiceSession, createBootstrapContents, getActorId, getLocalDeviceId, getSourceRoute, getLocalCodegRuntime = () => null, getLocalNodeApiBase = () => '', localApiSession = null, logSafe = () => {} }) {
  if (!controllerUrl || !loginSession || typeof loginSession.fetch !== 'function'
      || typeof getServiceSession !== 'function' || typeof createBootstrapContents !== 'function' || typeof getActorId !== 'function'
      || typeof getLocalDeviceId !== 'function' || typeof getSourceRoute !== 'function') {
    throw new TypeError('native workbench requires trusted Controller/session access from Electron main')
  }
  const base = new URL(controllerUrl).origin
  const trustedControllerHost = new URL(controllerUrl).hostname
  const active = new Map()
  const pending = new Map()
  const operationIds = new Map()
  const actorGenerations = new Map()
  const incompatibleCatalogs = new Map()
  const recentCatalogs = new Map()
  const RECENT_CATALOG_TTL_MS = 10_000
  const managedSessions = new WeakSet()
  const guestAuthRecoveryAttempted = new WeakSet()
  const guestAuthReopenInFlight = new WeakSet()
  const clearingActors = new Set()
  const revocationFailures = new Set()
  const VIEW_HEARTBEAT_MS = 60000
  const RENEW_WINDOW_MS = 20 * 60 * 1000
  const UI_ACTIVE_WINDOW_MS = 30 * 60 * 1000
  const tupleKey = (actorId, targetId, serviceId) => [actorId, targetId, serviceId].join('\u0000')
  const stableDshPartition = (actorId, targetId, generation, route = 'dsh') =>
    'persist:tether-wb-' + sha256(tupleKey(actorId, targetId, route) + '\u0000' + generation).slice(0, 40)

  async function nodeApiEndpoint(targetId, operation) {
    const localDeviceId = await getLocalDeviceId()
    const localBase = typeof getLocalNodeApiBase === 'function' ? getLocalNodeApiBase() : ''
    if (localDeviceId && targetId === localDeviceId && localApiSession && typeof localApiSession.fetch === 'function') {
      let parsed
      try { parsed = new URL(localBase) } catch (_) { parsed = null }
      if (parsed && parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
          && !parsed.username && !parsed.password && !parsed.pathname.replace(/\/$/, '')) {
        return { session: localApiSession, url: apiUrl(parsed.origin, targetId, operation) }
      }
    }
    return { session: loginSession, url: apiUrl(base, targetId, operation) }
  }

  async function nodeCall(targetId, operation, body = {}, options = {}) {
    const endpoint = await nodeApiEndpoint(targetId, operation)
    return postJson(endpoint.session.fetch.bind(endpoint.session), endpoint.url, body, options)
  }

  function hasLocalNodeApi() {
    const localBase = typeof getLocalNodeApiBase === 'function' ? getLocalNodeApiBase() : ''
    if (!localApiSession || typeof localApiSession.fetch !== 'function' || !localBase) return false
    try {
      const parsed = new URL(localBase)
      return parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname.toLowerCase())
        && !parsed.username && !parsed.password && !parsed.pathname.replace(/\/$/, '')
    } catch (_) { return false }
  }

  async function localDshSurfaceDescriptor(targetId) {
    const localDeviceId = await getLocalDeviceId()
    const localBase = typeof getLocalNodeApiBase === 'function' ? getLocalNodeApiBase() : ''
    if (!localDeviceId || targetId !== localDeviceId || !localApiSession || typeof localApiSession.fetch !== 'function') return null
    let parsed
    try { parsed = new URL(localBase) } catch (_) { return null }
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname.toLowerCase())
        || parsed.username || parsed.password || parsed.pathname.replace(/\/$/, '')) return null
    const response = await localApiSession.fetch(surfaceApiUrl(parsed.origin, targetId), {
      method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error'
    })
    if (!response.ok) throw Object.assign(new Error('本机 DSH surface 不可用。'), { response })
    return response.json()
  }

  async function openLocalDshSurface(targetId, serviceId, actorId, generation) {
    const key = tupleKey(actorId, targetId, serviceId)
    const siblingKey = tupleKey(actorId, targetId, serviceId === 'dsh' ? 'dsh-native' : 'dsh')
    const descriptor = localDshSurfaceBootstrap(await localDshSurfaceDescriptor(targetId))
    if (!descriptor) throw Object.assign(new Error('本机 DSH surface 描述符无效。'), { status: 409, code: 'descriptor_invalid' })
    const partition = stableDshPartition(actorId, targetId, generation)
    const serviceSession = getServiceSession(partition)
    if (!serviceSession || !serviceSession.cookies || typeof serviceSession.cookies.get !== 'function') {
      throw new Error('Electron 服务隔离会话不可用。')
    }
    const closing = active.get(key)?.closing || active.get(siblingKey)?.closing
    if (closing) await closing
    if ((actorGenerations.get(actorId) || 0) !== generation) throw new Error('工作台账号已切换，请重新打开服务。')
    managedSessions.add(serviceSession)
    if (active.has(siblingKey)) {
      const sibling = active.get(siblingKey)
      if (sibling && sibling.viewTimer) clearInterval(sibling.viewTimer)
      active.delete(siblingKey)
    }
    const grantId = crypto.randomBytes(20).toString('hex')
    const record = {
      actorId, targetId, serviceId, dshSurface: true, localSurface: true, generation, grantId,
      endpoint: descriptor.endpoint, bootstrapUrl: descriptor.auth,
      serviceSession, partition, legacy: true, lastUiAt: 0,
      descriptor: { pid: descriptor.pid, origin: descriptor.origin.origin },
      public: { targetId, serviceId, grantId, endpoint: descriptor.auth.toString(), partition,
        nativeEndpoint: descriptor.endpoint.toString(), localDirect: true,
        surface: { origin: descriptor.origin.origin, pid: descriptor.pid, port: Number(descriptor.origin.port),
          profile: descriptor.profile, instance_kind: descriptor.profile === 'desktop' ? 'desktop' : 'node-bundled-web' } }
    }
    active.set(key, record)
    return record.public
  }

  async function openLocalDsh(targetId, actorId, generation, signal) {
    const ensureCurrent = () => {
      if ((actorGenerations.get(actorId) || 0) !== generation || (signal && signal.aborted)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
    }
    const tryReadySurface = async () => {
      try {
        return await openLocalDshSurface(targetId, 'dsh', actorId, generation)
      } catch (_) { /* not ready yet */ }
      return null
    }
    // 1. Reuse whichever local DSH instance is already running and publishing a valid descriptor.
    const alreadyReady = await tryReadySurface()
    if (alreadyReady) return alreadyReady
    ensureCurrent()

    // 2. Neither instance is ready yet: prefer installed native Desktop DSH,
    //    falling back to bundled DSH Web only when Desktop DSH is not installed.
    let mode = ''
    let dshStatus = null
    try { dshStatus = await nodeCall(targetId, 'dsh_status', {}, { signal }) } catch (_) { dshStatus = null }
    ensureCurrent()
    if (dshStatus && dshStatus.running === true) {
      mode = 'desktop'
    } else if (dshStatus && dshStatus.installed === true) {
      mode = 'desktop'
      const started = await nodeCall(targetId, 'dsh_start', {}, { signal })
      ensureCurrent()
      if (started && started.error) throw new Error(String(started.error))
    } else {
      let webStatus = null
      try { webStatus = await nodeCall(targetId, 'dsh_web_status', {}, { signal }) } catch (_) { webStatus = null }
      ensureCurrent()
      if (webStatus && webStatus.installed === true) {
        mode = 'web'
        if (webStatus.running !== true && webStatus.installing !== true) {
          const started = await nodeCall(targetId, 'dsh_web_start', {}, { signal })
          ensureCurrent()
          if (started && started.error) throw new Error(String(started.error))
        }
      } else {
        throw new Error((webStatus && webStatus.error) || '本机未安装 DSH，请先安装。')
      }
    }

    // 3. Poll loopback surface descriptor until ready or fast-fail on explicit startup error.
    const deadline = Date.now() + 25_000
    let polls = 0
    while (Date.now() < deadline) {
      ensureCurrent()
      const ready = await tryReadySurface()
      if (ready) return ready
      polls += 1
      if (polls % 4 === 0) {
        try {
          if (mode === 'web') {
            const st = await nodeCall(targetId, 'dsh_web_status', {}, { signal })
            if (st && !st.installing && !st.running && st.error) throw new Error(String(st.error))
          } else if (mode === 'desktop') {
            const st = await nodeCall(targetId, 'dsh_status', {}, { signal })
            if (st && st.error) throw new Error(String(st.error))
          }
        } catch (err) {
          if (err && err.message && !/HTTP \d+/.test(err.message)) throw err
        }
      }
      const waitMs = Math.min(500, Math.max(0, deadline - Date.now()))
      if (waitMs <= 0) break
      await new Promise((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(new Error('工作台账号已切换，请重新打开服务。')) }
        const timer = setTimeout(() => {
          if (signal) signal.removeEventListener('abort', onAbort)
          resolve()
        }, waitMs)
        if (signal) signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    throw new Error(mode === 'web' ? '本机 DSH Web 启动超时，请重试。' : '本机 DSH 启动超时，请重试。')
  }

  async function openDshSurface(targetId, serviceId = 'dsh-native') {
    if (typeof targetId !== 'string' || !targetId || targetId.length > 200) throw new TypeError('invalid target')
    if (serviceId !== 'dsh-native' && serviceId !== 'dsh') throw new TypeError('invalid DSH surface service')
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId) throw new Error('Controller 登录身份尚未就绪。')
    return openDshSurfaceForActor(targetId, serviceId, actorId, actorGenerations.get(actorId) || 0)
  }

  async function openDshSurfaceForActor(targetId, serviceId, actorId, generation) {
    if (clearingActors.has(actorId) || (actorGenerations.get(actorId) || 0) !== generation) {
      throw new Error('工作台账号已切换，请重新打开服务。')
    }
    // This is a distinct opening intent from the outer mesh open('dsh').
    const pendingKey = tupleKey(actorId, targetId, 'surface:' + serviceId)
    const existing = pending.get(pendingKey)
    if (existing) return existing
    const controller = new AbortController()
    const opening = openDshSurfaceOnce(targetId, serviceId, actorId, generation, controller.signal)
    opening.cancel = () => controller.abort()
    pending.set(pendingKey, opening)
    try { return await opening } finally { if (pending.get(pendingKey) === opening) pending.delete(pendingKey) }
  }

  async function openDshSurfaceOnce(targetId, serviceId, actorId, generation, signal) {
    const key = tupleKey(actorId, targetId, serviceId)
    const activeRecord = active.get(key)
    if (activeRecord) await closeRecord(key, activeRecord)
    signal.throwIfAborted()
    const localDeviceId = await getLocalDeviceId()
    if (localDeviceId && targetId === localDeviceId && hasLocalNodeApi()) {
      return openLocalDshSurface(targetId, serviceId, actorId, generation)
    }
    const response = await loginSession.fetch(new URL('/api/devices/' + encodeURIComponent(targetId) + '/dsh/surface', base).toString(), {
      method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error', signal
    })
    if (!response.ok) throw Object.assign(new Error('DSH surface 不可用。'), { response })
    const descriptor = await response.json()
    let ticketUrl
    try { ticketUrl = new URL(descriptor && (descriptor.url || descriptor.endpoint)) } catch (_) { throw new Error('Hub 返回了无效的 DSH gateway。') }
    const expectedHost = new RegExp('^g([1-9]\\d{0,4})\\.' + trustedControllerHost.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&') + '$', 'i')
    const gatewayMatch = expectedHost.exec(ticketUrl.hostname)
    const ticketEntries = [...ticketUrl.searchParams.entries()]
    if (!descriptor || descriptor.available !== true || ticketUrl.protocol !== 'https:' || ticketUrl.username || ticketUrl.password
        || ticketUrl.hash || ticketUrl.port || !gatewayMatch || Number(gatewayMatch[1]) > 65535
        || ticketUrl.pathname !== '/tether-connect' || ticketEntries.length !== 1 || ticketEntries[0][0] !== 'ticket'
        || !ticketEntries[0][1]) throw new Error('Hub 返回了无效的 DSH gateway。')
    // The mesh route installs an origin-only network filter and certificate pin.
    // The renderer may close the legacy fallback alias while opening the normal gateway.
    const partition = stableDshPartition(actorId, targetId, generation, serviceId === 'dsh' ? 'dsh-gateway-alias' : 'dsh')
    const serviceSession = getServiceSession(partition)
    if (!serviceSession || !serviceSession.cookies || typeof serviceSession.cookies.get !== 'function') {
      throw new Error('Electron 服务隔离会话不可用。')
    }
    managedSessions.add(serviceSession)
    let bootstrap = null
    let bootstrapStage = 'create-bootstrap'
    const destroyBootstrap = () => {
      if (!bootstrap) return
      const current = bootstrap
      bootstrap = null
      try { current.destroy() } catch (_) { /* hidden bootstrap may already be gone */ }
    }
    signal.addEventListener('abort', destroyBootstrap, { once: true })
    try {
      signal.throwIfAborted()
      bootstrap = createBootstrapContents(partition)
      const contents = bootstrap && bootstrap.contents
      if (!contents || contents.session !== serviceSession || typeof contents.loadURL !== 'function'
          || typeof contents.getURL !== 'function' || typeof contents.on !== 'function'
          || typeof contents.stop !== 'function' || typeof bootstrap.destroy !== 'function') {
        throw new Error('invalid bootstrap contents')
      }
      bootstrapStage = 'navigate-bootstrap'
      let blocked = false
      const allowsOrigin = (value) => {
        try { return new URL(String(value)).origin === ticketUrl.origin } catch (_) { return false }
      }
      const block = (event) => {
        blocked = true
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        contents.stop()
      }
      contents.on('will-navigate', (event, url) => { if (!allowsOrigin(url)) block(event) })
      contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame !== false && !allowsOrigin(url)) block(event)
      })
      contents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame !== false && !allowsOrigin(url)) block()
      })
      // The gateway sets its cookie on a 303. Once the main document commits,
      // the visible guest can load DSH without waiting for a second copy of
      // the page's scripts, images and stylesheets in this hidden window.
      const committed = new Promise((resolve, reject) => {
        contents.on('did-navigate', (_event, url, status) => {
          if (!allowsOrigin(url) || !(status >= 200 && status < 300)) {
            reject(new Error('invalid bootstrap navigation'))
          } else {
            resolve()
          }
        })
      })
      await Promise.race([committed, contents.loadURL(ticketUrl.toString())])
      signal.throwIfAborted()
      if (blocked) throw new Error('blocked bootstrap navigation')
      bootstrapStage = 'validate-endpoint'
      let endpoint
      try { endpoint = new URL(contents.getURL()) } catch (_) { throw new Error('invalid bootstrap endpoint') }
      const endpointQuery = [...endpoint.searchParams.entries()]
      const expectedEndpoint = new URL('/?tether_native=1', ticketUrl.origin)
      if (endpoint.origin !== ticketUrl.origin || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
          || endpoint.port || endpoint.hash || endpoint.pathname !== '/' || endpointQuery.length !== 1
          || endpointQuery[0][0] !== 'tether_native' || endpointQuery[0][1] !== '1'
          || endpoint.href !== expectedEndpoint.href) {
        throw new Error('invalid bootstrap endpoint')
      }
      bootstrapStage = 'validate-cookie'
      const cookies = await serviceSession.cookies.get({})
      if (!Array.isArray(cookies) || !cookies.some((cookie) => cookie && typeof cookie.name === 'string'
          && cookie.name.startsWith('__Host-tether_') && cookie.httpOnly === true && cookie.secure === true
          && cookie.path === '/'
          && String(cookie.domain || '').replace(/^\./, '').toLowerCase() === endpoint.hostname.toLowerCase())) {
        throw new Error('missing bootstrap cookie')
      }
      bootstrapStage = 'finalize-record'
      signal.throwIfAborted()
      if ((actorGenerations.get(actorId) || 0) !== generation) throw new Error('工作台账号已切换，请重新打开服务。')
      const grantId = crypto.randomBytes(20).toString('hex')
      const record = { actorId, targetId, serviceId, dshSurface: true, generation, grantId, endpoint,
        serviceSession, partition, legacy: true, lastUiAt: 0,
        public: { targetId, serviceId, grantId,
          endpoint: endpoint.toString(), partition,
          surface: { profile: descriptor.profile, pid: descriptor.pid, port: descriptor.port,
            pid_started_at: descriptor.pid_started_at, instance_kind: descriptor.instance_kind } } }
      active.set(key, record)
      return record.public
    } catch (_) {
      logSafe('dsh-bootstrap-failed-' + bootstrapStage, { targetId, serviceId: 'dsh-native' })
      destroyBootstrap()
      try { await resetServiceSession(serviceSession) } catch (_) { /* continue clearing gateway cookies */ }
      await Promise.allSettled([clearGatewayCookiesOnly(serviceSession)])
      throw new Error('DSH gateway 票据兑换失败。')
    } finally {
      signal.removeEventListener('abort', destroyBootstrap)
      destroyBootstrap()
    }
  }

  function legacyCatalogEntry(actorId, targetId) {
    const cacheKey = tupleKey(actorId, targetId, 'catalog')
    const cached = incompatibleCatalogs.get(cacheKey)
    const generation = actorGenerations.get(actorId) || 0
    if (!cached || cached.generation !== generation || cached.expiresAt <= Date.now()) {
      if (cached) incompatibleCatalogs.delete(cacheKey)
      return null
    }
    return cached
  }

  async function catalog(targetId, { signal, bypassCache = false } = {}) {
    if (typeof targetId !== 'string' || !targetId) throw new TypeError('invalid target')
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId) throw new Error('Controller 登录身份尚未就绪。')
    const cacheKey = tupleKey(actorId, targetId, 'catalog')
    const generation = actorGenerations.get(actorId) || 0
    const cached = legacyCatalogEntry(actorId, targetId)
    if (cached) return cached.value
    if (!bypassCache) {
      const recent = recentCatalogs.get(cacheKey)
      if (recent && recent.generation === generation && recent.expiresAt > Date.now()) return recent.value
    }
    let result
    try {
      result = await nodeCall(targetId, 'service_catalog', {}, { signal })
    } catch (error) {
      recentCatalogs.delete(cacheKey)
      if (!error || error.code !== 'bad_op') throw error
      if ((actorGenerations.get(actorId) || 0) !== generation) throw new Error('工作台账号已切换，请重新打开服务。')
      const reason = '目标节点版本过旧，请升级节点后重试。'
      let codeg
      try {
        const status = await nodeCall(targetId, 'agents_runtime_status', {}, { signal })
        codeg = legacyCodegService(status, targetId)
      } catch (statusError) {
        codeg = { id: 'codeg', state: 'failed', reason: '无法读取旧节点 Codeg 状态。',
          reason_code: statusError && statusError.code || 'legacy_status_unavailable', agent_busy: false,
          view_only_reason: '', updated_at: null, legacy: true }
      }
      if ((actorGenerations.get(actorId) || 0) !== generation) throw new Error('工作台账号已切换，请重新打开服务。')
      const value = { protocol: 1, target_id: targetId, legacy: true, services: [...SERVICE_IDS].map((id) => id === 'codeg'
        ? codeg
        : { id, state: 'missing', reason, reason_code: error.code,
            agent_busy: false, view_only_reason: '', updated_at: null }) }
      incompatibleCatalogs.set(cacheKey, { generation, value, expiresAt: Date.now() + 60_000 })
      return value
    }
    if (!result || result.protocol !== 1 || result.target_id !== targetId || !Array.isArray(result.services)) {
      throw new Error('Controller 返回了无效的服务目录。')
    }
    const normalized = { protocol: 1, target_id: targetId, services: result.services.map((service) => ({
      id: service.id, state: service.state, reason: service.reason || '',
      agent_busy: service.agent_busy === true, view_only_reason: service.view_only_reason || '',
      updated_at: service.updated_at || null
    })) }
    recentCatalogs.set(cacheKey, { generation, value: normalized, expiresAt: Date.now() + RECENT_CATALOG_TTL_MS })
    return normalized
  }

  async function open(targetId, serviceId, prefetchedCatalog = null) {
    if (typeof targetId !== 'string' || !targetId || !SERVICE_IDS.has(serviceId)) throw new TypeError('invalid target or service')
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId) throw new Error('Controller 登录身份尚未就绪。')
    if (clearingActors.has(actorId)) throw new Error('工作台授权正在清理，请稍后重试。')
    const key = tupleKey(actorId, targetId, serviceId)
    const cached = active.get(key)
    const generation = actorGenerations.get(actorId) || 0
    if (cached?.closing) {
      await cached.closing
      return open(targetId, serviceId, prefetchedCatalog)
    }
    if (cached && !(serviceId === 'codeg' && cached.legacy === true)) return cached.public
    if (cached && cached.legacy === true && cached.generation === generation) {
      const refreshed = await openLegacyCodeg(targetId, { ...cached.refreshOptions,
        expectedActorId: actorId, expectedGeneration: generation })
      if (refreshed) return refreshed
      await resetServiceSession(cached.serviceSession)
      if (active.get(key) === cached) active.delete(key)
    }
    const existing = pending.get(key)
    if (existing) {
      if (existing.generation === generation) return existing
      try { await existing } catch (_) { /* stale generation is discarded */ }
      return open(targetId, serviceId, prefetchedCatalog)
    }
    const isCurrent = () => (actorGenerations.get(actorId) || 0) === generation
    const operationId = operationIds.get(key) || crypto.randomUUID()
    operationIds.set(key, operationId)
    const revokeStaleGrant = async (grantId) => {
      if (!grantId) return
      const newerActive = active.get(key)
      const newerPending = pending.get(key)
      if ((newerActive && newerActive.generation > generation)
          || (newerPending && newerPending.generation > generation)) return
      try {
        await postJson(loginSession.fetch.bind(loginSession), apiUrl(base, targetId, 'service_revoke'), {
          grant_id: grantId, operation_id: operationId
        })
      } catch (_) { revocationFailures.add(actorId) }
    }
    let openedDescriptor = null
    let openedSession = null
    let cancelOpening = null
    const opening = (async () => {
      const openingController = new AbortController()
      cancelOpening = () => openingController.abort()
      try {
    const sourceDeviceId = await getLocalDeviceId()
    if (typeof sourceDeviceId !== 'string' || !sourceDeviceId) throw new Error('本机设备身份尚未就绪。')
    if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
    if (serviceId === 'dsh' && targetId === sourceDeviceId) {
      const signal = openingController.signal
      if (hasLocalNodeApi()) return await openLocalDsh(targetId, actorId, generation, signal)
      const desktop = await nodeCall(targetId, 'dsh_status', {}, { signal })
      if (desktop.running) return await openDshSurfaceForActor(targetId, 'dsh', actorId, generation)
      if (desktop.installed) {
        const started = await nodeCall(targetId, 'dsh_start', {}, { signal })
        if (started.error) throw new Error('DSH 启动失败。')
        return { starting: true }
      }
    }
    const serviceCatalog = prefetchedCatalog || await catalog(targetId, { signal: openingController.signal })
    if (!serviceCatalog.services.some((service) => service.id === serviceId)) throw new Error('目标服务目录中没有该服务。')
    if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
    if (serviceId === 'codeg' && targetId === sourceDeviceId) {
      const localCodeg = await openLegacyCodeg(targetId, {
        allowModernLocal: true, expectedActorId: actorId, expectedGeneration: generation,
        catalogResult: serviceCatalog
      })
      if (!isCurrent() || openingController.signal.aborted) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      return localCodeg
    }
    if (serviceId === 'codeg' && serviceCatalog.protocol === 1 && !serviceCatalog.legacy) {
      const compatibleCodeg = await openLegacyCodeg(targetId, {
        allowModernOwnedEasyTier: true, sourceDeviceId, expectedActorId: actorId,
        expectedGeneration: generation, catalogResult: serviceCatalog
      })
      if (!isCurrent() || openingController.signal.aborted) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      if (compatibleCodeg) return compatibleCodeg
    }
    const openBody = {
      service_id: serviceId,
      operation_id: operationId,
      source_device_id: sourceDeviceId
    }
    const startupController = new AbortController()
    const startupDeadline = Date.now() + 30000
    const startupTimer = setTimeout(() => startupController.abort(), 30000)
    const cancelStartup = () => startupController.abort()
    openingController.signal.addEventListener('abort', cancelStartup, { once: true })
    let descriptor
    try {
      while (true) {
        if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
        if (startupController.signal.aborted || Date.now() >= startupDeadline) {
          throw new Error('目标服务启动等待超时，请稍后重试。')
        }
        try {
          descriptor = await postJson(loginSession.fetch.bind(loginSession), apiUrl(base, targetId, 'service_open'),
            openBody, { signal: startupController.signal })
          openedDescriptor = descriptor
          if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
          if (startupController.signal.aborted || Date.now() >= startupDeadline) {
            throw new Error('目标服务启动等待超时，请稍后重试。')
          }
          break
        } catch (error) {
          if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
          if (startupController.signal.aborted) throw new Error('目标服务启动等待超时，请稍后重试。')
          if (error.status === 401 || error.status === 403 || error.code !== 'service_starting') throw error
        }

        while (true) {
          if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
          if (startupController.signal.aborted || Date.now() >= startupDeadline) {
            throw new Error('目标服务启动等待超时，请稍后重试。')
          }
          const currentCatalog = await catalog(targetId, { signal: startupController.signal, bypassCache: true })
          if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
          const status = currentCatalog.services.find((service) => service.id === serviceId)
          if (!status) throw new Error('目标服务目录中没有该服务。')
          if (status.state === 'ready') break
          if (status.state !== 'starting' || status.reason !== 'service_starting') {
            throw new Error('目标服务启动失败，请检查服务状态后重试。')
          }
          const delay = Math.min(500, Math.max(0, startupDeadline - Date.now()))
          await new Promise((resolve, reject) => {
            const finish = () => {
              clearTimeout(timer)
              startupController.signal.removeEventListener('abort', onAbort)
            }
            const onAbort = () => { finish(); reject(new Error('service startup wait aborted')) }
            const timer = setTimeout(() => { finish(); resolve() }, delay)
            startupController.signal.addEventListener('abort', onAbort, { once: true })
          })
        }
      }
    } catch (error) {
      if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
      if (startupController.signal.aborted || Date.now() >= startupDeadline) {
        throw new Error('目标服务启动等待超时，请稍后重试。')
      }
      throw error
    } finally {
      clearTimeout(startupTimer)
      openingController.signal.removeEventListener('abort', cancelStartup)
    }
    if (!isCurrent() || openingController.signal.aborted) throw new Error('工作台账号已切换，请重新打开服务。')
    const verified = verifyEndpoint(descriptor, targetId, serviceId)
    const partition = serviceId === 'dsh'
      ? stableDshPartition(actorId, targetId, generation, 'dsh-mesh')
      : 'persist:tether-wb-' + sha256(key + '\u0000' + generation).slice(0, 40)
    const serviceSession = getServiceSession(partition)
    openedSession = serviceSession
    if (!serviceSession || typeof serviceSession.fetch !== 'function') throw new Error('Electron 服务隔离会话不可用。')
    managedSessions.add(serviceSession)
    const sourceRoute = validateSourceRoute(await getSourceRoute(verified.networkId, sourceDeviceId), verified.networkId, sourceDeviceId)
    if (!isCurrent()) throw new Error('工作台账号已切换，请重新打开服务。')
    await configureSocksProxy(serviceSession, sourceRoute)
    const pinnedLeaf = await verifyMeshCertificate(verified.origin, verified.caPem, sourceRoute)
    installCertificatePin(serviceSession, verified.origin, verified.caPem, sourceRoute, pinnedLeaf)
    if (!isCurrent()) throw new Error('工作台账号已切换，请重新打开服务。')
    const response = await serviceSession.fetch(verified.bootstrapUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ ticket: descriptor.bootstrap.ticket }),
      redirect: 'error'
    })
    if (!response.ok) throw new Error('工作台 bootstrap 失败（HTTP ' + response.status + '）。')
    if (!isCurrent()) throw new Error('工作台账号已切换，请重新打开服务。')
    const leaseExpiresAt = expiryMillis(descriptor.lease_expires_at)
    if (!Number.isFinite(leaseExpiresAt) || leaseExpiresAt <= Date.now()) throw new Error('工作台授权租约已过期。')
    const publicResult = { targetId, serviceId, grantId: descriptor.grant_id, endpoint: verified.endpoint.toString(), partition, leaseExpiresAt }
    if (serviceId === 'desktop') {
      publicResult.consent = descriptor.consent
      publicResult.viewOnly = descriptor.view_only
      publicResult.viewOnlyReason = typeof descriptor.view_only_reason === 'string' ? descriptor.view_only_reason : ''
      publicResult.nativeSessionExpiresAt = verified.nativeSessionExpiresAt
    }
    active.set(key, { actorId, targetId, serviceId, generation, operationId, descriptor, endpoint: verified.origin, serviceSession, sourceRoute,
      partition, leaseExpiresAt, public: publicResult, viewTimer: null, lastUiAt: 0 })
    const openedRecord = active.get(key)
    // The Node sweeps an idle service worker after 15 minutes without a view
    // ping and after the 1 hour lease. Keep a heartbeat running while the
    // record is open so a backgrounded/hidden panel no longer loses its grant.
    startHeartbeat(openedRecord)
    logSafe('native-workbench-open', { targetId, serviceId, tlsEpoch: verified.epoch })
    return publicResult
      } catch (error) {
        if (openedDescriptor && openedDescriptor.grant_id) await revokeStaleGrant(openedDescriptor.grant_id)
        if (openedSession) {
          try {
            await resetServiceSession(openedSession)
            // Keep DSH login cookies and the partition's HTTP cache intact on transient
            // open failures; only remove gateway bootstrap cookies. Full clear happens on sign-out.
            await clearGatewayCookiesOnly(openedSession)
          } catch (_) { /* no session data may survive */ }
        }
        if (serviceId === 'dsh' && error.code === 'mesh_dial_unreachable'
            && isCurrent() && !openingController.signal.aborted) {
          return openDshSurfaceForActor(targetId, 'dsh', actorId, generation)
        }
        throw error
      }
    })()
    opening.generation = generation
    opening.cancel = () => { if (cancelOpening) cancelOpening() }
    pending.set(key, opening)
    try { return await opening } finally { if (pending.get(key) === opening) pending.delete(key) }
  }

  async function openLegacyCodeg(targetId, options = {}) {
    const { recoveryRecord, recoveryGuest, recoveryGuestUrl, signal } = options
    if (typeof targetId !== 'string' || !targetId) throw new TypeError('invalid target')
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId) throw new Error('Controller 登录身份尚未就绪。')
    if (options.expectedActorId != null && options.expectedActorId !== actorId) {
      throw new Error('工作台账号已切换，请重新打开服务。')
    }
    if (clearingActors.has(actorId)) throw new Error('工作台授权正在清理，请稍后重试。')
    const generation = actorGenerations.get(actorId) || 0
    if (options.expectedGeneration != null && options.expectedGeneration !== generation) {
      throw new Error('工作台账号已切换，请重新打开服务。')
    }
    const key = tupleKey(actorId, targetId, 'codeg')
    const cached = active.get(key)
    const checkRecovery = () => {
      signal?.throwIfAborted()
      if (recoveryRecord && (active.get(key) !== recoveryRecord
          || recoveryRecord.guest.contents !== recoveryGuest || recoveryGuest.getURL() !== recoveryGuestUrl)) {
        throw new Error('工作台授权已变化。')
      }
    }
    checkRecovery()
    if (cached && (cached.legacy !== true || cached.generation !== generation)) {
      throw new Error('目标 Codeg 已由其他工作台模式打开。')
    }
    if (cached && cached.refreshOptions) options = { ...cached.refreshOptions, ...options }
    const localDeviceId = await getLocalDeviceId()
    // A closed grant has no refreshOptions, but reopening the APP's own node is a
    // supported local path. The modern loopback gateway is allowed only when this
    // exact trusted device id matches the target; remote targets still require the
    // old compatibility marker or fresh EasyTier ownership proof.
    const allowModernLocal = localDeviceId === targetId
    if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
      throw new Error('工作台账号已切换，请重新打开服务。')
    }
    let catalogResult = options.catalogResult || null
    let legacy = legacyCatalogEntry(actorId, targetId)
    if (!legacy) {
      if (!catalogResult) catalogResult = await catalog(targetId, { signal })
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      legacy = legacyCatalogEntry(actorId, targetId)
    }
    const catalogHasCodeg = catalogResult && catalogResult.protocol === 1
      && catalogResult.target_id === targetId && Array.isArray(catalogResult.services)
      && catalogResult.services.some((service) => service && service.id === 'codeg')
    const allowModernOwnedEasyTier = options.allowModernOwnedEasyTier === true
      && typeof options.sourceDeviceId === 'string' && options.sourceDeviceId && options.sourceDeviceId !== targetId
      && catalogHasCodeg
    if (!legacy && !(allowModernLocal && catalogHasCodeg) && !allowModernOwnedEasyTier) {
      throw new Error(allowModernLocal || allowModernOwnedEasyTier
        ? '目标服务目录中没有可用的 Codeg 服务，请检查节点状态后重试。'
        : '目标 Codeg 未通过旧节点兼容检查。')
    }
    let serviceSession = null
    try {
      let modernOwnerProof = null
      if (allowModernOwnedEasyTier) {
        const stateResponse = await loginSession.fetch(new URL('/api/state', base).toString(), {
          method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error', signal
        })
        let state
        try { state = await stateResponse.json() } catch (_) { throw new Error('Controller 返回了无效的设备快照。') }
        if (!stateResponse.ok) {
          const error = new Error('Controller 无法验证当前账号和目标设备（HTTP ' + stateResponse.status + '）。')
          error.status = stateResponse.status
          error.code = state && state.detail && state.detail.code
          throw error
        }
        if (!state || typeof state !== 'object' || Array.isArray(state) || !state.user
            || typeof state.user !== 'object' || state.user.user_id !== actorId || !Array.isArray(state.devices)) {
          throw new Error('Controller 返回的账号或设备快照无效。')
        }
        if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
          throw new Error('工作台账号已切换，请重新打开服务。')
        }

        const networksResponse = await loginSession.fetch(new URL('/api/networks', base).toString(), {
          method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error', signal
        })
        let networksPayload
        try { networksPayload = await networksResponse.json() } catch (_) { throw new Error('Controller 返回了无效的网络目录。') }
        if (!networksResponse.ok) {
          const error = new Error('Controller 无法验证目标设备的网络状态（HTTP ' + networksResponse.status + '）。')
          error.status = networksResponse.status
          error.code = networksPayload && networksPayload.detail && networksPayload.detail.code
          throw error
        }
        const networks = Array.isArray(networksPayload) ? networksPayload
          : networksPayload && Array.isArray(networksPayload.networks) ? networksPayload.networks : null
        if (!networks) throw new Error('Controller 返回了无效的网络目录。')
        if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
          throw new Error('工作台账号已切换，请重新打开服务。')
        }
        const hasCommonReadyNetwork = networks.some((item) => item && item.state === 'ready'
          && Array.isArray(item.devices)
          && item.devices.some((device) => device && device.device_id === options.sourceDeviceId && device.state === 'ready')
          && item.devices.some((device) => device && device.device_id === targetId && device.state === 'ready'))
        if (hasCommonReadyNetwork) return null

        const target = state.devices.find((item) => item && item.device_id === targetId)
        const directHost = target && target.online === true && target.owner_id === actorId
          && target.capabilities && target.capabilities.direct_api && target.capabilities.direct_api.host
        if (typeof directHost !== 'string' || !isPrivateIPv4(directHost) || !hasLocalEasyTierRoute(directHost)) return null
        modernOwnerProof = { directHost, networks }
      }

      const localCodegFallbackUrl = (candidate) => {
        if (!allowModernLocal || !candidate || candidate.running !== true) return null
        if (strictLegacyCodegUrl(candidate.loopback_url)) return null
        const port = Number(candidate.port)
        if (!Number.isInteger(port) || port <= 0) return null
        let runtime
        try { runtime = getLocalCodegRuntime() } catch (_) { return null }
        const runtimePort = Number(runtime && runtime.port)
        const token = runtime && typeof runtime.token === 'string' ? runtime.token : ''
        if (runtimePort !== port || !token) return null
        return strictLegacyCodegUrl('http://127.0.0.1:' + port + '/token.html?token=' + encodeURIComponent(token))
      }
      const routeRequest = { connection_only: true, loopback_only: allowModernLocal }
      let status = await nodeCall(targetId, 'agents_runtime_status', routeRequest, { signal })
      checkRecovery()
      let localFallbackUrl = localCodegFallbackUrl(status)
      let current = legacyCodegService(status, targetId, { allowLoopback: allowModernLocal, fallbackUrl: localFallbackUrl })
      if (!recoveryRecord && (allowModernLocal || modernOwnerProof) && current.state === 'stopped') {
        if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
          throw new Error('工作台账号已切换，请重新打开服务。')
        }
        let startError, started
        try {
          started = await nodeCall(targetId, 'agents_runtime_start', routeRequest)
        } catch (error) {
          if (!allowModernLocal || !codegStartInterrupted(error)) throw error
          startError = error
        }
        if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
          throw new Error('工作台账号已切换，请重新打开服务。')
        }
        // Reuse a complete reply from this node. Lost or partial start replies still
        // require a fresh status check, never a second start.
        status = started?.device_id === targetId
          && legacyCodegService(started, targetId, { allowLoopback: allowModernLocal }).state === 'ready'
          ? started
          : await nodeCall(targetId, 'agents_runtime_status', routeRequest).catch((error) => { throw startError || error })
        localFallbackUrl = localCodegFallbackUrl(status)
        current = legacyCodegService(status, targetId, { allowLoopback: allowModernLocal, fallbackUrl: localFallbackUrl })
        if (startError && current.state !== 'ready') throw startError
      }
      const statusUrl = status ? strictLegacyCodegUrl(status.url) : null
      const loopbackStatusUrl = statusUrl && ['127.0.0.1', '[::1]'].includes(statusUrl.hostname) ? statusUrl : null
      const loopbackTokenUrl = allowModernLocal
        ? (strictLegacyCodegUrl(status && status.loopback_url) || loopbackStatusUrl || localFallbackUrl)
        : null
      const meshTokenUrl = statusUrl && statusUrl !== loopbackStatusUrl ? statusUrl : null
      const tokenUrl = loopbackTokenUrl || meshTokenUrl
      const localLoopback = !!loopbackTokenUrl && (!meshTokenUrl || tokenUrl === loopbackTokenUrl)
      if (current.state !== 'ready' || !tokenUrl) throw new Error(current.reason || '目标 Codeg 尚未运行。')
      if (recoveryRecord && tokenUrl.origin !== recoveryRecord.endpoint.origin) {
        throw new Error('工作台地址已变化，请重新打开。')
      }
      const currentRuntimeUrl = legacyRuntimeUrl(tokenUrl.toString())
      const previousRuntimeUrl = cached && (cached.legacyRuntimeUrl
        || (cached.legacyTokenUrl && legacyRuntimeUrl(cached.legacyTokenUrl)))
      const runtimeChanged = !cached || previousRuntimeUrl !== currentRuntimeUrl || options.forceBootstrapRevision === true
      const bootstrapUrl = runtimeChanged ? new URL(tokenUrl) : new URL(cached.legacyTokenUrl)
      if (runtimeChanged) {
        const next = new URL(legacyGuestNext(cached), tokenUrl.origin)
        next.searchParams.set('tether_auth_recovery', '1')
        bootstrapUrl.searchParams.set('next', next.pathname + next.search)
      }
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      const sourceDeviceId = modernOwnerProof ? options.sourceDeviceId : localDeviceId
      if (typeof sourceDeviceId !== 'string' || !sourceDeviceId) throw new Error('本机设备身份尚未就绪。')

      let sourceRoute = null
      if (localLoopback) {
        // The APP's own node is reachable on 127.0.0.1; no mesh route proof is required.
      } else {
        let networks
        if (modernOwnerProof) {
          networks = modernOwnerProof.networks
        } else {
        const networksResponse = await loginSession.fetch(new URL('/api/networks', base).toString(), {
          method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error', signal
        })
        let networksPayload
        try { networksPayload = await networksResponse.json() } catch (_) { throw new Error('Controller 返回了无效的网络目录。') }
        if (!networksResponse.ok) {
          const detail = networksPayload && networksPayload.detail
          const error = new Error((detail && detail.error) || (typeof detail === 'string' && detail)
            || (networksPayload && networksPayload.error) || ('网络目录请求失败（HTTP ' + networksResponse.status + '）。'))
          error.status = networksResponse.status
          error.code = detail && detail.code || networksPayload && networksPayload.code
          throw error
        }
        networks = Array.isArray(networksPayload) ? networksPayload
          : networksPayload && Array.isArray(networksPayload.networks) ? networksPayload.networks : null
          }
          if (!networks) throw new Error('Controller 返回了无效的网络目录。')
          const readyNetworks = networks.filter((item) => item && item.state === 'ready')
          const network = readyNetworks.find((item) => {
            if (typeof item.network_id !== 'string' || !item.network_id
                || !Array.isArray(item.devices)) return false
            const source = item.devices.find((device) => device && device.device_id === sourceDeviceId && device.state === 'ready')
            const target = item.devices.find((device) => device && device.device_id === targetId && device.state === 'ready')
            return !!source && !!target && target.service_ip === tokenUrl.hostname
          })
          if (network) {
            sourceRoute = validateSourceRoute(await getSourceRoute(network.network_id, sourceDeviceId),
              network.network_id, sourceDeviceId)
          } else if (modernOwnerProof) {
            if (modernOwnerProof.directHost !== tokenUrl.hostname) {
              throw new Error('目标 Codeg 状态 URL 与已鉴权的 EasyTier 地址不匹配。')
            }
          } else {
            const stateResponse = await loginSession.fetch(new URL('/api/state', base).toString(), {
              method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error', signal
            })
            let state
            try { state = await stateResponse.json() } catch (_) { throw new Error('Controller 返回了无效的设备快照。') }
            if (!stateResponse.ok) throw new Error('Controller 无法验证目标设备的旧网络地址。')
            const target = Array.isArray(state && state.devices)
              ? state.devices.find((item) => item && item.device_id === targetId && item.online === true) : null
            const legacyHost = target && target.capabilities && target.capabilities.direct_api
              && target.capabilities.direct_api.host
            if (legacyHost !== tokenUrl.hostname || !hasLocalEasyTierRoute(tokenUrl.hostname)) {
              throw new Error('目标 Codeg 未通过已鉴权的旧 EasyTier 网络检查。')
            }
          }
        }
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      const partition = 'persist:tether-wb-' + sha256(key + '\u0000' + generation + '\u0000legacy-codeg').slice(0, 40)
      checkRecovery()
      serviceSession = getServiceSession(partition)
      if (!serviceSession || typeof serviceSession.fetch !== 'function') throw new Error('Electron 服务隔离会话不可用。')
      managedSessions.add(serviceSession)
      installLegacyOriginGuard(serviceSession, tokenUrl)
      if (sourceRoute) await configureSocksProxy(serviceSession, sourceRoute)
      else await resetServiceSession(serviceSession)
      checkRecovery()
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      const grantId = crypto.randomUUID()
      const endpoint = new URL('/', tokenUrl)
      const effectiveGrantId = cached ? cached.grantId : grantId
      const bootstrapRevision = cached
        ? (cached.bootstrapRevision || 0) + (runtimeChanged ? 1 : 0)
        : 1
      const publicResult = { targetId, serviceId: 'codeg', grantId: effectiveGrantId, endpoint: endpoint.toString(),
        partition, legacy: true, bootstrapRevision, managedBootstrap: true }
      // legacy marks the existing token-URL bootstrap flow, not the target Node version.
      active.set(key, { actorId, targetId, serviceId: 'codeg', generation, legacy: true,
        grantId: effectiveGrantId, endpoint, legacyRuntimeUrl: currentRuntimeUrl,
        legacyTokenUrl: bootstrapUrl.toString(), bootstrapRevision,
        guest: runtimeChanged ? { contents: null, prepared: false } : cached.guest,
        serviceSession, sourceRoute, partition, public: publicResult, viewTimer: null,
        refreshOptions: { allowModernLocal, allowModernOwnedEasyTier,
          sourceDeviceId: allowModernOwnedEasyTier ? options.sourceDeviceId : '' } })
      logSafe(cached ? 'native-workbench-refresh-legacy' : 'native-workbench-open-legacy',
        { targetId, serviceId: 'codeg' })
      return publicResult
    } catch (error) {
      incompatibleCatalogs.delete(tupleKey(actorId, targetId, 'catalog'))
      if (serviceSession && !cached) {
        try {
          await resetServiceSession(serviceSession)
          // Keep the HTTP cache (stable partition) and only drop credentials.
          if (typeof serviceSession.clearStorageData === 'function') await serviceSession.clearStorageData()
        } catch (_) { /* no legacy session data may survive */ }
      }
      throw error
    }
  }

  function managedGuestRecord(contents) {
    if (!contents || !contents.session || typeof contents.getURL !== 'function') throw new TypeError('invalid guest contents')
    if (!managedSessions.has(contents.session)) return null
    const records = [...active.values()].filter((item) => item.serviceSession === contents.session)
    if (records.length !== 1) throw new Error('工作台 guest 与活动授权不匹配。')
    const record = records[0]
    const currentUrl = String(contents.getURL() || '')
    // A freshly attached webview reports about:blank (or an empty URL) before
    // its first navigation commits. Destroying it here blanked every modern
    // mesh DSH surface; the attach policy and the navigation guards already
    // pin the guest to this grant's origin once it actually navigates.
    if (currentUrl === '' || currentUrl === 'about:blank') return record
    if (record.dshSurface === true) {
      let committedUrl
      try { committedUrl = new URL(currentUrl) } catch (_) { throw new Error('工作台 guest 与活动授权不匹配。') }
      if (!record.endpoint || committedUrl.origin !== record.endpoint.origin) {
        throw new Error('工作台 guest 与活动授权不匹配。')
      }
      return record
    }
    let guestUrl
    if (record.legacy === true && (currentUrl === '' || currentUrl === 'about:blank')) return record
    try { guestUrl = new URL(currentUrl) } catch (_) { throw new Error('工作台 guest 与活动授权不匹配。') }
    if (guestUrl.href !== 'about:blank'
        && ((guestUrl.protocol !== 'http:' && guestUrl.protocol !== 'https:')
          || !record.endpoint || record.endpoint.origin !== guestUrl.origin)) {
      throw new Error('工作台 guest 与活动授权不匹配。')
    }
    return record
  }

  function guestPolicy(contents) {
    const record = managedGuestRecord(contents)
    if (!record) return { managed: false }
    if (record.dshSurface === true) {
      return { managed: true, serviceId: 'dsh-native', endpoint: record.endpoint.href,
        localSurface: record.localSurface === true }
    }
    return { managed: true, serviceId: record.serviceId }
  }

  function allowCodegBrowserAuth(contents) {
    const record = managedGuestRecord(contents)
    if (record?.serviceId !== 'codeg'
        || !allowCodegPreload({ partition: record.partition, src: contents.getURL() })) return null
    return record
  }

  async function prepareGuest(contents) {
    const record = managedGuestRecord(contents)
    if (!record) return { managed: false, prepared: false }
    if (record.dshSurface === true) return { managed: true, prepared: false }
    if (record.legacy !== true) return { managed: true, prepared: false }
    const guest = record.guest
    if (guest.contents === contents) return { managed: true, prepared: false }
    if (typeof contents.loadURL !== 'function') throw new Error('工作台 guest 无法加载目标页面。')
    guest.contents = contents
    guest.prepared = false
    try {
      await contents.loadURL(record.legacyTokenUrl)
    } catch (error) {
      const sameOriginRedirectAbort = (error?.code === 'ERR_ABORTED' || error?.errno === -3
        || /ERR_ABORTED|\(-3\)/i.test(String(error?.message || '')))
        && (() => {
          try {
            const cur = String(contents.getURL() || '')
            return cur === '' || cur === 'about:blank' || new URL(cur).origin === record.endpoint.origin
          } catch (_) { return false }
        })()
      if (!sameOriginRedirectAbort) {
        if (guest.contents === contents) guest.contents = null
        throw error
      }
    }
    if (guest.contents === contents) guest.prepared = true
    return { managed: true, prepared: true }
  }

  async function openCodegSettings(targetId) {
    if (typeof targetId !== 'string' || !targetId) throw new TypeError('invalid target')
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId || clearingActors.has(actorId)) throw new Error('工作台账号未就绪')
    const generation = actorGenerations.get(actorId) || 0
    const key = tupleKey(actorId, targetId, 'codeg')
    const current = () => !clearingActors.has(actorId) && generation === (actorGenerations.get(actorId) || 0)
    const cached = active.get(key)
    if (cached?.generation === generation) return cached.public
    const serviceCatalog = await catalog(targetId)
    if (!current() || await getActorId(targetId) !== actorId) throw new Error('工作台账号已变化')
    const opened = serviceCatalog.legacy ? await openLegacyCodeg(targetId, { expectedActorId: actorId, expectedGeneration: generation })
      : await open(targetId, 'codeg', serviceCatalog)
    if (!current() || active.get(key)?.public !== opened) throw new Error('工作台授权已变化')
    return opened
  }

  async function prepareSettingsGuest(contents, url) {
    const record = managedGuestRecord(contents)
    if (record?.serviceId !== 'codeg' || url.origin !== record.endpoint.origin
        || url.pathname !== '/tether-preferences') throw new Error('无效的工作台设置入口')
    if (!record.legacy) return
    const bootstrap = new URL(record.legacyTokenUrl)
    bootstrap.searchParams.set('next', url.pathname + url.search)
    await contents.loadURL(bootstrap.href)
  }

  async function recoverGuestAuth(contents, eventUrl, isMainFrame) {
    if (!isMainFrame || guestAuthReopenInFlight.has(contents)) return false
    let record
    let explicitReopen
    try {
      record = managedGuestRecord(contents)
      const url = new URL(eventUrl)
      explicitReopen = url.hash === CODEG_WORKBENCH_REOPEN_HASH
      if (!record?.legacy || record.serviceId !== 'codeg' || !record.guest.prepared
          || record.guest.contents !== contents || contents.getURL() !== eventUrl
          || url.origin !== record.endpoint.origin || !['/workspace', '/workspace/'].includes(url.pathname)
          || url.searchParams.get('tether_auth_recovery') !== '1'
          || (!explicitReopen && (url.hash !== CODEG_AUTH_RECOVERY_HASH || guestAuthRecoveryAttempted.has(contents)))) return false
    } catch (_) { return false }

    if (!explicitReopen) guestAuthRecoveryAttempted.add(contents)
    guestAuthReopenInFlight.add(contents)
    const signal = AbortSignal.timeout(6000)
    try {
      const reopened = await openLegacyCodeg(record.targetId, {
        expectedActorId: record.actorId, expectedGeneration: record.generation,
        recoveryRecord: record, recoveryGuest: contents, recoveryGuestUrl: eventUrl,
        forceBootstrapRevision: true, signal
      })
      signal.throwIfAborted()
      const current = managedGuestRecord(contents)
      if (!reopened || !current || current.public !== reopened || current.grantId !== record.grantId
          || current.bootstrapRevision <= record.bootstrapRevision || contents.getURL() !== eventUrl) return false
      // Navigation starts here. The fresh document reconnects itself; don't
      // wait for page load or replay any failed guest command in this handler.
      void prepareGuest(contents).catch(() => {
        // If navigation failed before leaving the dialog, let its button try again.
        if (!current.guest.contents) {
          try {
            if (managedGuestRecord(contents)?.guest === current.guest && contents.getURL() === eventUrl) {
              current.guest.contents = contents
              current.guest.prepared = true
            }
          } catch (_) { /* guest detached */ }
        }
        logSafe('native-workbench-auth-bootstrap-failed', { targetId: record.targetId, serviceId: 'codeg' })
      })
      return true
    } catch (_) {
      logSafe('native-workbench-auth-recovery-unavailable', { targetId: record.targetId, serviceId: 'codeg' })
      return false
    } finally {
      guestAuthReopenInFlight.delete(contents)
    }
  }

  async function close(targetId, serviceId, grantId) {
    const actorId = await getActorId(targetId)
    const key = tupleKey(actorId, targetId, serviceId)
    const record = active.get(key)
    const recordGrantId = record && record.legacy === true ? record.grantId : record && record.descriptor && record.descriptor.grant_id
    if (!record || !grantId || recordGrantId !== grantId) throw new Error('找不到本次工作台授权视图。')
    return closeRecord(key, record)
  }

  function closeRecord(key, record) {
    if (record.closing) return record.closing
    const closing = Promise.resolve().then(() => releaseRecord(key, record))
    record.closing = closing
    return closing
  }

  async function releaseRecord(key, record) {
    const { actorId, targetId, serviceId } = record
    const grantId = record.legacy === true ? record.grantId : record.descriptor.grant_id
    cancelDshAccountLogin(grantId)
    if (record.viewTimer) { clearInterval(record.viewTimer); record.viewTimer = null }
    if (record.legacy === true) {
      incompatibleCatalogs.delete(tupleKey(actorId, targetId, 'catalog'))
      recentCatalogs.delete(tupleKey(actorId, targetId, 'catalog'))
      try {
        await resetServiceSession(record.serviceSession)
        // Keep DSH login cookies and the cache. Explicit logout wipes full storage.
        await clearGatewayCookiesOnly(record.serviceSession)
      } finally { if (active.get(key) === record) active.delete(key) }
      logSafe('native-workbench-close-legacy', { targetId, serviceId })
      return { targetId, serviceId, state: 'closed' }
    }
    try {
      await postJson(loginSession.fetch.bind(loginSession), apiUrl(base, targetId, 'service_close'), { grant_id: grantId })
    } catch (error) {
      record.closing = null
      try { await view(targetId, serviceId, true) } catch (_) { /* retain the original close error */ }
      throw error
    }
    try {
      incompatibleCatalogs.delete(tupleKey(actorId, targetId, 'catalog'))
      recentCatalogs.delete(tupleKey(actorId, targetId, 'catalog'))
      await resetServiceSession(record.serviceSession)
      await clearGatewayCookiesOnly(record.serviceSession)
    } finally { if (active.get(key) === record) active.delete(key) }
    logSafe('native-workbench-close', { targetId, serviceId })
    return { targetId, serviceId, state: 'closed' }
  }

  function viewPing(record) {
    return record.serviceSession.fetch(new URL('/__tether/view', record.endpoint).toString(), {
      method: 'POST', headers: { 'Origin': record.endpoint.origin, 'Cache-Control': 'no-store' }, redirect: 'error'
    }).then((response) => {
      if (!response.ok) throw new Error('工作台视图续联失败（HTTP ' + response.status + '）。')
    })
  }

  // Extend the service lease once it runs low. The Node sweeps workers at the
  // one hour lease boundary, which used to cut long agent sessions mid-turn.
  async function renewLease(record) {
    if (!record || record.legacy === true || record.dshSurface === true) return
    if (!Number.isFinite(record.leaseExpiresAt) || record.leaseExpiresAt - Date.now() > RENEW_WINDOW_MS) return
    if (!record.lastUiAt || Date.now() - record.lastUiAt > UI_ACTIVE_WINDOW_MS) return
    try {
      const result = await postJson(loginSession.fetch.bind(loginSession),
        apiUrl(base, record.targetId, 'service_renew'), { grant_id: record.descriptor.grant_id })
      const expires = expiryMillis(result && result.lease_expires_at)
      if (Number.isFinite(expires) && expires > record.leaseExpiresAt) record.leaseExpiresAt = expires
      logSafe('native-workbench-renew', { targetId: record.targetId, serviceId: record.serviceId })
    } catch (error) {
      logSafe('native-workbench-renew-error', { targetId: record.targetId, serviceId: record.serviceId })
    }
  }

  function startHeartbeat(record) {
    if (!record || record.legacy === true || record.dshSurface === true) return
    if (record.viewTimer) return
    const timer = setInterval(() => {
      if (active.get(tupleKey(record.actorId, record.targetId, record.serviceId)) !== record) {
        clearInterval(timer)
        return
      }
      void viewPing(record).catch((error) => logSafe('native-workbench-view-error',
        { targetId: record.targetId, serviceId: record.serviceId }))
      void renewLease(record)
    }, VIEW_HEARTBEAT_MS)
    if (typeof timer.unref === 'function') timer.unref()
    record.viewTimer = timer
  }

  async function view(targetId, serviceId, visible) {
    const actorId = await getActorId(targetId)
    const record = active.get(tupleKey(actorId, targetId, serviceId))
    if (!record) throw new Error('工作台授权不存在或已关闭。')
    if (record.legacy === true) {
      if (record.viewTimer) { clearInterval(record.viewTimer); record.viewTimer = null }
      return { targetId, serviceId, visible: !!visible }
    }
    record.lastUiAt = Date.now()
    if (visible) {
      try {
        await viewPing(record)
      } catch (error) {
        startHeartbeat(record)
        throw error
      }
    }
    startHeartbeat(record)
    return { targetId, serviceId, visible: !!visible }
  }

  async function requestFiles(request) {
    if (!request || typeof request !== 'object' || typeof request.targetId !== 'string'
        || !request.targetId || !FILE_OPERATIONS.has(request.operation)) {
      throw new TypeError('invalid files request')
    }
    const { targetId, operation } = request
    if (typeof request.path !== 'string' && !['drives', 'workspaces'].includes(operation)) {
      throw new TypeError('invalid files path')
    }
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId) throw new Error('Controller 登录身份尚未就绪。')
    const generation = actorGenerations.get(actorId) || 0
    const rootOperation = ['drives', 'workspaces'].includes(operation)
    const legacyOperation = rootOperation || operation === 'list'
    let classifiedCatalog = null
    let legacyEntry = legacyOperation ? legacyCatalogEntry(actorId, targetId) : null
    if (legacyOperation && !legacyEntry) {
      classifiedCatalog = await catalog(targetId)
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      if (classifiedCatalog.legacy === true) legacyEntry = legacyCatalogEntry(actorId, targetId)
    }
    if (operation === 'list' && legacyEntry) {
      const response = await loginSession.fetch(apiUrl(base, targetId, 'list'), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ path: request.path }), redirect: 'error'
      })
      let result
      try { result = await response.json() } catch (_) { throw new Error('Controller 返回了无效的旧节点文件响应。') }
      if (!response.ok) {
        const detail = result && result.detail
        const error = new Error((detail && detail.error) || (typeof detail === 'string' && detail)
          || (result && result.error) || ('旧节点文件请求失败（HTTP ' + response.status + '）。'))
        error.status = response.status
        error.code = detail && detail.code || result && result.code
        throw error
      }
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)
          || (Object.hasOwn(result, 'device_id') && result.device_id !== targetId)
          || typeof result.path !== 'string' || !Array.isArray(result.entries)
          || !result.entries.every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
            && typeof entry.name === 'string' && typeof entry.path === 'string' && typeof entry.dir === 'boolean')) {
        throw new Error('Controller 返回了无效的旧节点文件响应。')
      }
      return { targetId, status: response.status, body: { ...result, writable: false } }
    }
    if (rootOperation && legacyEntry) {
      const url = new URL('/api/devices/' + encodeURIComponent(targetId) + '/' + operation, base)
      const response = await loginSession.fetch(url.toString(), {
        method: 'GET', headers: { 'Cache-Control': 'no-store' }, redirect: 'error'
      })
      let result
      try { result = await response.json() } catch (_) { throw new Error('Controller 返回了无效的旧节点文件响应。') }
      if (!response.ok) {
        const detail = result && result.detail
        const error = new Error((detail && detail.error) || (typeof detail === 'string' && detail)
          || (result && result.error) || ('旧节点文件请求失败（HTTP ' + response.status + '）。'))
        error.status = response.status
        error.code = detail && detail.code || result && result.code
        throw error
      }
      if ((actorGenerations.get(actorId) || 0) !== generation || clearingActors.has(actorId)) {
        throw new Error('工作台账号已切换，请重新打开服务。')
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)
          || (result.device_id && result.device_id !== targetId) || !Array.isArray(result[operation])) {
        throw new Error('Controller 返回了无效的旧节点文件响应。')
      }
      return { targetId, status: response.status, body: result }
    }
    await open(targetId, 'files', classifiedCatalog)
    const key = tupleKey(actorId, targetId, 'files')
    const record = active.get(key)
    if (!record || record.actorId !== actorId || record.targetId !== targetId || record.serviceId !== 'files') {
      throw new Error('目标文件服务授权不可用。')
    }
    let url
    let method
    const headers = { 'Origin': record.endpoint.origin, 'Sec-Fetch-Site': 'same-origin', 'Cache-Control': 'no-store' }
    let body
    const jsonOperation = ['list', 'drives', 'workspaces', 'stat', 'fingerprint', 'preview', 'mkdir', 'rename', 'delete', 'copy']
    if (jsonOperation.includes(operation)) {
      method = 'POST'
      url = new URL('/api/files/v1/' + operation, record.endpoint)
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(request.body || (request.path ? { path: request.path } : {}))
    } else if (operation === 'preview_content') {
      method = 'GET'
      url = new URL('/api/files/v1/preview/content', record.endpoint)
      url.searchParams.set('path', request.path)
      if (request.body && request.body.version) url.searchParams.set('version', String(request.body.version))
    } else if (operation === 'content_get') {
      method = 'GET'
      url = new URL('/api/files/v1/content', record.endpoint)
      url.searchParams.set('path', request.path)
      const params = request.body || {}
      if (Number.isInteger(params.offset) && params.offset >= 0) url.searchParams.set('offset', String(params.offset))
      if (Number.isInteger(params.limit) && params.limit >= 0) url.searchParams.set('limit', String(params.limit))
      if (typeof params.range === 'string' && /^bytes=\d+-\d*$/.test(params.range)) headers.Range = params.range
    } else {
      method = 'PUT'
      url = new URL('/api/files/v1/content', record.endpoint)
      url.searchParams.set('path', request.path)
      const expectedVersion = String(request.expectedVersion || '')
      if (expectedVersion !== 'absent' && !/^[a-f0-9]{64}$/i.test(expectedVersion)) {
        throw new TypeError('invalid expected file version')
      }
      if (!TEXT_ENCODINGS.has(request.encoding) || !NEWLINE_MODES.has(request.newline)) {
        throw new TypeError('invalid text encoding or newline mode')
      }
      headers['Content-Type'] = 'application/octet-stream'
      headers['X-Tether-Expected-Version'] = expectedVersion
      headers['X-Tether-Text-Encoding'] = request.encoding
      headers['X-Tether-Newline'] = request.newline
      body = bytesFromRequest(request.bytes)
      if (!body && typeof request.text === 'string' && request.encoding === 'utf-8') body = Buffer.from(request.text, 'utf8')
      if (!body) throw new TypeError('file content must be encoded bytes')
    }
    const response = await record.serviceSession.fetch(url.toString(), { method, headers, body,
      redirect: 'error' })
    if (operation === 'content_get' || operation === 'preview_content') {
      if (!response.ok) {
        let detail = {}
        try { detail = await response.json() } catch (_) { /* preserve HTTP status */ }
        const error = new Error((detail && detail.detail && detail.detail.error) || detail.error ||
          ('目标文件服务请求失败（HTTP ' + response.status + '）。'))
        error.status = response.status
        error.code = detail && detail.detail && detail.detail.code || detail.code
        throw error
      }
      return { targetId, status: response.status, etag: response.headers.get('etag'),
        contentType: response.headers.get('content-type'), bytes: await response.arrayBuffer() }
    }
    let result = {}
    try { result = response.status === 204 ? {} : await response.json() } catch (_) { /* report controlled JSON error below */ }
    if (!response.ok) {
      const detail = result && result.detail
      const error = new Error((detail && detail.error) || (typeof detail === 'string' && detail) ||
        result.error || ('目标文件服务请求失败（HTTP ' + response.status + '）。'))
      error.status = response.status
      error.code = detail && detail.code || result.code
      throw error
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('目标文件服务返回了无效JSON。')
    if (result.target_id && result.target_id !== targetId) throw new Error('目标文件服务返回了其他设备的数据。')
    return { targetId, status: response.status, body: result }
  }

  function allowGuest(partition, url) {
    if (typeof partition !== 'string' || !partition || typeof url !== 'string') return false
    let parsed
    try {
      parsed = new URL(url)
    } catch (_) { return false }
    for (const record of active.values()) {
      if (record.closing || record.partition !== partition || record.endpoint.origin !== parsed.origin) continue
      if (record.dshSurface === true) {
        if (parsed.pathname === '/tether-connect') return false
        if (record.localSurface === true) {
          const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname.toLowerCase())
          return parsed.protocol === 'http:' && loopback && !parsed.username && !parsed.password
        }
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password
      }
      if (record.legacy === true) return parsed.protocol === 'http:' && !parsed.username && !parsed.password
      return parsed.protocol === 'https:'
    }
    return false
  }

  function allowCodegPreload(params) {
    const { partition, src } = params || {}
    if (!allowGuest(partition, src)) return false
    const origin = new URL(src).origin
    const records = [...active.values()].filter((record) =>
      record.partition === partition && record.endpoint.origin === origin)
    const [record] = records
    return records.length === 1 && record.serviceId === 'codeg'
      && !clearingActors.has(record.actorId)
      && record.generation === (actorGenerations.get(record.actorId) || 0)
  }

  async function clearActor(actorId) {
    if (typeof actorId !== 'string' || !actorId) throw new TypeError('invalid actor')
    clearingActors.add(actorId)
    for (const attempt of codexLogins.values()) {
      if (!attempt.actorId || attempt.actorId === actorId) void attempt.cancel()
    }
    for (const attempt of qoderLogins.values()) {
      if (!attempt.actorId || attempt.actorId === actorId) void attempt.cancel()
    }
    for (const record of active.values()) {
      if (record.actorId === actorId && record.grantId) cancelDshAccountLogin(record.grantId)
    }
    actorGenerations.set(actorId, (actorGenerations.get(actorId) || 0) + 1)
    const pendingOpens = [...pending.entries()]
      .filter(([key]) => key.startsWith(actorId + '\u0000'))
      .map(([, opening]) => opening)
    for (const opening of pendingOpens) if (typeof opening.cancel === 'function') opening.cancel()
    await Promise.allSettled(pendingOpens)
    const records = [...active.entries()].filter(([, record]) => record.actorId === actorId)
    for (const [key, record] of records) {
      if (record.viewTimer) clearInterval(record.viewTimer)
      active.delete(key)
    }
    const results = await Promise.all(records.map(async ([, record]) => {
      const errors = []
      if (record.legacy !== true) {
        try {
          await postJson(loginSession.fetch.bind(loginSession),
            apiUrl(base, record.targetId, 'service_revoke'), {
              grant_id: record.descriptor.grant_id, operation_id: record.operationId
            })
        } catch (error) {
          errors.push('revoke_failed')
        }
      }
      try {
        const serviceSession = record.serviceSession || getServiceSession(record.partition)
        if (!serviceSession) throw new Error('session unavailable')
        await resetServiceSession(serviceSession)
        if (typeof serviceSession.clearStorageData === 'function') await serviceSession.clearStorageData()
      } catch (_) {
        errors.push('storage_clear_failed')
      }
      return errors
    }))
    const errors = results.flat()
    for (const key of incompatibleCatalogs.keys()) if (key.startsWith(actorId + '\u0000')) incompatibleCatalogs.delete(key)
    for (const key of recentCatalogs.keys()) if (key.startsWith(actorId + '\u0000')) recentCatalogs.delete(key)
    for (const key of operationIds.keys()) if (key.startsWith(actorId + '\u0000')) operationIds.delete(key)
    if (revocationFailures.has(actorId)) errors.push('revoke_failed')
    revocationFailures.delete(actorId)
    clearingActors.delete(actorId)
    logSafe('native-workbench-clear-actor', { count: records.length, failed: errors.length })
    return { ok: errors.length === 0, cleared: records.length, errors }
  }

  const codexLogins = new Map()

  async function startCodexAccountLogin(targetId, profile, mode, requestId, openAuthorization) {
    if (typeof targetId !== 'string' || !targetId || targetId.length > 200) throw new Error('invalid target')
    if (typeof profile !== 'string' || profile.length > 128 || !['device', 'loopback'].includes(mode)) throw new Error('invalid login')
    if (typeof requestId !== 'string' || !/^[\w-]{1,128}$/.test(requestId) || codexLogins.has(requestId)) throw new Error('invalid request')
    const attempt = { targetId, actorId: '', loginId: '', server: null, authorization: null,
      timer: null, state: '', callback: null, consumed: false }
    const call = (action, args) => nodeCall(targetId, 'agents_account_login_' + action,
      args, { signal: AbortSignal.timeout(24_000) })
    const isCurrent = () => codexLogins.get(requestId) === attempt
    const stop = async () => {
      if (isCurrent()) codexLogins.delete(requestId)
      clearTimeout(attempt.timer)
      attempt.server?.close()
      const authorization = attempt.authorization
      attempt.authorization = null
      authorization?.close()
      if (attempt.loginId) {
        const loginId = attempt.loginId
        attempt.loginId = ''
        await call('cancel', { login_id: loginId }).catch(() => {})
      }
    }
    attempt.cancel = stop
    codexLogins.set(requestId, attempt)
    // The guest waits 35s for startup. Ignore late replies and cancel the exact target login.
    attempt.timer = setTimeout(() => void stop(), 28_000)
    try {
      attempt.actorId = await getActorId(targetId)
      if (!attempt.actorId || !isCurrent()) throw new Error('cancelled')
      const remoteLoopback = mode === 'loopback' && targetId !== await getLocalDeviceId()
      if (!isCurrent()) throw new Error('cancelled')
      // The target must have a working Codex CLI before the operator opens a
      // browser or reserves its own callback port.
      const result = await call('start', { id: 'codex', profile, mode })
      if (result?.device_id !== targetId || typeof result.loginId !== 'string' || !result.loginId) throw new Error('invalid target')
      attempt.loginId = result.loginId
      if (!isCurrent() || result.mode !== mode) throw new Error('cancelled')
      if (remoteLoopback) {
        attempt.server = http.createServer(async (req, res) => {
          const end = (status, text) => res.writeHead(status, {
            'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer', Connection: 'close',
          }).end(text)
          const origin = attempt.callback?.origin
          if (!origin) return end(400, 'Invalid callback')
          let url
          try { url = new URL(req.url, origin) } catch (_) { return end(400, 'Invalid callback') }
          const code = url.searchParams.get('code')
          const state = url.searchParams.get('state')
          if (req.method !== 'GET' || req.headers.host !== attempt.callback.host || !req.url.startsWith('/auth/callback?')
              || url.origin !== origin || url.pathname !== '/auth/callback' || url.hash
              || !isCurrent() || !attempt.state || attempt.state !== state
              || [...url.searchParams].length !== 2 || !code || code.length > 2048) {
            return end(400, 'Invalid callback')
          }
          if (attempt.consumed) return end(410, 'Callback already received')
          attempt.consumed = true
          try {
            const result = await call('callback', { login_id: attempt.loginId, code, state })
            if (result.device_id !== targetId || result.loginId !== attempt.loginId
                || !['pending', 'success'].includes(result.status)) throw new Error('callback not confirmed')
            end(200, 'Return to Tether to check the target Codex account.')
            attempt.server.close()
          } catch (_) {
            end(400, 'The target Codex did not confirm the callback.')
            void stop()
          }
        })
        await new Promise((done, fail) => {
          attempt.server.once('error', fail)
          attempt.server.listen(1455, '127.0.0.1', done)
        })
      }
      if (!isCurrent()) throw new Error('cancelled')
      const url = new URL(result.url)
      if (mode === 'loopback') {
        attempt.state = url.searchParams.get('state')
        const redirectUri = url.searchParams.get('redirect_uri')
        if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/oauth/authorize' || url.hash
            || url.username || url.password || !attempt.state
            || !['http://127.0.0.1:1455/auth/callback', 'http://localhost:1455/auth/callback'].includes(redirectUri)) {
          throw new Error('invalid redirect')
        }
        if (remoteLoopback) attempt.callback = new URL(redirectUri)
      } else if (result.url !== 'https://auth.openai.com/codex/device' || !result.code) {
        throw new Error('invalid device challenge')
      }
      attempt.authorization = await openAuthorization(url.href, {
        agentId: 'codex',
        callbackUrl: mode === 'loopback' ? url.searchParams.get('redirect_uri') : undefined,
        onCancel: () => { if (isCurrent()) void stop() }
      })
      if (!isCurrent()) throw new Error('cancelled')
      clearTimeout(attempt.timer)
      attempt.timer = setTimeout(() => void stop(), 300_000)
      return { mode, status: 'pending', loginId: attempt.loginId, profileId: result.profileId,
        ...(mode === 'device' && { code: result.code }) }
    } catch (error) {
      void stop()
      if (error.code === 'EADDRINUSE') throw new Error('主控设备的 1455 端口正在使用，请完成该登录后重试或改用设备码。')
      if (error.code === 'codex_cli_missing') throw new Error('目标设备未安装 Codex CLI，请按安装指南在该设备上安装。')
      if (error.code === 'codex_callback_busy') throw new Error('目标 Codex 的 1455 端口正在使用，请完成目标设备上已有的登录后重试或改用设备码。')
      if (mode === 'loopback') throw new Error('未能发起 Codex 授权，请检查目标设备的 Codex 或尝试设备码。')
      throw new Error('未能取得 Codex 设备码，请改用添加账号，或检查目标 Codex 与账户的设备码登录设置。')
    }
  }

  async function cancelCodexAccountLogin(targetId, requestId) {
    const attempt = codexLogins.get(requestId)
    if (attempt?.targetId === targetId) await attempt.cancel()
  }

  const qoderLogins = new Map()
  const qoderLoginOrigins = {
    cn: 'https://qoder.cn',
    international: 'https://qoder.com'
  }

  async function startQoderAccountLogin(targetId, requestId, openAuthorization) {
    if (typeof targetId !== 'string' || !targetId || targetId.length > 200) throw new Error('invalid target')
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(requestId)
        || qoderLogins.has(requestId) || typeof openAuthorization !== 'function') {
      throw new Error('invalid login request')
    }
    const attempt = { targetId, actorId: '', dispatched: false, authorization: null, timer: null }
    const isCurrent = () => qoderLogins.get(requestId) === attempt
    const call = (action) => nodeCall(targetId, 'agents_qoder_auth', { action, login_id: requestId }, {
      signal: AbortSignal.timeout(18_000)
    })
    const finish = async (cancelTarget) => {
      if (!isCurrent()) return
      qoderLogins.delete(requestId)
      clearTimeout(attempt.timer)
      try { attempt.authorization?.close() } catch (_) { /* still cancel the target login */ }
      if (cancelTarget && attempt.dispatched) await call('cancel').catch(() => {})
    }
    attempt.cancel = () => finish(true)
    qoderLogins.set(requestId, attempt)
    attempt.timer = setTimeout(() => void attempt.cancel(), 28_000)
    attempt.timer.unref?.()
    try {
      attempt.actorId = await getActorId(targetId)
      if (!isCurrent() || !attempt.actorId || clearingActors.has(attempt.actorId)) throw new Error('stale actor')
      attempt.dispatched = true
      const result = await call('start')
      if (!isCurrent()) throw new Error('cancelled')
      if (result?.device_id !== targetId || result.loginId !== requestId
          || !['pending', 'success', 'cancelled', 'error'].includes(result.status)) {
        throw new Error('invalid target receipt')
      }
      const { status, region } = result
      const knownRegion = Object.hasOwn(qoderLoginOrigins, region)
      if ((status === 'pending' || status === 'success' || region !== undefined) && !knownRegion) {
        throw new Error('invalid region')
      }
      const receipt = { device_id: targetId, loginId: requestId, status, ...(knownRegion ? { region } : {}) }
      if (status !== 'pending') {
        await finish(false)
        return receipt
      }
      if (typeof result.url !== 'string' || result.url.length > 4096) throw new Error('invalid authorization URL')
      const url = new URL(result.url)
      if (url.origin !== qoderLoginOrigins[region] || url.pathname !== '/device/selectAccounts'
          || url.username || url.password || url.hash) {
        throw new Error('invalid authorization URL')
      }
      const authorization = await openAuthorization(url.href, {
        agentId: 'qoder',
        onCancel: () => { if (isCurrent()) void attempt.cancel() }
      })
      if (!isCurrent()) {
        authorization?.close()
        throw new Error('cancelled')
      }
      attempt.authorization = authorization
      clearTimeout(attempt.timer)
      attempt.timer = setTimeout(() => void attempt.cancel(), 300_000)
      attempt.timer.unref?.()
      return receipt
    } catch (_) {
      void attempt.cancel()
      throw new Error('未能发起 Qoder 授权，请检查目标设备后重试。')
    }
  }

  async function cancelQoderAccountLogin(targetId, requestId) {
    const attempt = qoderLogins.get(requestId)
    if (attempt?.targetId === targetId) await attempt.cancel()
  }

  async function cancelQoderAccountLogins() {
    await Promise.all([...qoderLogins.values()].map((attempt) => attempt.cancel()))
  }

  const dshAccountLogins = new Map()

  function findDshAccountRecord(actorId, targetId, grantId) {
    if (!grantId) return null
    const actors = [actorId]
    if (targetId && actorId !== 'local:' + targetId) actors.push('local:' + targetId)
    for (const candidateActor of actors) {
      const hit = ['dsh-native', 'dsh'].map((id) => active.get(tupleKey(candidateActor, targetId, id)))
        .find((item) => item && (candidateActor === actorId || item.localSurface === true)
          && (item.grantId === grantId || item.descriptor?.grant_id === grantId))
      if (hit) return hit
    }
    return null
  }

  async function resolveDshAccountRecord(actorId, targetId, grantId, instance) {
    const tracked = findDshAccountRecord(actorId, targetId, grantId)
    if (tracked) return tracked
    if (typeof grantId === 'string' && grantId.startsWith('local:') && hasLocalNodeApi()
        && targetId === await getLocalDeviceId()
        && instance?.profile && Number.isInteger(instance?.pid) && Number.isInteger(instance?.port)) {
      return {
        localSurface: true,
        ephemeralLocal: true,
        serviceId: 'dsh-native',
        grantId,
        public: {
          surface: {
            profile: instance.profile,
            pid: instance.pid,
            port: instance.port,
            ...(instance.pid_started_at ? { pid_started_at: instance.pid_started_at } : {}),
          }
        }
      }
    }
    return null
  }

  async function dshAccountNodeCall(targetId, record, operation, body, options) {
    if (record?.localSurface && hasLocalNodeApi()) {
      try {
        const localOrigin = new URL(getLocalNodeApiBase()).origin
        return await postJson(localApiSession.fetch.bind(localApiSession),
          apiUrl(localOrigin, targetId, operation), body, options)
      } catch (err) {
        if (!/^unexpected local request:/i.test(String(err?.message || ''))) throw err
      }
    }
    return postJson(loginSession.fetch.bind(loginSession), apiUrl(base, targetId, operation), body, options)
  }

  async function dshAccountInstance(record) {
    const projected = record.public?.surface
    if (projected?.profile && projected.pid && projected.port) return projected
    if (!record.endpoint || !record.serviceSession?.fetch) return null
    const response = await record.serviceSession.fetch(new URL('/tether-dsh-account-instance', record.endpoint).href, {
      credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return null
    const instance = await response.json()
    return instance?.profile && Number.isInteger(instance?.pid) && Number.isInteger(instance?.port) ? instance : null
  }

  async function startDshAccountLogin(targetId, grantId, instance, openAuthorization) {
    if (!grantId) return { ok: false, code: 'account_login_unavailable' }
    if (dshAccountLogins.has(grantId)) return { ok: false, code: 'account_login_busy' }
    const requestId = crypto.randomBytes(16).toString('hex')
    let actorId, generation, record
    const call = async (action, fields = {}, timeout = 8000) => {
      const result = await dshAccountNodeCall(targetId, record, 'dsh_account_login',
        { action, instance, request_id: requestId, ...fields }, { signal: AbortSignal.timeout(timeout) })
      if (result?.device_id !== targetId || !matchesDshAccountInstance(instance, result.instance)) {
        throw Object.assign(new Error('Wrong DSH instance'), { code: 'host_changed' })
      }
      return result
    }
    let open = false
    let started = false
    let expectedState
    let authorizationWindow
    let callbackPending = false
    let timer
    let outcome = { ok: false, code: 'account_cancelled' }
    let resolve
    const finished = new Promise((done) => { resolve = done })
    const valid = () => dshAccountLogins.get(grantId) === cancel
      && (actorGenerations.get(actorId) || 0) === generation
      && (record?.ephemeralLocal === true || findDshAccountRecord(actorId, targetId, grantId) === record)
    const stop = (result, cancelTarget = true) => {
      if (dshAccountLogins.get(grantId) !== cancel) return
      outcome = result
      dshAccountLogins.delete(grantId)
      clearTimeout(timer)
      server.close()
      authorizationWindow?.close()
      if (cancelTarget && started && (actorGenerations.get(actorId) || 0) === generation) void call('cancel').catch(() => {})
      resolve(outcome)
    }
    const cancel = () => stop({ ok: false, code: 'account_cancelled' })
    const server = http.createServer(async (req, res) => {
      const end = (status, body) => res.writeHead(status, {
        'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer', Connection: 'close',
      }).end(body)
      if (!server.listening) return end(410, 'Sign-in has ended')
      const origin = 'http://127.0.0.1:' + server.address().port
      let url
      try { url = new URL(req.url, origin) } catch (_) { return end(400, 'Invalid callback') }
      const code = url.searchParams.get('code')
      const state = url.searchParams.get('state')
      if (req.method !== 'GET' || req.headers.host !== new URL(origin).host || !req.url.startsWith('/oauth/callback?')
          || url.origin !== origin || url.pathname !== '/oauth/callback' || url.hash || !open || !valid()
          || [...url.searchParams].length !== 2 || !code || code.length > 2048 || !state || state.length > 512
          || (expectedState != null && state !== expectedState)) {
        return end(400, 'Invalid callback')
      }
      if (callbackPending) return end(409, 'Callback in progress')
      callbackPending = true
      try {
        const result = await call('callback', { code, state }, 30_000)
        if (valid() && result.phase === 'waiting-browser' && result.callback_rejected === true) {
          callbackPending = false
          return end(400, 'Invalid callback')
        }
        if (!valid() || result.phase !== 'succeeded') throw new Error('sign-in not confirmed')
        end(200, 'DSH authorization complete. Return to Tether.')
        stop({ ok: true }, false)
      } catch (_) {
        end(400, 'DSH authorization was not confirmed. Return to Tether.')
        stop({ ok: false, code: 'account_exchange_failed' })
      }
    })
    dshAccountLogins.set(grantId, cancel)
    timer = setTimeout(() => stop({ ok: false, code: 'account_timeout' }), 180_000)
    try {
      actorId = await Promise.race([getActorId(targetId), finished.then(() => null)])
      if (dshAccountLogins.get(grantId) !== cancel) return outcome
      record = await resolveDshAccountRecord(actorId, targetId, grantId, instance)
      if (!record) { stop({ ok: false, code: 'account_login_unavailable' }); return outcome }
      generation = actorGenerations.get(actorId) || 0
      const bound = await dshAccountInstance(record)
      if (!valid()) { cancel(); return outcome }
      if (!bound || (instance && !matchesDshAccountInstance(instance, bound))) {
        stop({ ok: false, code: 'account_login_unavailable' })
        return outcome
      }
      instance = { profile: bound.profile, pid: bound.pid, port: bound.port,
        ...(bound.pid_started_at ? { pid_started_at: bound.pid_started_at } : {}) }
      const port = await new Promise((done, fail) => {
        server.once('error', fail)
        server.listen(0, '127.0.0.1', () => done(server.address().port))
      })
      if (!valid()) { cancel(); server.close(); return outcome }
      started = true
      await call('start', { callback_origin: 'http://127.0.0.1:' + port })
      if (!valid()) {
        cancel()
        if ((actorGenerations.get(actorId) || 0) === generation) void call('cancel').catch(() => {})
        return outcome
      }
      for (let read = 0; read < 20 && valid(); read += 1) {
        const challenge = await call('challenge')
        if (!valid()) { cancel(); return outcome }
        if (challenge.phase === 'waiting-browser') {
          const url = new URL(challenge.authorize_url)
          if (url.origin !== 'https://platform.deepseek.com' || url.pathname !== '/dsh/authorize'
              || url.username || url.password || url.hash) throw new Error('invalid authorization origin')
          // Some official challenges carry only an authorization ID. In that
          // case the target's native callback checks its private OAuth state.
          expectedState = url.searchParams.get('state')
          open = true
          authorizationWindow = await openAuthorization(url.href, { agentId: 'dsh',
            callbackUrl: 'http://127.0.0.1:' + port + '/oauth/callback', onCancel: cancel })
          if (!valid()) authorizationWindow?.close()
          return finished
        }
        if (challenge.phase !== 'initializing') break
        await new Promise((done) => setTimeout(done, 300))
      }
      stop({ ok: false, code: 'account_login_unavailable' })
    } catch (error) {
      const allowed = ['host_changed', 'host_unreachable', 'account_login_busy', 'account_cancelled']
      stop({ ok: false, code: allowed.includes(error?.code) ? error.code : 'account_login_unavailable' })
    }
    return outcome
  }

  function cancelDshAccountLogin(grantId) {
    dshAccountLogins.get(grantId)?.()
  }

  function matchesDshAccountInstance(left, right) {
    return !!left && !!right && ['profile', 'pid', 'port'].every((key) => left[key] && left[key] === right[key])
      && (!left.pid_started_at || !right.pid_started_at || left.pid_started_at === right.pid_started_at)
  }

  async function accountStatus(targetId, instance, grantId) {
    if (typeof targetId !== 'string' || !targetId) throw new TypeError('invalid target')
    const actorId = await getActorId(targetId)
    if (typeof actorId !== 'string' || !actorId) return { ok: true, state: 'unknown', reason: 'identity_unavailable' }
    const generation = actorGenerations.get(actorId) || 0
    try {
      const record = await resolveDshAccountRecord(actorId, targetId, grantId, instance)
      const bound = record && await dshAccountInstance(record).catch(() => null)
      if (record && !bound) return { ok: true, state: 'unknown', reason: 'account_status_unavailable' }
      if (!bound || (instance && ['profile', 'pid', 'port', 'pid_started_at'].some((key) =>
        instance[key] && bound[key] && instance[key] !== bound[key]))) {
        return { ok: true, state: 'unknown', reason: 'host_changed' }
      }
      instance = { profile: bound.profile, pid: bound.pid, port: bound.port,
        ...(bound.pid_started_at ? { pid_started_at: bound.pid_started_at } : {}) }
      const result = await dshAccountNodeCall(targetId, record,
        'dsh_account_status', { instance }, { signal: AbortSignal.timeout(6000) })
      if ((actorGenerations.get(actorId) || 0) !== generation) {
        return { ok: true, state: 'unknown', reason: 'identity_changed' }
      }
      const stillTracked = record.ephemeralLocal === true || record === findDshAccountRecord(actorId, targetId, grantId)
      if (stillTracked && !result?.instance && (!result?.device_id || result.device_id === targetId)) {
        const reason = result?.reason === 'account_rpc_unavailable' ? result.reason : 'account_status_unavailable'
        return { ok: true, state: 'unknown', reason }
      }
      if (!stillTracked || result?.device_id !== targetId
          || !matchesDshAccountInstance(instance, result.instance)) {
        return { ok: true, state: 'unknown', reason: result?.reason === 'account_rpc_unavailable' ? result.reason : 'host_changed' }
      }
      const state = ['logged_in', 'logged_out', 'unknown'].includes(result.state)
        ? result.state : 'unknown'
      return {
        ok: true, state,
        api_key_configured: result.api_key_configured === true,
        account_login_available: result.account_login_available !== false,
        instance: result?.device_id === targetId && result.instance ? {
          profile: result.instance.profile, pid: result.instance.pid, port: result.instance.port,
          ...(result.instance.pid_started_at ? { pid_started_at: result.instance.pid_started_at } : {}),
        } : null,
        reason: String(result && result.reason || 'account_op').slice(0, 80),
        attempt_phase: typeof result.attempt_phase === 'string' ? result.attempt_phase.slice(0, 64) : null,
        error_code: typeof result.error_code === 'string' ? result.error_code.slice(0, 64) : null
      }
    } catch (_) {
      return { ok: true, state: 'unknown', reason: 'account_status_unavailable' }
    }
  }

  return {
    catalog, open, openCodegSettings, accountStatus, startCodexAccountLogin, cancelCodexAccountLogin, startDshAccountLogin, cancelDshAccountLogin,
    startQoderAccountLogin, cancelQoderAccountLogin, cancelQoderAccountLogins,
    openLegacyCodeg, openDshSurface, guestPolicy, prepareGuest, prepareSettingsGuest, recoverGuestAuth, close, view, requestFiles, allowGuest, allowCodegPreload, clearActor, allowCodegBrowserAuth,
    activeServicePartitions: () => [...active.values()].map((record) => record.partition).filter(Boolean),
    activeDshInstances: () => [...active.values()].filter((record) => record.serviceId === 'dsh').map((record) => ({
      partition: record.partition, targetId: record.targetId, endpoint: record.endpoint,
      leaseExpiresAt: record.leaseExpiresAt, lastUiAt: record.lastUiAt || 0
    })),
    currentActorId: async () => {
      const actorId = await getActorId()
      if (typeof actorId !== 'string' || !actorId) throw new Error('Controller 登录身份尚未就绪。')
      return actorId
    }
  }
}

module.exports = { createNativeWorkbench }
