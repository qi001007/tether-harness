import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import authorization from '../apps/tether-app/agent-authorization.js'

function operator() {
  let win
  const links = []
  const cookies = new EventEmitter()
  Object.assign(cookies, { setProxy: async () => {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    clearStorageData: async () => {} })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        loadURL: async (url) => { this.loaded = url },
        setWindowOpenHandler: (handler) => { this.openPopup = handler },
      })
      win = this
    }
    setTitle(value) { this.title = value }
    removeMenu() {}
    isDestroyed() { return !!this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    close() { this.destroy() }
    hide() {}
  }
  return { get win() { return win }, links, host: { BrowserWindow: Window, session: { fromPartition: () => cookies },
    targetId: 'selected-node', dialog: { showMessageBox: async () => ({ response: 0 }) },
    shell: { openExternal: async (url) => links.push(url) } } }
}

test('operator receives official login in an isolated window; only the bound local callback can navigate', async () => {
  const op = operator()
  let cancelled = 0
  const url = 'https://auth.openai.com/oauth/authorize'
  const handle = await authorization.openAgentAuthorization(op.host, url, { agentId: 'codex',
    callbackUrl: 'http://localhost:1455/auth/callback', onCancel() { cancelled++ } })
  const { win } = op
  assert.equal(win.loaded, url)
  assert.match(win.title, /selected-node/)
  assert.equal(win.options.webPreferences.sandbox, true)
  assert.equal(win.options.webPreferences.nodeIntegration, false)
  function navigate(address) {
    let blocked = false
    win.webContents.emit('will-redirect', { preventDefault() { blocked = true } }, address, false, true)
    return !blocked
  }
  assert.equal(navigate('http://localhost:1455/auth/callback?state=example'), true)
  assert.equal(navigate('http://localhost:1456/auth/callback'), false)
  assert.equal(navigate('file:///example'), false)
  assert.deepEqual(op.links, [])
  assert.equal(navigate('https://accounts.google.com/o/oauth2/v2/auth'), false)
  await new Promise(setImmediate)
  assert.deepEqual(op.links, [url])
  handle.close()
  assert.equal(cancelled, 0)
})

test('closing the authorization window cancels the attempt; foreign initial links create no window', async () => {
  const op = operator()
  await assert.rejects(authorization.openAgentAuthorization(op.host, 'https://example.com/device/selectAccounts',
    { agentId: 'qoder' }))
  assert.equal(op.win, undefined)
  let cancelled = 0
  await authorization.openAgentAuthorization(op.host, 'https://qoder.cn/device/selectAccounts',
    { agentId: 'qoder', onCancel() { cancelled++ } })
  op.win.close()
  assert.equal(cancelled, 1)
  assert.deepEqual(op.links, [])
})
