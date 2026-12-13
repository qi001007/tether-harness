import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import vm from 'node:vm'
import antigravityBrowserAuth from '../apps/tether-app/antigravity-browser-auth.js'
import dshWebNavigation from '../apps/tether-app/dsh-web-navigation.js'
import { finishStandaloneUpgrade } from '../apps/tether-app/standalone-node-migration.js'

// Snippet boundaries must match both Windows checkouts and LF source trees.
const main = fs.readFileSync(new URL('../apps/tether-app/main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const shared = fs.readFileSync(new URL('../packages/tether-ui/src/app.js', import.meta.url), 'utf8')

test('only an active CodeG grant can attach the packaged Herdr preload', () => {
  const workbench = fs.readFileSync(new URL('../apps/tether-app/native-workbench.js', import.meta.url), 'utf8')
  const packaging = fs.readFileSync(new URL('../desktop/packaging/electron-builder.yml', import.meta.url), 'utf8')
  const records = ['codeg', 'dsh', 'dsh-native', 'desktop'].map((serviceId) => ({
    serviceId, partition: 'persist:tether-wb-' + serviceId, endpoint: new URL('https://workbench.test/'),
    actorId: 'actor', generation: 0, dshSurface: serviceId === 'dsh-native'
  }))
  const active = new Map(records.map((record) => [record.serviceId, record]))
  const clearingActors = new Set()
  const actorGenerations = new Map()
  const { allowGuest, allowCodegPreload } = vm.runInNewContext(
    workbench.slice(workbench.indexOf('  function allowGuest('), workbench.indexOf('  async function clearActor('))
      + '\n;({ allowGuest, allowCodegPreload })',
    { active, clearingActors, actorGenerations, URL }
  )
  assert.match(workbench, /requestFiles, allowGuest, allowCodegPreload, clearActor/)
  assert.match(packaging, /^  - codeg-guest-preload\.js$/m)

  const handlers = new Map()
  const policyStart = main.indexOf('const BROWSER_WEBVIEW_PARTITION')
  const webviewPolicy = main.slice(policyStart, main.indexOf('\ntry {', policyStart))
  const attachPolicy = main.slice(main.indexOf("  mainWindow.webContents.on('will-attach-webview'"),
    main.indexOf("  mainWindow.webContents.on('did-attach-webview'"))
  vm.runInNewContext(webviewPolicy + attachPolicy, {
    URL, path, __dirname: 'app', nativeWorkbench: { allowGuest, allowCodegPreload }, log() {},
    dshViewUrlAllowed: () => true, mainWindow: { webContents: { on: (event, handler) => handlers.set(event, handler) } }
  })
  const attach = (partition, src) => {
    const preferences = { preload: 'renderer-preload', nodeIntegrationInSubFrames: true }
    let blocked = false
    handlers.get('will-attach-webview')({ preventDefault() { blocked = true } }, preferences, { partition, src })
    assert.equal(preferences.nodeIntegration, false)
    assert.equal(preferences.nodeIntegrationInSubFrames, false)
    assert.equal(preferences.contextIsolation, true)
    assert.equal(preferences.sandbox, true)
    assert.equal(preferences.webSecurity, true)
    assert.equal(preferences.allowRunningInsecureContent, false)
    if (partition === 'persist:tether-browser') assert.equal(preferences.webviewTag, false)
    return { preload: preferences.preload, blocked }
  }
  const codeg = records[0]
  assert.deepEqual(attach(codeg.partition, 'https://workbench.test/workspace'), {
    preload: path.join('app', 'codeg-guest-preload.js'), blocked: false
  })
  for (const partition of [...records.slice(1).map((record) => record.partition), 'persist:tether-browser', '']) {
    assert.deepEqual(attach(partition, 'https://workbench.test/workspace'), { preload: undefined, blocked: false })
  }
  for (const target of ['file:///C:/Windows', 'http://127.0.0.1:4200/', 'https://user:secret@example.test/']) {
    assert.deepEqual(attach('persist:tether-browser', target), { preload: undefined, blocked: true })
  }
  assert.deepEqual(attach(codeg.partition, 'https://workbench.test:444/workspace'), { preload: undefined, blocked: true })
  assert.equal(allowCodegPreload({ partition: codeg.partition, src: 'about:blank' }), false)
  active.set('codeg', { ...codeg, endpoint: new URL('http://100.64.0.2:4096/'), legacy: true })
  assert.equal(allowCodegPreload({ partition: codeg.partition, src: 'http://100.64.0.2:4096/workspace' }), true)
  active.set('codeg', codeg)
  clearingActors.add('actor')
  assert.equal(allowCodegPreload({ partition: codeg.partition, src: codeg.endpoint.href }), false)
  clearingActors.clear()
  actorGenerations.set('actor', 1)
  assert.equal(allowCodegPreload({ partition: codeg.partition, src: codeg.endpoint.href }), false)
  active.delete('codeg')
  assert.equal(allowCodegPreload({ partition: codeg.partition, src: codeg.endpoint.href }), false)
})

test('the CodeG preload exposes fixed channels in the main frame and strips IPC event objects', () => {
  const source = fs.readFileSync(new URL('../apps/tether-app/codeg-guest-preload.js', import.meta.url), 'utf8')
  const ipcRenderer = new EventEmitter()
  const exposed = new Map()
  const sent = []
  ipcRenderer.sendToHost = (...args) => sent.push(args)
  ipcRenderer.invoke = (...args) => sent.push(args)
  const require = () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (key, api) => exposed.set(key, api) } })
  for (const isMainFrame of [false, undefined]) {
    vm.runInNewContext(source, { process: { isMainFrame }, require })
    assert.equal(exposed.size, 0)
  }
  const navigator = { userActivation: { isActive: false } }
  vm.runInNewContext(source, { process: { isMainFrame: true }, navigator, require })
  const bridges = [
    ['__tetherGeminiAccountBridge', 'tether:gemini-account-save', { id: 'request-test' }],
    ['__tetherNodeCliBridge', 'tether:node-cli-catalog', { command: 'list' }],
    ['__tetherHerdrBridge', 'tether:herdr-terminal', { action: 'poll' }],
    ['__tetherNativeDshBridge', 'tether:native-dsh', { command: 'native_dsh_capabilities' }]
  ]
  assert.deepEqual([...exposed.keys()].sort(),
    [...bridges.map(([name]) => name), '__tetherAntigravityBrowser', '__tetherBrowserSurface'].sort())
  const surface = exposed.get('__tetherBrowserSurface')
  const bounds = { id: 'browser-1', url: 'https://example.test/', rect: { width: 500, height: 400 } }
  surface.openExternal(bounds.url)
  assert.equal(sent.length, 0)
  navigator.userActivation.isActive = true
  surface.openExternal(bounds.url)
  assert.deepEqual(sent.pop(), ['tether:browser-open-external', bounds.url])
  surface.show(bounds)
  assert.deepEqual(sent.pop(), ['tether:browser-surface', bounds])
  surface.hide(bounds.id)
  const [closeChannel, closed] = sent.pop()
  assert.equal(closeChannel, 'tether:browser-surface')
  assert.deepEqual({ ...closed }, { id: bounds.id })
  const browser = exposed.get('__tetherAntigravityBrowser')
  assert.deepEqual(Object.keys(browser), ['open'])
  browser.open({ authorization: 'authorization-link', redirectUri: 'loopback-callback', extra: 'ignored' })
  const [browserChannel, browserRequest] = sent.pop()
  assert.equal(browserChannel, 'tether:antigravity-browser-open')
  assert.deepEqual({ ...browserRequest }, { authorization: 'authorization-link', redirectUri: 'loopback-callback' })
  for (const [name, channel, operation] of bridges) {
    const bridge = exposed.get(name)
    assert.deepEqual(Object.keys(bridge), ['send', 'onReply'])
    const request = { id: 'req-1', ...operation, args: {} }
    bridge.send(request)
    assert.deepEqual(sent.pop(), [channel, request])
    const replies = []
    const unsubscribe = bridge.onReply((...args) => replies.push(args))
    const reply = { id: request.id, ok: true, data: {} }
    ipcRenderer.emit(channel + '-reply', { sender: ipcRenderer }, reply)
    unsubscribe()
    ipcRenderer.emit(channel + '-reply', { sender: ipcRenderer }, reply)
    assert.deepEqual(replies, [[reply]])
  }
})

