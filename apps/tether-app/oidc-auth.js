'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { isTransportError } = require('./hub-network.js')

const CALLBACK_HOST = '127.0.0.1'
const CALLBACK_PORT = 18893
const CALLBACK_PATH = '/oauth/callback'
const TOKEN_EXCHANGE_TIMEOUT_MS = 12_000

function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

function createCandidateOidcOpenExternal({ issuer, credentialsFile, fetchImpl = globalThis.fetch }) {
  return async function openCandidateLogin(authorizationUrl) {
    let authorization
    let credentials
    try {
      authorization = new URL(authorizationUrl)
      const issuerUrl = new URL(issuer)
      if (authorization.origin !== issuerUrl.origin || authorization.searchParams.get('response_type') !== 'code' ||
        !authorization.searchParams.get('client_id') || !authorization.searchParams.get('redirect_uri') ||
        !authorization.searchParams.get('state') || !authorization.searchParams.get('code_challenge') ||
        authorization.searchParams.get('code_challenge_method') !== 'S256') throw new Error()
      const lines = fs.readFileSync(credentialsFile, 'utf8').split(/\r?\n/)
      const usernameLine = lines.find((line) => line.startsWith('用户名：'))
      const passwordLine = lines.find((line) => line.startsWith('密码：'))
      const username = usernameLine && usernameLine.slice('用户名：'.length).trim()
      const password = passwordLine && passwordLine.slice('密码：'.length).trim()
      if (!username || !password || lines.filter((line) => line.startsWith('用户名：')).length !== 1 ||
        lines.filter((line) => line.startsWith('密码：')).length !== 1) throw new Error()
      credentials = { username, password }
    } catch (_) {
      throw new Error('Candidate OIDC credentials or authorization request is invalid')
    }

    const params = new URLSearchParams({
      clientId: authorization.searchParams.get('client_id'),
      responseType: authorization.searchParams.get('response_type'),
      redirectUri: authorization.searchParams.get('redirect_uri'),
      type: 'code',
      scope: authorization.searchParams.get('scope') || '',
      state: authorization.searchParams.get('state'),
      nonce: authorization.searchParams.get('nonce') || '',
      code_challenge_method: authorization.searchParams.get('code_challenge_method'),
      code_challenge: authorization.searchParams.get('code_challenge')
    })
    const response = await fetchImpl(`${issuer.replace(/\/$/, '')}/api/login?${params}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept-language': 'zh-CN',
        'x-casdoor-device': 'tether-desktop-development-bootstrap'
      },
      body: JSON.stringify({ type: 'code', signinMethod: 'Password', organization: 'tether', ...credentials, application: 'tether-desktop', autoSignin: true })
    }).catch(() => { throw new Error('Candidate OIDC sign-in request failed') })
    let result
    try { result = await response.json() } catch (_) { throw new Error('Candidate OIDC sign-in response is invalid') }
    if (!response.ok || !result || typeof result.data !== 'string' || !result.data.trim()) {
      throw new Error('Candidate OIDC sign-in requires unsupported interaction or failed')
    }
    let callback
    try {
      callback = new URL(authorization.searchParams.get('redirect_uri'))
      if (callback.origin !== `http://${CALLBACK_HOST}:${CALLBACK_PORT}` || callback.pathname !== CALLBACK_PATH) throw new Error()
    } catch (_) { throw new Error('Candidate OIDC callback request is invalid') }
    callback.search = new URLSearchParams({ code: result.data, state: authorization.searchParams.get('state') }).toString()
    const callbackResponse = await fetchImpl(callback, { method: 'GET' }).catch(() => { throw new Error('Candidate OIDC callback failed') })
    if (!callbackResponse.ok) throw new Error('Candidate OIDC callback failed')
  }
}

