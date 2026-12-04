import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createNativeWorkbench } = require('../apps/tether-app/native-workbench.js')

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
})

test('localDirect grant resolves DSH account status and completes in-APP OAuth login without Hub', async () => {
  const instance = { profile: 'desktop', pid: 9400, port: 61930, pid_started_at: 1796105469613 }
  let currentLoginState = 'logged_out'
  let callbackOrigin = ''
  const actions = []

  const workbench = createNativeWorkbench({
    controllerUrl: 'https://controller.test',
    loginSession: { fetch: async () => { throw new Error('must use localApiSession, not Hub') } },
    getServiceSession: () => ({
      setProxy: async () => {},
      closeAllConnections: async () => {},
      clearStorageData: async () => {},
      cookies: { get: async () => [] },
    }),
    createBootstrapContents: () => { throw new Error('unused') },
    getActorId: async () => 'local:DESKTOP-LOCAL',
    getLocalDeviceId: async () => 'DESKTOP-LOCAL',
    getSourceRoute: async () => { throw new Error('unused') },
    getLocalNodeApiBase: () => 'http://127.0.0.1:18894',
    localApiSession: {
      fetch: async (url, options = {}) => {
        const parsed = new URL(url)
        const body = options.body ? JSON.parse(options.body) : {}
        if (parsed.pathname === '/api/devices/DESKTOP-LOCAL/fs/dsh_account_status') {
          return jsonResponse(200, {
            device_id: 'DESKTOP-LOCAL',
            state: currentLoginState,
            api_key_configured: true,
            reason: currentLoginState === 'logged_in' ? 'profile_confirmed' : 'no_credential',
            instance,
          })
        }
        if (parsed.pathname === '/api/devices/DESKTOP-LOCAL/fs/dsh_account_login') {
          actions.push(body.action)
          if (body.action === 'start') {
            callbackOrigin = body.callback_origin
            return jsonResponse(200, { device_id: 'DESKTOP-LOCAL', phase: 'initializing', instance })
          }
          if (body.action === 'challenge') {
            return jsonResponse(200, {
              device_id: 'DESKTOP-LOCAL',
              phase: 'waiting-browser',
              authorize_url: 'https://platform.deepseek.com/dsh/authorize?state=test-state-123',
              instance,
            })
          }
          if (body.action === 'callback') {
            assert.equal(body.code, 'oauth-code-xyz')
            assert.equal(body.state, 'test-state-123')
            currentLoginState = 'logged_in'
            return jsonResponse(200, { device_id: 'DESKTOP-LOCAL', phase: 'succeeded', instance })
          }
        }
        throw new Error('unexpected path: ' + parsed.pathname)
      }
    }
  })

  const grantId = 'local:9400:1700000001'

  const before = await workbench.accountStatus('DESKTOP-LOCAL', instance, grantId)
  assert.equal(before.state, 'logged_out')
  assert.equal(before.api_key_configured, true)
  assert.deepEqual(before.instance, instance)

  const spoofed = await workbench.accountStatus('LAPTOP-01', instance, grantId)
  assert.equal(spoofed.state, 'unknown')
  assert.equal(spoofed.reason, 'host_changed')

  const outcome = await workbench.startDshAccountLogin('DESKTOP-LOCAL', grantId, instance, async (authUrl) => {
    assert.equal(authUrl, 'https://platform.deepseek.com/dsh/authorize?state=test-state-123')
    assert.match(callbackOrigin, /^http:\/\/127\.0\.0\.1:\d+$/)
    const cbRes = await fetch(`${callbackOrigin}/oauth/callback?code=oauth-code-xyz&state=test-state-123`)
    assert.equal(cbRes.status, 200)
  })
  assert.deepEqual(outcome, { ok: true })
  assert.deepEqual(actions, ['start', 'challenge', 'callback'])

  const after = await workbench.accountStatus('DESKTOP-LOCAL', instance, grantId)
  assert.equal(after.state, 'logged_in')
})