test('Antigravity external authorization requires a focused target grant and native confirmation', async () => {
  const frame = { url: 'https://active-codeg.test/workspace' }
  let scope = { targetId: 'linux-target' }
  let focused = true
  let confirmed = false
  let changeTarget = false
  let confirmations = 0
  let handler
  const opened = []
  const sender = { mainFrame: frame, isFocused: () => focused }
  const event = { sender, senderFrame: frame }
  const redirectUri = 'http://127.0.0.1:54926/'
  const challenge = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  challenge.search = new URLSearchParams({
    redirect_uri: redirectUri, state: 'test-state', response_type: 'code', client_id: 'test.apps.googleusercontent.com'
  })
  const request = { authorization: challenge.href, redirectUri }

  antigravityBrowserAuth.registerAntigravityBrowserAuth({
    ipcMain: { handle(_channel, callback) { handler = callback } },
    getNativeWorkbench: () => ({ allowCodegBrowserAuth: (caller) => caller === sender ? scope : null }),
    confirmAuthorization: async (_sender, targetId) => {
      assert.equal(targetId, 'linux-target')
      confirmations++
      if (changeTarget) scope = { targetId: 'other-target' }
      return confirmed
    },
    openExternal: async (url) => opened.push(url)
  })

  assert.equal(await handler({ ...event, senderFrame: { ...frame } }, request), false)
  assert.equal(await handler(event, { ...request, redirectUri: 'http://127.0.0.1:12345/' }), false)
  assert.equal(await handler(event, { ...request, authorization: challenge.href.replace('accounts.google.com', 'evil.test') }), false)
  focused = false
  assert.equal(await handler(event, request), false)
  focused = true
  assert.equal(confirmations, 0)
  assert.equal(await handler(event, request), false)
  assert.deepEqual(opened, [])

  confirmed = true
  assert.equal(await handler(event, request), true)
  changeTarget = true
  assert.equal(await handler(event, request), false)
  assert.deepEqual(opened, [challenge.href])
})