function createOidcAuth({ issuer, clientId, redirectUri, storageFile, safeStorage, openExternal, fetchImpl = globalThis.fetch, waitImpl, log = () => {} }) {
  const expectedRedirectUri = `http://${CALLBACK_HOST}:${CALLBACK_PORT}${CALLBACK_PATH}`
  if (redirectUri !== expectedRedirectUri) throw new Error(`redirectUri must be ${expectedRedirectUri}`)

  let session = null
  let metadataPromise = null
  let discoveredAt = 0
  let loginServer = null
  let loginPending = false
  let rejectPendingLogin = null
  let deviceLoginAbortController = null
  let closed = false
  let refreshPromise = null
  let refreshAttempt = 0
  let refreshRetryAt = 0
  let sessionGeneration = 0
  let storageUnavailable = false
  let pendingRenewal = null

  async function discover() {
    // After sleep or a network change, recheck the issuer with a safe GET
    // before sending a single-use grant on a potentially stale route.
    if (discoveredAt && Date.now() - discoveredAt >= 60_000) metadataPromise = null
    if (!metadataPromise) {
      discoveredAt = 0
      metadataPromise = (async () => {
        const discoveryUrl = `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`
        const response = await fetchImpl(discoveryUrl, { cache: 'no-store', signal: AbortSignal.timeout(12_000) })
        if (!response.ok) throw new Error(`OIDC discovery failed with HTTP ${response.status}`)
        const metadata = await response.json()
        if (!metadata || metadata.issuer !== issuer || typeof metadata.authorization_endpoint !== 'string' || typeof metadata.token_endpoint !== 'string') {
          throw new Error('OIDC discovery response is invalid')
        }
        new URL(metadata.authorization_endpoint)
        new URL(metadata.token_endpoint)
        discoveredAt = Date.now()
        return metadata
      })().catch((error) => {
        metadataPromise = null
        throw error
      })
    }
    return metadataPromise
  }

  function clearStorage() {
    sessionGeneration += 1
    session = null
    pendingRenewal = null
    storageUnavailable = false
    resetRefreshBackoff()
    // Use the single-file API. Windows rmSync(force) can silently leave a session under a Unicode path.
    try { fs.unlinkSync(storageFile) } catch (error) {
      if (error.code !== 'ENOENT') log('oidc-storage-clear-failed', error)
    }
  }

  function validateSession(value) {
    return value && typeof value.id_token === 'string' && value.id_token.length > 0 &&
      typeof value.access_token === 'string' && value.access_token.length > 0 &&
      Number.isFinite(value.expires_at) &&
      (value.refresh_token === undefined || typeof value.refresh_token === 'string')
  }

  function persist(value = session) {
    const directory = path.dirname(storageFile)
    fs.mkdirSync(directory, { recursive: true })
    const encrypted = safeStorage.encryptString(JSON.stringify(value))
    const temporaryFile = `${storageFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    try {
      fs.writeFileSync(temporaryFile, encrypted, { mode: 0o600 })
      fs.chmodSync(temporaryFile, 0o600)
      fs.renameSync(temporaryFile, storageFile)
      // The temporary file already has restricted permissions, including after rename.
      pendingRenewal = null
      storageUnavailable = false
    } catch (error) {
      try { fs.unlinkSync(temporaryFile) } catch {}
      throw error
    }
  }

  async function exchangeToken(form) {
    const metadata = await discover()
    const response = await fetchImpl(metadata.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...form, client_id: clientId }).toString(),
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS)
    }, { allowReplay: false })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body || typeof body.id_token !== 'string' || !body.id_token ||
      typeof body.access_token !== 'string' || !body.access_token ||
      !Number.isFinite(Number(body.expires_in)) || Number(body.expires_in) <= 0 ||
      (body.refresh_token !== undefined && typeof body.refresh_token !== 'string')) {
      const error = new Error(`OIDC token response is invalid (HTTP ${response.status})`)
      const oauthCode = typeof body?.error === 'string' ? body.error : ''
      error.code = response.status >= 400 && response.status < 500 && response.status !== 429 && ['invalid_grant', 'invalid_token'].includes(oauthCode)
        ? oauthCode : `http_${response.status}`
      throw error
    }
    return {
      id_token: body.id_token,
      access_token: body.access_token,
      ...(body.refresh_token ? { refresh_token: body.refresh_token } : {}),
      expires_at: Date.now() + Number(body.expires_in) * 1000
    }
  }

  function refreshBackoffMs(attempt) {
    return Math.min(300_000, 15_000 * (2 ** Math.max(0, attempt - 1)))
  }

  function resetRefreshBackoff() {
    refreshAttempt = 0
    refreshRetryAt = 0
  }

  function saveRenewal() {
    const next = pendingRenewal
    try {
      persist(next)
    } catch {
      return false
    }
    session = next
    sessionGeneration += 1
    resetRefreshBackoff()
    return true
  }

  async function refreshSession() {
    if (pendingRenewal) return saveRenewal()
    if (refreshPromise) return refreshPromise
    if (!session) return false
    if (!session.refresh_token) { clearStorage(); return false }
    if (Date.now() < refreshRetryAt) return false
    const previous = session
    const generation = sessionGeneration
    const pending = (async () => {
      try {
        const refreshed = await exchangeToken({ grant_type: 'refresh_token', refresh_token: previous.refresh_token })
        if (generation !== sessionGeneration || session !== previous) return false
        // The issuer may already have consumed the old grant. Retry only the local write.
        pendingRenewal = { ...refreshed, refresh_token: refreshed.refresh_token || previous.refresh_token }
        if (saveRenewal()) return true
        log('oidc-storage-write-failed')
        return false
      } catch (error) {
        if (generation !== sessionGeneration || session !== previous) return false
        const transient = !(error && ['invalid_grant', 'invalid_token'].includes(error.code))
        log('oidc-refresh-failed', {
          code: String(error && error.code || 'refresh_failed').slice(0, 64),
          attempt: refreshAttempt + 1,
          retry_in_ms: transient ? refreshBackoffMs(refreshAttempt + 1) : 0
        })
        if (transient) {
          refreshAttempt += 1
          refreshRetryAt = Date.now() + refreshBackoffMs(refreshAttempt)
        } else {
          clearStorage()
        }
        return false
      }
    })()
    refreshPromise = pending
    try { return await pending } finally { if (refreshPromise === pending) refreshPromise = null }
  }

  async function initialize() {
    if (!fs.existsSync(storageFile)) { storageUnavailable = false; return status() }
    if (!safeStorage.isEncryptionAvailable()) { storageUnavailable = true; return { state: 'retryable' } }
    let encrypted
    try { encrypted = fs.readFileSync(storageFile) } catch (_) {
      storageUnavailable = true
      log('oidc-storage-read-failed')
      return { state: 'retryable' }
    }
    let plain
    try { plain = safeStorage.decryptString(encrypted) } catch {
      // A locked keychain can still report encryption support on wake.
      storageUnavailable = true
      log('oidc-storage-decrypt-unavailable')
      return { state: 'retryable' }
    }
    try {
      const decoded = JSON.parse(plain)
      if (!validateSession(decoded)) throw new Error('Stored OIDC session is invalid')
      session = decoded
      storageUnavailable = false
    } catch (error) {
      storageUnavailable = false
      log('oidc-storage-invalid', error)
      clearStorage()
    }
    return status()
  }

  function status() {
    if (pendingRenewal || storageUnavailable) return { state: 'retryable' }
    return { state: session ? (session.expires_at > Date.now() ? 'authenticated' : 'retryable') : 'unauthenticated' }
  }

  async function ensureSession() {
    if (pendingRenewal && !saveRenewal()) return { state: 'retryable' }
    if (storageUnavailable) {
      const loaded = await initialize()
      if (storageUnavailable || !session) return loaded
    }
    if (!session || session.expires_at > Date.now()) return status()
    await refreshSession()
    return status()
  }

  async function beginLogin() {
    if (loginPending) throw new Error('An OIDC login is already in progress')
    if (closed) throw new Error('OIDC auth module is closed')
    loginPending = true
    let metadata
    try {
      metadata = await discover()
    } catch (error) {
      loginPending = false
      throw error
    }
    const { verifier, challenge } = createPkcePair()
    const state = crypto.randomBytes(24).toString('base64url')
    const authorization = new URL(metadata.authorization_endpoint)
    authorization.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
      scope: 'openid profile email offline_access', state,
      code_challenge: challenge, code_challenge_method: 'S256'
    }).toString()

    let resolveCompletion
    let rejectCompletion
    const completion = new Promise((resolve, reject) => { resolveCompletion = resolve; rejectCompletion = reject })
    rejectPendingLogin = rejectCompletion
    const server = http.createServer(async (request, response) => {
      const callback = new URL(request.url, `http://${CALLBACK_HOST}:${CALLBACK_PORT}`)
      if (request.method !== 'GET' || callback.pathname !== CALLBACK_PATH) {
        response.writeHead(404, { connection: 'close' }).end('Not found')
        return
      }
      server.close()
      loginServer = null
      rejectPendingLogin = null
      const callbackState = callback.searchParams.get('state')
      const code = callback.searchParams.get('code')
      const error = callback.searchParams.get('error')
      if (!callbackState || callbackState !== state || (!!code === !!error) || (error && !/^[A-Za-z0-9_.-]+$/.test(error))) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end('Invalid OIDC callback. Return to Tether and try again.')
        loginPending = false
        rejectCompletion(new Error('OIDC callback state or parameters are invalid'))
        return
      }
      if (error) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end('Sign-in was not completed. Return to Tether to try again.')
        loginPending = false
        rejectCompletion(new Error(`OIDC authorization failed: ${error}`))
        return
      }
      try {
        const authenticatedSession = await exchangeToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier })
        persist(authenticatedSession)
        sessionGeneration += 1
        session = authenticatedSession
        resetRefreshBackoff()
        loginPending = false
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }).end('Sign-in complete. You can return to Tether.')
        resolveCompletion({ state: 'authenticated' })
      } catch (exchangeError) {
        loginPending = false
        response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end('Tether could not complete sign-in. Return to the app and try again.')
        rejectCompletion(exchangeError)
      }
    })
    loginServer = server
    await new Promise((resolve, reject) => {
      server.once('error', (error) => {
        loginServer = null
        loginPending = false
        rejectPendingLogin = null
        if (error.code === 'EADDRINUSE') reject(new Error(`OIDC callback port ${CALLBACK_PORT} is occupied`))
        else reject(error)
      })
      server.listen(CALLBACK_PORT, CALLBACK_HOST, resolve)
    })
    try {
      await openExternal(authorization.toString())
    } catch (error) {
      server.close()
      loginServer = null
      loginPending = false
      rejectPendingLogin = null
      throw error
    }
    return { authorizationUrl: authorization.toString(), completion }
  }

  async function beginDeviceLogin(onUserCode = () => {}) {
    if (loginPending) throw new Error('An OIDC login is already in progress')
    if (closed) throw new Error('OIDC auth module is closed')
    loginPending = true
    let metadata
    try {
      metadata = await discover()
      if (typeof metadata.device_authorization_endpoint !== 'string') throw new Error('Device authorization is unavailable')
      const endpoint = new URL(metadata.device_authorization_endpoint)
      const issuerUrl = new URL(issuer)
      const localHttpIssuer = issuerUrl.protocol === 'http:' && ['127.0.0.1', '::1', 'localhost'].includes(issuerUrl.hostname)
      if ((!localHttpIssuer && endpoint.protocol !== 'https:') || endpoint.origin !== issuerUrl.origin) throw new Error('Device authorization endpoint is invalid')
    } catch (error) {
      loginPending = false
      throw error
    }

    const controller = new AbortController()
    deviceLoginAbortController = controller
    let response
    try {
      response = await fetchImpl(metadata.device_authorization_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, scope: 'openid profile email offline_access' }).toString(),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS)])
      }, { allowReplay: false })
    } catch (_) {
      loginPending = false
      deviceLoginAbortController = null
      throw new Error('Device authorization request failed')
    }
    const authorization = await response.json().catch(() => null)
    if (!response.ok || !authorization || typeof authorization.device_code !== 'string' || !authorization.device_code ||
      typeof authorization.user_code !== 'string' || !/^[A-Za-z0-9-]{4,32}$/.test(authorization.user_code) ||
      typeof authorization.verification_uri !== 'string' || !Number.isFinite(Number(authorization.expires_in)) || Number(authorization.expires_in) <= 0 ||
      (authorization.interval !== undefined && (!Number.isFinite(Number(authorization.interval)) || Number(authorization.interval) <= 0))) {
      loginPending = false
      deviceLoginAbortController = null
      throw new Error('Device authorization response is invalid')
    }
    let verificationUri
    try {
      verificationUri = new URL(authorization.verification_uri)
      if (verificationUri.protocol !== 'https:') throw new Error()
    } catch (_) {
      loginPending = false
      deviceLoginAbortController = null
      throw new Error('Device verification URL is invalid')
    }

    let resolveCompletion
    let rejectCompletion
    const completion = new Promise((resolve, reject) => { resolveCompletion = resolve; rejectCompletion = reject })
    rejectPendingLogin = rejectCompletion
    const expiresAt = Date.now() + Number(authorization.expires_in) * 1000
    let interval = Math.max(1, Number(authorization.interval) || 5)
    const wait = (milliseconds) => new Promise((resolve, reject) => {
      if (controller.signal.aborted) { reject(new Error('Device sign-in was cancelled')); return }
      if (waitImpl) {
        Promise.resolve(waitImpl(milliseconds, controller.signal)).then(resolve, reject)
        return
      }
      const cancel = () => { clearTimeout(timer); reject(new Error('Device sign-in was cancelled')) }
      const timer = setTimeout(() => {
        controller.signal.removeEventListener('abort', cancel)
        resolve()
      }, milliseconds)
      controller.signal.addEventListener('abort', cancel, { once: true })
    })
    const poll = async () => {
      try {
        while (!controller.signal.aborted && Date.now() < expiresAt) {
          await wait(Math.min(interval * 1000, Math.max(0, expiresAt - Date.now())))
          if (controller.signal.aborted || Date.now() >= expiresAt) break
          const tokenResponse = await fetchImpl(metadata.token_endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
              device_code: authorization.device_code,
              client_id: clientId
            }).toString(),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS)])
          }, { allowReplay: false }).catch((error) => {
            if (controller.signal.aborted || !isTransportError(error)) throw error
            return null
          })
          // Only the next scheduled device-status poll can retry. Never replay
          // authorization codes or refresh grants when a response was lost.
          if (!tokenResponse || tokenResponse.status === 429 || tokenResponse.status >= 500) {
            await tokenResponse?.body?.cancel().catch(() => {})
            interval = Math.max(interval, Math.min(30, interval * 2))
            continue
          }
          const tokenBody = await tokenResponse.json().catch(() => null)
          if (tokenResponse.ok) {
            if (!tokenBody || typeof tokenBody.id_token !== 'string' || !tokenBody.id_token ||
              typeof tokenBody.access_token !== 'string' || !tokenBody.access_token ||
              !Number.isFinite(Number(tokenBody.expires_in)) || Number(tokenBody.expires_in) <= 0 ||
              (tokenBody.refresh_token !== undefined && typeof tokenBody.refresh_token !== 'string')) throw new Error('Device sign-in token response is invalid')
            const authenticatedSession = {
              id_token: tokenBody.id_token, access_token: tokenBody.access_token,
              ...(tokenBody.refresh_token ? { refresh_token: tokenBody.refresh_token } : {}),
              expires_at: Date.now() + Number(tokenBody.expires_in) * 1000
            }
            persist(authenticatedSession)
            sessionGeneration += 1
            session = authenticatedSession
            resetRefreshBackoff()
            loginPending = false
            resolveCompletion({ state: 'authenticated' })
            return
          }
          if (tokenBody?.error === 'authorization_pending') continue
          if (tokenBody?.error === 'slow_down') { interval += 5; continue }
          if (tokenBody?.error === 'access_denied') throw new Error('Device sign-in was denied')
          if (tokenBody?.error === 'expired_token') throw new Error('Device sign-in code expired')
          throw new Error('Device sign-in failed')
        }
        if (!controller.signal.aborted) throw new Error('Device sign-in code expired')
      } catch (error) {
        if (!controller.signal.aborted) rejectCompletion(error)
      } finally {
        loginPending = false
        if (deviceLoginAbortController === controller) deviceLoginAbortController = null
        if (rejectPendingLogin === rejectCompletion) rejectPendingLogin = null
      }
    }
    try {
      onUserCode({ userCode: authorization.user_code, verificationUri: verificationUri.toString(), expiresIn: Number(authorization.expires_in) })
    } catch (_) {
      controller.abort()
      loginPending = false
      deviceLoginAbortController = null
      rejectPendingLogin = null
      throw new Error('Device sign-in display failed')
    }
    void poll()
    return { userCode: authorization.user_code, verificationUri: verificationUri.toString(), expiresIn: Number(authorization.expires_in), completion,
      cancel() {
        if (deviceLoginAbortController !== controller) return
        controller.abort()
        rejectCompletion(new Error('Device sign-in was cancelled'))
      } }
  }

  async function fetchWithAuth(url, init = {}) {
    const ready = await ensureSession()
    if (ready.state === 'retryable') throw Object.assign(new Error('OIDC session refresh is temporarily unavailable'), { code: 'OIDC_REFRESH_UNAVAILABLE' })
    // Supervisor probes can carry a legacy bearer. Fetch combines differently cased names.
    const headers = Object.fromEntries(new Headers(init.headers))
    delete headers.authorization
    if (!session) return fetchImpl(url, { ...init, headers, credentials: 'omit' })
    const generation = sessionGeneration
    const usedToken = session.id_token
    const withBearer = (token) => ({ ...init, headers: { ...headers, Authorization: `Bearer ${token}` } })
    const first = await fetchImpl(url, withBearer(usedToken))
    // A rejected operation or an unbound identity cannot be fixed by rotating credentials.
    if (first.status !== 401 || first.headers?.get('x-tether-auth-channel')) return first
    if (first.headers?.get('content-type')?.includes('application/json')) {
      const body = await first.clone().json().catch(() => null)
      if (body?.detail?.code === 'oidc_identity_unbound') return first
    }
    if (!session) return first
    if (generation === sessionGeneration && session.id_token === usedToken && !await refreshSession()) {
      if (session) throw Object.assign(new Error('OIDC session refresh is temporarily unavailable'), { code: 'OIDC_REFRESH_UNAVAILABLE' })
      return first
    }
    if (!session || session.id_token === usedToken) return first
    return fetchImpl(url, withBearer(session.id_token))
  }

  function authorizationHeader() {
    return status().state === 'authenticated' ? `Bearer ${session.id_token}` : ''
  }

  function logout() {
    clearStorage()
  }

  function close() {
    if (pendingRenewal) saveRenewal()
    closed = true
    if (deviceLoginAbortController) deviceLoginAbortController.abort()
    if (loginServer) {
      loginServer.close()
      loginServer = null
      loginPending = false
      const reject = rejectPendingLogin
      rejectPendingLogin = null
      if (reject) reject(new Error('OIDC login was closed before completion'))
    }
  }

  return { initialize, status, ensureSession, beginLogin, beginDeviceLogin, fetch: fetchWithAuth, authorizationHeader, logout, close }
}

module.exports = { createOidcAuth, createPkcePair, createCandidateOidcOpenExternal }
