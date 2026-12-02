import assert from 'node:assert/strict'
import test from 'node:test'
import { createNativeWorkbench } from '../apps/tether-app/native-workbench.js'

const requestId = 'qoder-test-request-01'
const path = '/device/selectAccounts'
const localTarget = 'local-device'
const remoteTarget = 'remote-device'

function workbenchWith(fetcher, localFetch) {
  return createNativeWorkbench({
    controllerUrl: 'https://controller.test',
    loginSession: { fetch: fetcher },
    getServiceSession: () => null,
    createBootstrapContents: () => { throw new Error('unexpected guest bootstrap') },
    getActorId: async () => 'test-actor',
    getLocalDeviceId: async () => localTarget,
    getSourceRoute: async () => null,
    getLocalNodeApiBase: () => 'http://127.0.0.1:4100',
    localApiSession: localFetch ? { fetch: localFetch } : null,
  })
}

function response(body) {
  return { ok: true, status: 200, json: async () => body }
}

function pending(target, fields = {}) {
  return response({
    device_id: target, status: 'pending', loginId: requestId,
    region: 'cn', url: 'https://qoder.cn' + path + '?challenge=fake',
    ...fields
  })
}

function deferred() {
  let resolve
  const result = new Promise((done) => { resolve = done })
  return { resolve, result }
}

test('Qoder local login opens only in main and closes without a duplicate status poll', async (t) => {
  const calls = []
  const workbench = workbenchWith(async () => { throw new Error('unexpected Hub request') }, async (url, init) => {
    assert.equal(new URL(url).origin, 'http://127.0.0.1:4100')
    assert.match(new URL(url).pathname, /\/devices\/local-device\/fs\/agents_qoder_auth$/)
    const body = JSON.parse(init.body)
    calls.push(body)
    return pending(localTarget)
  })
  t.after(() => workbench.cancelQoderAccountLogins())
  let closeCount = 0
  let cancel
  const result = await workbench.startQoderAccountLogin(localTarget, requestId, async (url, options) => {
    assert.equal(new URL(url).origin, 'https://qoder.cn')
    assert.equal(options.agentId, 'qoder')
    cancel = options.onCancel
    return { close: () => { closeCount++ } }
  })
  assert.deepEqual(result, { device_id: localTarget, loginId: requestId, status: 'pending', region: 'cn' })
  await workbench.cancelQoderAccountLogin(remoteTarget, requestId)
  assert.equal(closeCount, 0)
  cancel()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(closeCount, 1)
  assert.deepEqual(calls, [
    { action: 'start', login_id: requestId },
    { action: 'cancel', login_id: requestId }
  ])
})

test('Qoder remote login uses the selected target and closes when signing out of that actor', async (t) => {
  const calls = []
  const workbench = workbenchWith(async (url, init) => {
    assert.equal(new URL(url).origin, 'https://controller.test')
    assert.match(new URL(url).pathname, /\/devices\/remote-device\/fs\/agents_qoder_auth$/)
    calls.push(JSON.parse(init.body).action)
    return pending(remoteTarget, { region: 'international', url: 'https://qoder.com' + path })
  })
  t.after(() => workbench.cancelQoderAccountLogins())
  let closed = 0
  await workbench.startQoderAccountLogin(remoteTarget, requestId, async (url) => {
    assert.equal(new URL(url).origin, 'https://qoder.com')
    return { close: () => { closed++ } }
  })
  await workbench.clearActor('another-actor')
  assert.equal(closed, 0)
  await workbench.clearActor('test-actor')
  assert.equal(closed, 1)
  assert.deepEqual(calls, ['start', 'cancel'])
})

test('Qoder rejects wrong target, login or region and an untrusted URL', async () => {
  for (const fields of [
    { device_id: localTarget },
    { loginId: 'different-login-id' },
    { region: 'international' },
    { url: 'http://qoder.cn' + path },
    { url: 'https://qoder.cn.example.org' + path },
    { url: 'https://user@qoder.cn' + path },
    { url: 'https://qoder.cn/other' }
  ]) {
    const workbench = workbenchWith(async () => pending(remoteTarget, fields))
    let opened = false
    await assert.rejects(workbench.startQoderAccountLogin(remoteTarget, requestId, async () => { opened = true }))
    assert.equal(opened, false)
  }
})

test('Qoder cancels in-flight start on its original target and never opens a late challenge', async () => {
  const dispatched = deferred()
  const startReply = deferred()
  const calls = []
  const workbench = workbenchWith(async (_url, init) => {
    const { action, login_id } = JSON.parse(init.body)
    assert.equal(login_id, requestId)
    calls.push(action)
    if (action === 'start') {
      dispatched.resolve()
      return startReply.result
    }
    return response({ status: 'cancelled' })
  })
  let opened = false
  const start = workbench.startQoderAccountLogin(remoteTarget, requestId, async () => { opened = true })
  await dispatched.result
  await workbench.cancelQoderAccountLogin(remoteTarget, requestId)
  startReply.resolve(pending(remoteTarget))
  await assert.rejects(start)
  assert.equal(opened, false)
  assert.deepEqual(calls, ['start', 'cancel'])
})

test('Qoder closes a window returned after app shutdown and does not cancel twice', async () => {
  const opened = deferred()
  const windowReady = deferred()
  const calls = []
  const workbench = workbenchWith(async (_url, init) => {
    calls.push(JSON.parse(init.body).action)
    return pending(remoteTarget)
  })
  let closed = false
  const start = workbench.startQoderAccountLogin(remoteTarget, requestId, async () => {
    opened.resolve()
    return windowReady.result
  })
  await opened.result
  await workbench.cancelQoderAccountLogins()
  windowReady.resolve({ close: () => { closed = true } })
  await assert.rejects(start)
  assert.equal(closed, true)
  assert.deepEqual(calls, ['start', 'cancel'])
})

test('Qoder can return an already authenticated target with no authorization window', async () => {
  const workbench = workbenchWith(async () => pending(remoteTarget, { status: 'success' }))
  const result = await workbench.startQoderAccountLogin(remoteTarget, requestId, async () => {
    assert.fail('existing authorization must not open another window')
  })
  assert.deepEqual(result, { device_id: remoteTarget, loginId: requestId, status: 'success', region: 'cn' })
})

test('Qoder expires an abandoned authorization and cancels the original target login', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const workbench = workbenchWith(async (_url, init) => {
    calls.push(JSON.parse(init.body))
    return pending(remoteTarget)
  })
  let closed = 0
  await workbench.startQoderAccountLogin(remoteTarget, requestId, async () => ({
    close: () => { closed++ }
  }))
  t.mock.timers.tick(300_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(closed, 1)
  assert.deepEqual(calls, [
    { action: 'start', login_id: requestId },
    { action: 'cancel', login_id: requestId }
  ])
})