test('controller state probe waits for the desktop login and uses its authenticated transport', async () => {
  const start = main.indexOf('async function fetchSupervisorState(')
  const end = main.indexOf('async function controllerFetch(', start)
  const called = []
  let finishLogin
  const context = {
    controllerAuthMode: '',
    startupAuth: new Promise((resolve) => { finishLogin = resolve }),
    controllerFetch: () => called.push('authenticated'),
    hubNetwork: { fetch: () => called.push('network') }
  }
  const probe = vm.runInNewContext(main.slice(start, end) + '\nfetchSupervisorState', context)
  const pending = probe('https://controller.example/api/state', {})
  assert.deepEqual(called, [])
  context.controllerAuthMode = 'oidc'
  finishLogin()
  await pending
  context.controllerAuthMode = ''
  await probe('https://controller.example/api/state', {})
  assert.deepEqual(called, ['authenticated', 'network'])
})

test('startup Node adoption retries a temporarily unavailable saved login and stops when signed out', async () => {
  const authStart = main.indexOf('function trustedControllerOrigin()')
  const authEnd = main.indexOf('async function setWorkbenchActor(', authStart)
  const readStart = main.indexOf('read: async (', main.indexOf('void finishStandaloneUpgrade('))
  const readEnd = main.indexOf('} }).catch(', readStart)
  const code = main.slice(authStart, authEnd) + '\n(' + main.slice(readStart + 'read: '.length, readEnd + 1) + ')'

  for (const signedIn of [true, false]) {
    const requests = []
    const waits = []
    const logs = []
    const scope = { URL, Headers, AbortSignal, controller: 'https://controller.test', controllerAuthMode: '',
      startupAuth: null, workbenchActorId: '', updated: true, supervisor: { nodeMode: 'external' },
      setWorkbenchActor: (actor) => { scope.workbenchActorId = actor }, setDesktopAuthMode() {},
      canEnrollLocalDevice: () => false, readHubConfig: () => ({ desktopAuthMode: 'oidc' }),
      isTransportError: (error) => error.message === 'fetch failed' }
    let identityReads = 0
    scope.oidcAuth = {
      ensureSession: async () => ({ state: signedIn ? 'authenticated' : 'unauthenticated' }),
      authorizationHeader: () => 'Bearer fixture',
      fetch: async (url, options) => {
        const route = new URL(url).pathname
        requests.push(route)
        if (route === '/api/auth/me' && ++identityReads <= 2) throw new Error('fetch failed')
        const results = {
          '/api/auth/me': { user_id: 'fixture-owner' },
          '/api/state': { user: { user_id: 'fixture-owner' }, runs: [],
            devices: [{ device_id: 'target-a', owner_id: 'fixture-owner', online: true }] },
          '/api/devices/target-a/dsh/sessions': { sessions: [] },
          '/api/devices/target-a/fs/transfer_job_list': { jobs: [] },
          '/api/devices/target-a/fs/transfer_status': { state: 'idle' }
        }
        assert.ok(route in results)
        if (route !== '/api/auth/me') assert.equal(options.redirect, 'error')
        return { ok: true, json: async () => results[route] }
      }
    }
    const context = vm.createContext(scope)
    const read = vm.runInContext(code, context)
    scope.startupAuth = vm.runInContext('readWorkbenchAuthStatus()', context).finally(() => { scope.startupAuth = null })
    assert.equal((await scope.startupAuth).authenticated, false)

    let switched = false
    const helper = Object.assign(new EventEmitter(), { stdout: new PassThrough() })
    await finishStandaloneUpgrade({
      systemRoot: process.cwd(), dataDir: path.resolve('startup-auth-adoption-fixture'), resources: process.cwd(),
      nodeMode: 'external', updated: true, device: 'target-a', canSwitch: () => true,
      app: { getPath: () => 'Tether.exe' }, read, log: (message) => logs.push(message),
      wait: async (ms) => { waits.push(ms) },
      execImpl: async () => ({ stdout: Buffer.from(JSON.stringify({ status: 'plan', device: 'target-a', switch_ready: true })) }),
      spawnImpl: () => { switched = true; return helper }
    })
    helper.stdout.end()
    if (switched) helper.emit('exit', 0)
    assert.equal(switched, signedIn)
    assert.deepEqual(waits, signedIn ? [2000] : [])
    assert.match(logs[0], signedIn ? /login refresh unavailable/ : /login required/)
    assert.deepEqual(requests, signedIn ? ['/api/auth/me', '/api/auth/me', '/api/auth/me', '/api/state',
      '/api/devices/target-a/dsh/sessions', '/api/devices/target-a/fs/transfer_job_list',
      '/api/devices/target-a/fs/transfer_status', '/api/state'] : [])
  }
})

