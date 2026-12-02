const http = require('node:http')

function waitForSupervisorStart(startPromise, timeoutMs = 8000) {
  let timer
  return Promise.race([
    Promise.resolve(startPromise).then(
      (state) => ({ completed: true, state }),
      (error) => ({ completed: true, state: null, error })
    ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ completed: false, state: null }), timeoutMs)
    })
  ]).finally(() => clearTimeout(timer))
}

function probeLocalNodeApiStatus({ port, device, token, timeoutMs = 1000, verifyDevice = false }) {
  const pathname = '/api/devices/' + encodeURIComponent(device) + '/policy'
  return new Promise((resolve) => {
    let finished = false
    const finish = (ready) => {
      if (finished) return
      finished = true
      resolve(ready)
    }
    const req = http.get({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      headers: { authorization: 'Bearer ' + token, connection: 'close' }
    }, (res) => {
      if (verifyDevice && res.statusCode === 200) {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
          if (body.length > 65536) { finish('unverified'); req.destroy() }
        })
        res.on('end', () => {
          try { finish(JSON.parse(body)?.device_id === device ? 'ready' : 'unverified') } catch (_) { finish('unverified') }
        })
        res.on('close', () => finish('unverified'))
        res.on('error', () => finish('unverified'))
        return
      }
      const status = res.statusCode === 200 ? 'ready' : 'unverified'
      res.resume()
      res.on('end', () => req.destroy())
      res.on('close', () => req.destroy())
      finish(status)
    })
    req.setTimeout(timeoutMs, () => { req.destroy(); finish('unverified') })
    req.on('error', (error) => finish(error?.code === 'ECONNREFUSED' ? 'absent' : 'unverified'))
  })
}

async function probeLocalNodeApi(options) {
  return await probeLocalNodeApiStatus(options) === 'ready'
}

async function waitForLocalNodeApi(options, { timeoutMs = 8000, retryMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probeLocalNodeApi(options)) return true
    await new Promise((resolve) => setTimeout(resolve, Math.min(retryMs, Math.max(0, deadline - Date.now()))))
  }
  return false
}

async function getLocalMeshRoute({ port, device, token, networkId, fetchImpl = fetch }) {
  const unavailable = () => new Error('local mesh route unavailable')
  if (!await waitForLocalNodeApi({ port, device, token }, { timeoutMs: 1200, retryMs: 100 })) throw unavailable()
  const url = 'http://127.0.0.1:' + port + '/api/devices/' + encodeURIComponent(device)
    + '/mesh/' + encodeURIComponent(networkId) + '/route'
  let response
  try {
    response = await fetchImpl(url, {
      headers: { authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) throw unavailable()
    const route = await response.json()
    const normalize = (value) => String(value || '').replace(/-/g, '').toLowerCase()
    if (!route || route.device_id !== device || normalize(route.network_id) !== normalize(networkId)
        || route.state !== 'ready' || !route.socks_proxy || route.socks_proxy.host !== '127.0.0.1'
        || !Number.isInteger(route.socks_proxy.port) || route.socks_proxy.port < 1 || route.socks_proxy.port > 65535) {
      throw unavailable()
    }
    return route
  } catch (_) {
    throw unavailable()
  }
}

module.exports = { waitForSupervisorStart, probeLocalNodeApiStatus, waitForLocalNodeApi, getLocalMeshRoute }