test('renderer hub requests reserve native account challenges for the main process', async () => {
  const start = main.indexOf("handleTrusted('tether:hub-request'")
  const end = main.indexOf('\nhandleTrusted(', start)
  assert.ok(start >= 0 && end > start)
  const paths = []
  let hubRequest
  vm.runInNewContext(main.slice(start, end), {
    URL, workbenchLoginSession: {}, nativeWorkbench: {},
    handleTrusted: (_channel, handler) => { hubRequest = handler },
    currentWorkbenchActorId: async () => 'actor', setWorkbenchActor: async () => {},
    trustedControllerOrigin: () => 'https://controller.test', requiresLocalRelayConsent: () => false,
    controllerFetch: async (url) => {
      paths.push(new URL(url).pathname)
      return { status: 200, text: async () => '{}' }
    }
  })
  const send = (op, body) => hubRequest(null, { method: 'POST', path: '/api/devices/target/fs/' + op, body })
  for (const action of ['start', 'challenge', 'callback', 'cancel']) {
    await assert.rejects(send('dsh_account_login', { action }), /native login bridge/)
  }
  await assert.rejects(send('agents_account_login_start', { id: 'codex' }), /native login bridge/)
  await assert.rejects(send('agents_account_login_callback', {}), /native login bridge/)
  assert.deepEqual(paths, [])
  for (const [op, body] of [
    ['dsh_account_status', {}], ['agents_account_login_status', {}],
    ['agents_account_login_cancel', {}], ['agents_account_login_start', { id: 'claude' }]
  ]) {
    assert.equal((await send(op, body)).status, 200)
  }
  assert.equal(paths.length, 4)
})

test('the main window blocks navigation away from the local UI origin', () => {
  assert.match(main, /webContents\.on\('will-navigate'/)
  assert.match(main, /parsed\.origin === uiOrigin/)
  assert.match(main, /event\.preventDefault\(\)/)
})

test('window.open is never given an Electron window and only opens web URLs externally', () => {
  assert.match(main, /setWindowOpenHandler/)
  assert.match(main, /return \{ action: 'deny' \}/)
  assert.match(main, /parsed\.protocol === 'http:' \|\| parsed\.protocol === 'https:'/)
})

test('settings entries reuse one non-modal child and only deliver new content', async () => {
  const sent = []
  const activations = []
  const windowsOpened = []
  let panel
  class BrowserWindow extends EventEmitter {
    static fromWebContents() { return panel }
    constructor(options) {
      super()
      panel = this
      windowsOpened.push(options)
      this.visible = options.show !== false
      this.paintWhileHidden = options.paintWhenInitiallyHidden !== false
      this.focused = false
      this.minimized = false
      this.webContents = new EventEmitter()
      this.webContents.send = (channel, { section, deviceId }) => sent.push([channel, section, deviceId])
      this.webContents.setWindowOpenHandler = () => {}
    }
    loadURL(url) {
      this.url = url
      if (this.visible || this.paintWhileHidden) this.emit('ready-to-show')
    }
    isDestroyed() { return false }
    isVisible() { return this.visible }
    isMinimized() { return this.minimized }
    isFocused() { return this.focused }
    isMaximized() { return false }
    focus() { this.focused = true; activations.push('focus') }
    show() { this.visible = true; this.focused = true; activations.push('show') }
    restore() { this.minimized = false; this.focused = true; activations.push('restore') }
    close() { this.visible = false; this.emit('closed'); activations.push('close') }
  }
  const handlers = new Map()
  const windows = main.slice(main.indexOf('function sendPanelWindowOptions'), main.indexOf('function createTray'))
  const settingsGuest = main.slice(main.indexOf('function settingsGuestUrl'),
    main.indexOf('\n}\n', main.indexOf('function bindSettingsGuest')) + 3)
  const ipc = main.slice(main.indexOf("handleTrusted('tether:window-control'"), main.indexOf("handleTrusted('tether:services'"))
  const parent = { isDestroyed: () => false }
  const context = {
    BrowserWindow, URL, path, panelWindows: new Map(), mainWindow: parent,
    PANEL_WINDOW_CONFIGS: { settings: { title: 'Settings', width: 800, height: 600, minWidth: 450, minHeight: 300 } },
    uiOrigin: 'http://127.0.0.1:8080', packaged: false, repoRoot: '.', __dirname: '.', sendWindowStateFor: () => {},
    shotPath: '',
    nativeWorkbench: { allowCodegPreload: ({ partition }) => partition === 'persist:tether-wb-authorized' },
    handleTrusted: (channel, handler) => handlers.set(channel, handler)
  }
  vm.runInNewContext(settingsGuest + '\n' + windows + ipc, context)
  const open = (options, sender) => handlers.get('tether:panel-window-open')({ sender }, { kind: 'settings', ...options })
  await open({ section: 'general' })
  const initialUrl = panel.url
  assert.equal(windowsOpened[0].parent, parent)
  assert.equal(windowsOpened[0].modal, false)
  assert.equal(windowsOpened[0].maximizable, false)
  assert.equal(windowsOpened[0].fullscreenable, false)
  assert.equal(windowsOpened[0].resizable, true)
  assert.equal(handlers.get('tether:window-control')({ sender: panel.webContents }, 'toggle-maximize').ok, false)
  assert.equal(windowsOpened[0].webPreferences.webviewTag, true)
  const attach = (src, partition = 'persist:tether-wb-authorized') => {
    const preferences = { preload: 'untrusted.js', nodeIntegration: true }
    let denied = false
    panel.webContents.emit('will-attach-webview', { preventDefault() { denied = true } }, preferences, { src, partition })
    return { denied, preferences }
  }
  assert.equal(attach('https://codeg.example/tether-preferences?kind=terminal', 'persist:other').denied, true)
  assert.equal(attach('https://codeg.example/workspace').denied, true)
  assert.equal(attach('https://codeg.example/tether-preferences?kind=terminal&next=/workspace').denied, true)
  const allowed = attach('https://codeg.example/tether-preferences?kind=terminal')
  assert.equal(allowed.denied, false)
  assert.equal(allowed.preferences.nodeIntegration, false)
  assert.equal(allowed.preferences.preload, undefined)
  assert.equal(panel.isVisible(), true)
  assert.deepEqual(activations, ['show'])
  activations.length = 0
  await open({ kind: 'permissions', deviceId: 'device-a' })
  panel.webContents.emit('did-finish-load')
  await open({ section: 'account' })
  await open({ section: 'account' })
  assert.deepEqual(sent, [])
  assert.deepEqual(activations, [])
  handlers.get('tether:window-control')({ sender: panel.webContents, senderFrame: { url: panel.url } }, 'state')
  assert.deepEqual(sent, [['tether:panel-window-update', 'account', 'device-a']])
  // A sidebar click uses the same dispatcher as an entry from the parent.
  await open({ section: 'permissions' }, panel.webContents)
  assert.equal((await open({ kind: 'permissions', deviceId: 'device-a' })).unchanged, true)
  await open({ section: 'account' })
  assert.deepEqual(sent.slice(1), [
    ['tether:panel-window-update', 'permissions', 'device-a'],
    ['tether:panel-window-update', 'account', 'device-a']
  ])
  assert.deepEqual(activations, [])
  panel.focused = false
  await open({ section: 'account' })
  assert.deepEqual(activations, ['focus'])
  panel.visible = false
  await open({ section: 'connection' })
  assert.deepEqual(activations, ['focus', 'show'])
  activations.length = 0
  panel.minimized = true
  await open({ section: 'connection' })
  assert.deepEqual(activations, ['restore'])
  assert.equal(windowsOpened.length, 1)
  assert.equal(panel.url, initialUrl)
  assert.equal(sent.length, 4)

  const result = handlers.get('tether:window-control')({ sender: panel.webContents }, 'close')
  assert.equal(result.visible, false)
  assert.deepEqual(activations, ['restore', 'close'])
  assert.equal(sent.length, 4)

  context.shotPath = 'offscreen.png'
  activations.length = 0
  await open({ section: 'general' })
  panel.emit('ready-to-show')
  panel.minimized = true
  await open({ section: 'account' })
  assert.equal(panel.isVisible(), false)
  assert.deepEqual(activations, [])
})

test('main window close uses the persisted Tether choice without prompting in shot mode', async () => {
  const source = main.slice(main.indexOf('function bindMainWindowClose'), main.indexOf('function createTray'))
  for (const [behavior, answer, shotPath, expected] of [
    ['minimize', 0, '', ['prevent', 'hide', 'tray']],
    ['exit', 0, '', ['prevent', 'quit']],
    ['ask', 0, '', ['prevent', 'ask', 'hide', 'tray']],
    ['ask', 1, '', ['prevent', 'ask', 'quit']],
    ['ask', 2, '', ['prevent', 'ask']],
    ['ask', 1, 'offscreen.png', []],
    [null, 0, '', ['prevent', 'hide', 'tray']],
  ]) {
    const actions = []
    const win = new EventEmitter()
    win.webContents = {
      getURL: () => 'http://127.0.0.1:8080/workspace',
      executeJavaScript: async (expression) => {
        assert.match(expression, /tether\.closeBehavior/)
        return { behavior, locale: 'en' }
      },
    }
    win.isDestroyed = () => false
    win.hide = () => actions.push('hide')
    vm.runInNewContext(source + '\nbindMainWindowClose(win)', {
      URL, win, shotPath, isQuitting: false, uiOrigin: 'http://127.0.0.1:8080',
      app: { quit: () => actions.push('quit') },
      createTray: () => actions.push('tray'),
      dialog: { showMessageBox: async () => { actions.push('ask'); return { response: answer } } },
    })
    await win.listeners('close')[0]({ preventDefault: () => actions.push('prevent') })
    assert.deepEqual(actions, expected)
  }
})

test('a DSH guest attached at about:blank may establish one allowed LAN origin', () => {
  assert.match(main, /createDshWebNavigationGuard\(contents\.getURL\(\)\)/)
  assert.match(main, /contents\.on\('did-start-navigation'/)
  assert.match(main, /contents\.on\('will-redirect'/)
  assert.match(main, /navigation\.navigate\(target\)/)
  assert.match(main, /navigation\.redirect\(target, isMainFrame\)/)
})

test('dsh-native guest policy is installed before handlers and uses same-origin guard blocking ticket replay', () => {
  const attached = main.slice(main.indexOf("mainWindow.webContents.on('did-attach-webview'"), main.indexOf("mainWindow.on('closed'"))
  assert.ok(attached.indexOf('nativeWorkbench.guestPolicy(contents)') < attached.indexOf("contents.on('will-navigate'"))
  assert.match(attached, /workbenchPolicy\.serviceId === 'dsh-native'[\s\S]*?createSameOriginNavigationGuard\(workbenchPolicy\.endpoint, contents\.getURL\(\)\)/)
  const guard = dshWebNavigation.createSameOriginNavigationGuard('https://g25800.hub.example.com/?tether_native=1', 'about:blank')
  assert.equal(guard.navigate('https://g25800.hub.example.com/login'), true)
  assert.equal(guard.navigate('https://g25800.hub.example.com/tether-connect?ticket=abc'), false)
  assert.equal(guard.navigate('https://attacker.example/login'), false)
})

test('dsh-native exact guard permits only its authorized top-level endpoint', () => {
  const endpoint = 'https://g25800.hub.example.com/?tether_native=1'
  const rejected = [
    'https://g25800.hub.example.com/',
    endpoint + '&extra=1',
    endpoint + '#fragment',
    'https://attacker.example/?tether_native=1'
  ]
  for (const initial of ['', 'about:blank']) {
    const guard = dshWebNavigation.createExactEndpointNavigationGuard(endpoint, initial)
    assert.equal(guard.navigate(initial), true)
    for (const target of rejected) {
      assert.equal(dshWebNavigation.createExactEndpointNavigationGuard(endpoint, initial).navigate(target), false)
      assert.equal(dshWebNavigation.createExactEndpointNavigationGuard(endpoint, initial).didStart(target, true), false)
      assert.equal(dshWebNavigation.createExactEndpointNavigationGuard(endpoint, initial).redirect(target, true), false)
    }
    assert.equal(guard.didStart(endpoint, true), true)
    assert.equal(guard.redirect(endpoint, true), true)
    assert.equal(guard.didStart('https://attacker.example/frame', false), true)
    assert.equal(guard.redirect('https://attacker.example/frame', false), true)
  }
})

test('DSH guest binds the first approved main origin and allows same-origin 303 redirects only', () => {
  const guard = dshWebNavigation.createDshWebNavigationGuard('about:blank')
  const approved = 'http://192.168.1.50:3080/?token=guest-token'
  assert.equal(guard.navigate(approved), true)
  assert.equal(guard.origin, 'http://192.168.1.50:3080')
  assert.equal(guard.redirect('http://192.168.1.50:3080/login', true), true)
  assert.equal(guard.navigate('http://192.168.1.50:3080/workspaces', true), true)
  assert.equal(guard.redirect('http://attacker.example/login', true), false)
  assert.equal(guard.navigate('http://attacker.example/login'), false)
})

test('a DSH subframe cannot claim the first guest origin', () => {
  const guard = dshWebNavigation.createDshWebNavigationGuard('about:blank')
  assert.equal(guard.didStart('http://10.0.0.8:3080/iframe', false), true)
  assert.equal(guard.origin, '')
  assert.equal(guard.didStart('http://10.0.0.8:3080/', true), true)
  assert.equal(guard.origin, 'http://10.0.0.8:3080')
})

test('every tether IPC verifies the main frame and its local origin', () => {
  assert.match(main, /event\.senderFrame === event\.sender\.mainFrame/)
  assert.match(main, /new URL\(event\.senderFrame\.url\)\.origin === uiOrigin/)
  assert.doesNotMatch(main, /ipcMain\.handle\('tether:/)
  assert.match(main, /handleTrusted\('tether:services'/)
  assert.match(main, /handleTrusted\('tether:open-external'/)
})

test('the native surface iframe is sandboxed without top navigation', () => {
  assert.match(shared, /sandbox: 'allow-scripts allow-same-origin allow-forms allow-downloads allow-modals'/)
  assert.doesNotMatch(shared, /sandbox: '[^']*allow-top-navigation/)
})
