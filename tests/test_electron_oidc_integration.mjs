import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { safeDshNativeEndpoint, safeLocalDshNativeUrl, safeLocalDshSurfaceUrl } from '../packages/tether-ui/src/app.js'

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8')
const require = createRequire(import.meta.url)
const { createNativeWorkbench } = require('../apps/tether-app/native-workbench.js')
const main = read('../apps/tether-app/main.js')
const preload = read('../apps/tether-app/preload.js')
const electronHost = read('../packages/tether-ui/src/hosts/electron.js')
const shared = read('../packages/tether-ui/src/app.js')
const agentsPage = read('../packages/tether-ui/src/agents-page.js')

function dshBootstrapHarness({
  descriptorUrl = 'https://g25800.hub.example.com/tether-connect?ticket=one-time-secret',
  landingUrl = 'https://g25800.hub.example.com/?tether_native=1',
  cookies = [{ name: '__Host-tether_session', httpOnly: true, secure: true, path: '/', domain: 'g25800.hub.example.com' }]
} = {}) {
  const calls = { load: [], destroy: 0, stop: 0, clearStorage: 0, clearCache: 0, bootstrap: 0, logs: [], cookieFilters: [] }
  const serviceSession = {
    cookies: { get: async (filter) => { calls.cookieFilters.push(filter); return cookies } },
    closeAllConnections: async () => {},
    setProxy: async () => {},
    clearStorageData: async () => { calls.clearStorage += 1 },
    clearCache: async () => { calls.clearCache += 1 }
  }
  const contents = new EventEmitter()
  let currentUrl = 'about:blank'
  let stopped = false
  contents.session = serviceSession
  contents.stop = () => { stopped = true; calls.stop += 1 }
  contents.getURL = () => currentUrl
  contents.loadURL = async (url) => {
    calls.load.push(url)
    const redirectEvent = { preventDefault: () => { redirectEvent.prevented = true } }
    contents.emit('will-redirect', redirectEvent, landingUrl, false, true)
    if (redirectEvent.prevented || stopped) throw new Error('navigation stopped')
    contents.emit('did-start-navigation', {}, landingUrl, false, true)
    if (stopped) throw new Error('navigation stopped')
    currentUrl = landingUrl
  }
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://hub.example.com',
    loginSession: {
      fetch: async () => new Response(JSON.stringify({ available: true, url: descriptorUrl }), {
        status: 200, headers: { 'content-type': 'application/json' }
      })
    },
    getServiceSession: () => serviceSession,
    createBootstrapContents: () => {
      calls.bootstrap += 1
      return { contents, destroy: () => { calls.destroy += 1 } }
    },
    getActorId: async () => 'actor-a',
    getLocalDeviceId: async () => 'source-a',
    getSourceRoute: async () => ({}),
    logSafe: (event, detail) => { calls.logs.push({ event, detail }) }
  })
  return { workbench, serviceSession, calls }
}

test('workbench auth status is bridged through trusted main IPC, preload, and Electron host', () => {
  assert.match(main, /handleTrusted\('tether:workbench-auth-status',\s*refreshWorkbenchAuthStatus/)
  assert.match(preload, /workbenchAuthStatus:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('tether:workbench-auth-status'\)/)
  assert.match(electronHost, /authStatus:\s*\(\)\s*=>\s*window\.tetherApp\.workbenchAuthStatus\(\)/)
})

test('packaged APP and managed Node remain owned by the APP installer', () => {
  const packaged = main.slice(main.indexOf('if (packaged) {'), main.indexOf('\nif (candidateMode)'))
  assert.match(packaged, /env\.TETHER_APP_UPDATE_OWNER = 'app_installer'/)
  assert.match(packaged, /env\.TETHER_NODE_UPDATE_OWNER = 'app_installer'/)
  const registration = main.slice(main.indexOf('async function refreshAppUpdateBridgeRegistration('), main.indexOf('function startHubEvents('))
  assert.doesNotMatch(registration, /TETHER_NODE_UPDATE_OWNER/)
})

test('same-actor workbench refresh reuses its SSE and only rebuilds closed or changed-actor sources', async () => {
  const section = (start, end) => {
    const from = main.indexOf(start)
    const to = main.indexOf(end, from)
    assert.ok(from >= 0 && to > from, `missing main function section ${start}`)
    return main.slice(from, to)
  }
  const calls = []
  const sources = []
  class FakeEventSource {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSED = 2
    constructor(url) {
      this.url = url
      this.readyState = FakeEventSource.CONNECTING
      this.id = sources.length + 1
      sources.push(this)
      calls.push(`open:${this.id}`)
    }
    close() {
      this.readyState = FakeEventSource.CLOSED
      calls.push(`close:${this.id}`)
    }
  }
  let workbenchActorId = ''
  let hubEventsSubscribed = true
  let hubEventSource = null
  const workbenchLoginSession = {}
  const context = {
    EventSource: FakeEventSource,
    URL,
    JSON,
    Promise,
    workbenchActorId,
    hubEventsSubscribed,
    hubEventSource,
    workbenchLoginSession,
    nativeWorkbench: { clearActor: async (actorId) => { calls.push(`clear:${actorId}`); return { ok: true } } },
    refreshAppUpdateBridgeRegistration: (force = false) => { calls.push(`refresh:${force}`); return Promise.resolve(false) },
    trustedControllerOrigin: () => 'https://hub.example',
    controllerFetch: async () => new Response('{}'),
    supervisor: { device: 'DESKTOP-LOCAL' },
    updates: { isAppUpdateBridgeReconnect: (device) => device.reconnect === true },
    mainWindow: null
  }
  const source = [
    section('function closeHubEvents()', 'function safeLoginError('),
    section('async function setWorkbenchActor(', 'async function refreshAppUpdateBridgeRegistration('),
    section('function startHubEvents()', 'async function completeWorkbenchLogin(')
  ].join('\n')
  const vm = await import('node:vm')
  vm.runInNewContext(source, context)
  await vm.runInNewContext("setWorkbenchActor('actor-a')", context)
  const first = sources[0]
  await vm.runInNewContext("setWorkbenchActor('actor-a')", context)
  assert.equal(sources.length, 1, 'a repeated same-actor request keeps an OPEN/CONNECTING source')
  first.readyState = FakeEventSource.OPEN
  await vm.runInNewContext("setWorkbenchActor('actor-a')", context)
  assert.equal(sources.length, 1, 'an OPEN source also stays attached across same-actor requests')

  first.readyState = FakeEventSource.CLOSED
  await vm.runInNewContext("setWorkbenchActor('actor-a')", context)
  assert.equal(sources.length, 2, 'a CLOSED source is recreated')
  await vm.runInNewContext("setWorkbenchActor('actor-b')", context)
  assert.equal(sources.length, 3, 'a changed actor receives a fresh source')
  assert.ok(calls.indexOf('close:2') < calls.indexOf('clear:actor-a'))
  assert.ok(calls.indexOf('clear:actor-a') < calls.indexOf('open:3'))

  const reconnectSource = sources[2]
  reconnectSource.onmessage({ data: JSON.stringify({ kind: 'device', device: {
    device_id: 'DESKTOP-LOCAL', reconnect: false
  } }) })
  reconnectSource.onmessage({ data: JSON.stringify({ kind: 'device', device: {
    device_id: 'DESKTOP-LOCAL', reconnect: true
  } }) })
  assert.equal(calls.filter((call) => call === 'refresh:true').length, 1,
    'the preserved stream still delivers the targeted bridge reconnect refresh')
})

test('legacy Codeg bridge accepts only targetId and keeps the token URL in main-process guest preparation', () => {
  assert.match(main, /handleTrusted\('tether:workbench-open-legacy-codeg',[\s\S]*nativeWorkbench\.openLegacyCodeg\(targetId,[\s\S]*allowModernLocal/)
  assert.match(preload, /workbenchOpenLegacyCodeg:\s*\(targetId\)\s*=>\s*ipcRenderer\.invoke\('tether:workbench-open-legacy-codeg', targetId\)/)
  assert.match(electronHost, /openLegacyCodeg:\s*\(targetId\)\s*=>\s*window\.tetherApp\.workbenchOpenLegacyCodeg\(targetId\)/)
  assert.match(main, /nativeWorkbench\.prepareGuest\(contents\)/)
  const attachedGuest = main.slice(main.indexOf("mainWindow.webContents.on('did-attach-webview'"), main.indexOf("mainWindow.on('closed'"))
  assert.ok(attachedGuest.indexOf("contents.on('will-navigate'") < attachedGuest.indexOf('nativeWorkbench.prepareGuest(contents)'),
    'the token URL is loaded only after navigation guards are installed')
  assert.match(agentsPage, /await host\.workbench\.openLegacyCodeg\(device(?:\s*,\s*\{[^}]*forceBootstrapRevision[^}]*\})?\)/)
  assert.doesNotMatch(preload, /tokenUrl|legacyTokenUrl|token\.html/)
  assert.doesNotMatch(electronHost, /tokenUrl|legacyTokenUrl|token\.html/)
  // The Codeg runtime publishes its token bootstrap page; the renderer accepts it only
  // for the exact /token.html path and a token-shaped value, never as a general URL.
  assert.match(agentsPage, /parsed\.pathname !== '\/token\.html'/)
  assert.match(agentsPage, /\[A-Za-z0-9_-\]\{16,200\}/)
})

test('remote DSH surface uses a targetId-only native ticket exchange and blocks renderer hub route', () => {
  const nativeWorkbenchSource = read('../apps/tether-app/native-workbench.js')
  assert.match(main, /handleTrusted\('tether:workbench-open-dsh-surface',\s*async\s*\(_event,\s*targetId\)\s*=>\s*\{\s*try\s*\{\s*return\s+await\s+nativeWorkbench\.openDshSurface\(targetId\)\s*\}\s*catch\b/)
  assert.match(preload, /workbenchOpenDshSurface:\s*\(targetId\)\s*=>\s*ipcRenderer\.invoke\('tether:workbench-open-dsh-surface', targetId\)/)
  assert.match(electronHost, /openDshSurface:\s*\(targetId\)\s*=>\s*window\.tetherApp\.workbenchOpenDshSurface\(targetId\)/)
  assert.match(nativeWorkbenchSource, /contents\.loadURL\(ticketUrl\.toString\(\)\)/)
  assert.doesNotMatch(nativeWorkbenchSource, /serviceSession\.fetch\(ticketUrl/)
  assert.match(nativeWorkbenchSource, /cookie\.name\.startsWith\('__Host-tether_'\)/)
  assert.match(main, /decodeURIComponent\(decodedPath\)[\s\S]*?DSH surface route requires a separate trusted flow/)
  assert.match(shared, /data\.nativeService/)
  assert.match(shared, /native-document-error/)
  assert.match(shared, /document\.body\.children\.length > 0/)
  assert.match(shared, /safeDshNativeEndpoint\(/)
  const attachedGuest = main.slice(main.indexOf("mainWindow.webContents.on('did-attach-webview'"), main.indexOf("mainWindow.on('closed'"))
  assert.ok(attachedGuest.indexOf('nativeWorkbench.guestPolicy(contents)') < attachedGuest.indexOf("contents.on('will-navigate'"))
  assert.match(attachedGuest, /createSameOriginNavigationGuard\(workbenchPolicy\.endpoint, contents\.getURL\(\)\)/)
})

test('renderer accepts only the exact token-free native DSH endpoint', () => {
  assert.equal(safeDshNativeEndpoint('https://g25800.hub.example.com/?tether_native=1'),
    'https://g25800.hub.example.com/?tether_native=1')
  assert.equal(safeDshNativeEndpoint('https://g25800.hub.example.com:8443/?tether_native=1'), '')
  assert.equal(safeDshNativeEndpoint('https://g25800.hub.example.com/?tether_native=1&extra=1'), '')
  assert.equal(safeDshNativeEndpoint('https://g25800.hub.example.com/wrong?tether_native=1'), '')
  assert.equal(safeDshNativeEndpoint('https://g25800.hub.example.com/?tether_native=1#fragment'), '')
})

test('local target takes the loopback descriptor before the Hub ticket and falls back on absence', () => {
  assert.equal(safeLocalDshSurfaceUrl('http://127.0.0.1:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'),
    'http://127.0.0.1:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk')
  assert.equal(safeLocalDshSurfaceUrl('http://[::1]:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'),
    'http://[::1]:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk')
  assert.equal(safeLocalDshSurfaceUrl('https://127.0.0.1:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'), '')
  assert.equal(safeLocalDshSurfaceUrl('http://127.0.0.1:59999/?token=short'), '')
  assert.equal(safeLocalDshSurfaceUrl('http://127.0.0.1:59999/'), '')
  assert.equal(safeLocalDshSurfaceUrl('http://127.0.0.1:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk&extra=1'), '')
  assert.equal(safeLocalDshSurfaceUrl('http://127.0.0.1:59999/other?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'), '')
  assert.equal(safeLocalDshSurfaceUrl('http://127.0.0.1.evil.test:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'), '')
  assert.equal(safeLocalDshSurfaceUrl('http://user:pass@127.0.0.1:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'), '')

  const approved = 'http://127.0.0.1:59999/?token=RCFJ0MzxTZMiuMfy0864gI2Wd-RKuJgFDnOJlYHfOXk'
  assert.equal(safeLocalDshNativeUrl('http://127.0.0.1:59999/?tether_native=1', approved),
    'http://127.0.0.1:59999/?tether_native=1')
  assert.equal(safeLocalDshNativeUrl('http://127.0.0.1:59999/', approved), '')
  assert.equal(safeLocalDshNativeUrl('http://127.0.0.1:60000/?tether_native=1', approved), '')
  assert.equal(safeLocalDshNativeUrl('http://127.0.0.1:59999/?tether_native=1&token=x', approved), '')

  // The renderer delegates the local fast path to the main process. The local
  // bootstrap consumes authenticated_url inside the stable workbench partition,
  // then the direct guest re-enters the mapped page after DSH's 303 exchange.
  assert.match(shared, /isLocalTarget[\s\S]*const service = await host\.workbench\.openDshSurface\(id\)/)
  assert.match(shared, /data\.nativeService[\s\S]*service\.localDirect === true/)
  assert.match(shared, /safeLocalDshSurfaceUrl\(service\.endpoint\)/)
  assert.match(shared, /partition: service\.partition, localDirect: localService/)
  assert.match(shared, /try \{ guestUrl = guest\.getURL\(\) \} catch \(_\) \{ return \}/)
  assert.match(shared, /safeLocalDshNativeUrl\(guestUrl, state\.url\)/)
  assert.match(shared, /guest !== readyGuestRef\.current \|\| !guest\.isConnected/)
  assert.match(shared, /landed\.searchParams\.get\('tether_native'\) === '1'/)
  assert.match(shared, /guest\.loadURL\(approvedUrl\.origin \+ '\/\?tether_native=1'\)/)
  assert.match(shared, /const service = await host\.workbench\.openDshSurface\(id\)/)
})

test('hidden bootstrap navigation receives the ticket but public result and managed guest never do', async () => {
  const { workbench, serviceSession, calls } = dshBootstrapHarness()
  const opened = await workbench.openDshSurface('target-a')
  assert.deepEqual(calls.load, ['https://g25800.hub.example.com/tether-connect?ticket=one-time-secret'])
  assert.equal(opened.endpoint, 'https://g25800.hub.example.com/?tether_native=1')
  assert.equal(JSON.stringify(opened).includes('ticket'), false)
  assert.equal(JSON.stringify(opened).includes('one-time-secret'), false)
  assert.equal(calls.destroy, 1)
  assert.deepEqual(calls.logs, [])
  assert.deepEqual(calls.cookieFilters, [{}])
  assert.equal(workbench.allowGuest(opened.partition, opened.endpoint), true)
  assert.equal(workbench.allowGuest(opened.partition, 'https://g25800.hub.example.com/login'), true)
  assert.equal(workbench.allowGuest(opened.partition, 'https://g25800.hub.example.com/tether-connect?ticket=one-time-secret'), false)
  assert.equal(workbench.allowGuest(opened.partition, 'https://attacker.example/'), false)
  let loadCalls = 0
  const attachedGuest = {
    session: serviceSession,
    getURL: () => '',
    loadURL: async () => { loadCalls += 1 }
  }
  const policy = workbench.guestPolicy(attachedGuest)
  assert.deepEqual(policy, { managed: true, serviceId: 'dsh-native', endpoint: opened.endpoint, localSurface: false })
  assert.equal(JSON.stringify(policy).includes('ticket'), false)
  assert.equal(JSON.stringify(policy).includes('one-time-secret'), false)
  assert.deepEqual(workbench.guestPolicy({ session: {}, getURL: () => '' }), { managed: false })
  const result = await workbench.prepareGuest(attachedGuest)
  assert.deepEqual(result, { managed: true, prepared: false })
  assert.equal(loadCalls, 0)
  await workbench.close('target-a', 'dsh-native', opened.grantId)
  assert.throws(() => workbench.guestPolicy(attachedGuest), /guest 与活动授权不匹配/)
})

test('hidden DSH bootstrap destroys and clears its partition on unsafe landing or missing cookie', async () => {
  const scenarios = [
    { name: 'cross origin', options: { landingUrl: 'https://attacker.example/?tether_native=1' }, stopped: true, stage: 'navigate-bootstrap' },
    { name: 'wrong landing', options: { landingUrl: 'https://g25800.hub.example.com/wrong?tether_native=1' }, stage: 'validate-endpoint' },
    { name: 'missing cookie', options: { cookies: [] }, stage: 'validate-cookie' },
    { name: 'cookie for another domain', options: { cookies: [{ name: '__Host-tether_session', httpOnly: true, secure: true, path: '/', domain: 'other.example.com' }] }, stage: 'validate-cookie' }
  ]
  for (const scenario of scenarios) {
    const { workbench, calls } = dshBootstrapHarness(scenario.options)
    await assert.rejects(workbench.openDshSurface('target-a'), (error) => {
      assert.equal(error.message, 'DSH gateway 票据兑换失败。', scenario.name)
      assert.equal(error.message.includes('ticket'), false, scenario.name)
      return true
    })
    assert.equal(calls.destroy, 1, scenario.name)
    assert.equal(calls.clearStorage, 1, scenario.name)
    assert.equal(calls.clearCache, 0, scenario.name + ': cached assets are kept, credentials are not')
    assert.deepEqual(calls.logs, [{
      event: 'dsh-bootstrap-failed-' + scenario.stage,
      detail: { targetId: 'target-a', serviceId: 'dsh-native' }
    }], scenario.name)
    assert.doesNotMatch(JSON.stringify(calls.logs), /one-time-secret|g25800|attacker/i, scenario.name)
    if (scenario.stopped) assert.ok(calls.stop >= 1, scenario.name)
  }
})

test('main owns the hidden bootstrap window with locked-down web preferences', () => {
  const bootstrapFactory = main.slice(main.indexOf('createBootstrapContents: (partition)'), main.indexOf('getLocalDeviceId:', main.indexOf('createBootstrapContents: (partition)')))
  assert.match(bootstrapFactory, /new BrowserWindow\(\{\s*show: false,/)
  const preferences = bootstrapFactory.match(/webPreferences:\s*\{([^}]*)\}/)?.[1] || ''
  assert.match(preferences, /^\s*partition,/m)
  for (const key of ['javascript', 'images', 'nodeIntegration', 'contextIsolation', 'sandbox', 'webSecurity']) {
    const enabled = ['contextIsolation', 'sandbox', 'webSecurity'].includes(key)
    assert.match(preferences, new RegExp('^\\s*' + key + ': ' + enabled + ',?\\s*$', 'm'))
  }
  assert.match(bootstrapFactory, /webContents\.setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/)
})

test('dsh-native rejects a gateway URL on a non-default public HTTPS port', async () => {
  let bootstrapCalls = 0
  const workbench = createNativeWorkbench({
    controllerUrl: 'https://hub.example.com',
    loginSession: {
      fetch: async () => new Response(JSON.stringify({
        available: true,
        url: 'https://g25800.hub.example.com:8443/tether-connect?ticket=one-time-secret'
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    getServiceSession: () => ({ cookies: { get: async () => [] } }),
    createBootstrapContents: () => { bootstrapCalls += 1; throw new Error('must not create bootstrap') },
    getActorId: async () => 'actor-a',
    getLocalDeviceId: async () => 'source-a',
    getSourceRoute: async () => ({})
  })
  await assert.rejects(workbench.openDshSurface('target-a'), /Hub 返回了无效的 DSH gateway。/)
  assert.equal(bootstrapCalls, 0)
})

test('desktop login opens Casdoor authorization externally using fixed public-client PKCE settings', () => {
  assert.match(main, /redirectUri:\s*'http:\/\/127\.0\.0\.1:18893\/oauth\/callback'/)
  assert.match(main, /clientId:\s*'tether-desktop'/)
  assert.match(main, /openExternal:\s*candidateMode\s*&&\s*String\(env\.TETHER_OIDC_BOOTSTRAP_CREDENTIALS_FILE/)
  assert.match(main, /:\s*\(url\)\s*=>\s*shell\.openExternal\(url\)/)
  assert.match(main, /const login = await oidcAuth\.beginLogin\(\)/)
  assert.doesNotMatch(main, /\/oauth2\/start|workbenchLoginWindow|title:\s*'Tether 登录'/)
})

test('installed Windows --sign-in invokes the normal browser login for first and existing instances', () => {
  assert.match(main, /packaged\s*&&\s*!candidateMode\s*&&\s*process\.platform\s*===\s*'win32'[\s\S]*?process\.argv\.includes\('--sign-in'\)/)
  assert.match(main, /commandLine\.some\(\(argument\)\s*=>\s*argument\s*===\s*'--sign-in'\)/)
  assert.match(main, /signInIntent\.mode === 'device'[\s\S]*?: await openWorkbenchLogin\(\)/)
  assert.match(main, /app\.whenReady\(\)\.then\(async \(\) => \{[\s\S]{0,500}?await createWindow\(\)\s*startupComplete = true\s*await runInstalledSignIn\(\)/)
  assert.doesNotMatch(main, /commandLine[^\n]*(?:issuer|credentialsFile|TETHER_OIDC)/)
})

test('installed Windows --device-sign-in displays only the user code and verification URI', () => {
  assert.match(main, /process\.argv\.includes\('--device-sign-in'\)/)
  assert.match(main, /commandLine\.some\(\(argument\)\s*=>\s*argument\s*===\s*'--device-sign-in'\)/)
  assert.match(main, /await openWorkbenchDeviceLogin\(\{ writeResultToStdout: signInIntent\.writeResultToStdout \}\)/)
  assert.match(main, /beginDeviceLogin\(\(\{ userCode, verificationUri, expiresIn \}\) => \{[\s\S]*?JSON\.stringify\(\{ verification_uri: verificationUri, user_code: userCode, expires_in: expiresIn \}\)/)
  assert.match(main, /if \(!parent\) publishWorkbenchLogin\(\{ state: 'device_code', userCode, verificationUri \}\)/)
  assert.match(main, /openWorkbenchDeviceLogin\(\{ parent: BrowserWindow\.fromWebContents\(event\.sender\)/)
  assert.match(main, /login\.verificationUri, \{ agentId: 'tether', onCancel: login\.cancel \}/)
  assert.match(shared, /result\.state === 'device_code'[\s\S]*?setDeviceLoginInfo\(\{ userCode: result\.userCode, verificationUri: result\.verificationUri \}\)/)
  assert.doesNotMatch(shared, /result\.deviceCode|result\.device_code/)
  assert.doesNotMatch(preload, /deviceCode|device_code/)
})

test('login failures preserve the useful main-process error in IPC and renderer state', () => {
  assert.match(main, /catch \(error\) \{\s*return \{ ok: false, error: String\(error && error\.message \|\| error \|\| '桌面登录未完成'\) \}/)
  assert.match(main, /\{ state: 'closed', error: safeLoginError\(error\) \}/)
  assert.match(shared, /if \(result\.error\) setStateRefreshError\(result\.error\)/)
})

test('explicit OIDC logout persists disabling legacy bearer and cookie fallback', () => {
  assert.match(main, /function setDesktopAuthMode\(mode\) \{\s*const config = readHubConfig\(\)\s*if \(config\.desktopAuthMode === mode\) return\s*writeHubConfig\(\{ \.\.\.config, desktopAuthMode: mode \}\)/)
  assert.match(main, /setDesktopAuthMode\('oidc'\)\s*let actorId = workbenchActorId/)
  assert.match(main, /const allowLegacyFallback = readHubConfig\(\)\.desktopAuthMode !== 'oidc'/)
  assert.match(main, /if \(allowLegacyFallback && legacyUserToken\)/)
  assert.match(main, /if \(allowLegacyFallback && workbenchLoginSession\)/)
  assert.match(main, /login\.completion\.then\(confirmWorkbenchLogin\)/)
  assert.match(main, /function confirmWorkbenchLogin\(\) \{\s*setDesktopAuthMode\('oidc'\)/)
})

test('Controller cookie fallback is rejected after explicit OIDC logout', () => {
  const controllerFetch = main.slice(main.indexOf('async function controllerFetch'), main.indexOf('async function validateControllerSession'))
  assert.match(controllerFetch, /if \(readHubConfig\(\)\.desktopAuthMode === 'oidc'\) throw new Error\('Controller login required'\)/)
  assert.ok(controllerFetch.indexOf("desktopAuthMode === 'oidc'") < controllerFetch.indexOf("controllerAuthMode === 'legacy-bearer'"))
  assert.ok(controllerFetch.indexOf("desktopAuthMode === 'oidc'") < controllerFetch.indexOf('workbenchLoginSession.fetch('))
})

test('OIDC Controller fetch delegates Bearer injection to oidcAuth while legacy bearer stays unchanged', () => {
  const controllerFetch = main.slice(main.indexOf('async function controllerFetch'), main.indexOf('async function validateControllerSession'))
  const oidcBranch = controllerFetch.slice(controllerFetch.indexOf("if (controllerAuthMode === 'oidc'"), controllerFetch.indexOf('if (readHubConfig()'))
  const legacyBranch = controllerFetch.slice(controllerFetch.indexOf("if (controllerAuthMode === 'legacy-bearer'"), controllerFetch.indexOf('if (!workbenchLoginSession)'))
  assert.doesNotMatch(oidcBranch, /headers\.set\(['"]Authorization['"]/i)
  assert.match(oidcBranch, /oidcAuth\.fetch\(target\.toString\(\), \{ \.\.\.init, headers: Object\.fromEntries\(headers\.entries\(\)\), redirect: 'error' \}\)/)
  assert.doesNotMatch(oidcBranch, /credentials:\s*'omit'/)
  assert.match(legacyBranch, /fetch\(target\.toString\(\), \{ \.\.\.init, headers, credentials: 'omit', redirect: 'error' \}\)/)
  const oidcAuthSource = read('../apps/tether-app/oidc-auth.js')
  assert.match(oidcAuthSource, /async function fetchWithAuth[\s\S]*?await ensureSession\(\)[\s\S]*?Authorization: `Bearer \$\{token\}`/)
  const nativeWorkbench = main.slice(main.indexOf('nativeWorkbench = createNativeWorkbench'), main.indexOf('const { createWebServer }'))
  const hubRequest = main.slice(main.indexOf("handleTrusted('tether:hub-request'"), main.indexOf("handleTrusted('tether:app-info'"))
  assert.match(nativeWorkbench, /getActorId:\s*async \(targetId\) => \{[\s\S]*?const response = await controllerFetch\(new URL\('\/api\/auth\/me', controller\)\.toString\(\), \{ redirect: 'error' \}\)/)
  assert.doesNotMatch(nativeWorkbench, /getActorId:[\s\S]*?workbenchLoginSession\.fetch/)
  assert.match(hubRequest, /const response = await controllerFetch\(target\.toString\(\), \{\s*method,\s*headers:/)
  assert.doesNotMatch(hubRequest, /workbenchLoginSession\.fetch/)
})

test('legacy cookie auth probe treats redirects as unauthenticated without exposing fetch errors', () => {
  const legacyCookieProbe = main.slice(main.indexOf('if (allowLegacyFallback && workbenchLoginSession)'), main.indexOf("controllerAuthMode = ''", main.indexOf('if (allowLegacyFallback && workbenchLoginSession)')))
  const legacyBinding = main.slice(main.indexOf("handleTrusted('tether:workbench-bind-legacy'"), main.indexOf("handleTrusted('tether:workbench-register-account'"))
  const validateControllerSession = main.slice(main.indexOf('async function validateControllerSession'), main.indexOf('async function refreshWorkbenchAuthStatus'))
  assert.match(legacyCookieProbe, /credentials: 'include', redirect: 'manual'/)
  assert.match(legacyBinding, /workbenchLoginSession\.fetch\(new URL\('\/api\/auth\/login'/)
  assert.match(legacyBinding, /workbenchLoginSession\.fetch\(new URL\('\/api\/auth\/identity\/bind'/)
  assert.match(validateControllerSession, /if \(!response\.ok\) \{[\s\S]*?return \{ authenticated: false, identityUnbound:/)
  assert.doesNotMatch(validateControllerSession, /throw new Error|Attempted to redirect/i)
  assert.match(shared, /登录后即可连接工作区和其他设备/)
  assert.match(main, /localRequiresHub: !!supervisor\.remoteUrl && supervisor\.nodeMode === 'external' && !supervisor\.hasLocalNodeApi\(\)/)
})

test('legacy cookie probe rejection returns unauthenticated without an error payload', () => {
  const start = main.indexOf('if (allowLegacyFallback && workbenchLoginSession)')
  const legacyCookieProbe = main.slice(start, main.indexOf("\n  controllerAuthMode = ''", start))
  assert.match(legacyCookieProbe, /try \{[\s\S]*?workbenchLoginSession\.fetch[\s\S]*?\} catch \(_\) \{\s*controllerAuthMode = ''\s*workbenchBindingPending = false\s*return \{ authenticated: false, identityUnbound: false \}/)
  const rejection = legacyCookieProbe.slice(legacyCookieProbe.indexOf('} catch (_)'))
  assert.doesNotMatch(rejection, /error\s*:/)
})

test('OIDC tokens remain in the main process and auth status only returns identity state', () => {
  assert.doesNotMatch(preload, /authorizationHeader|accessToken|oidcAuth|oidc-session/i)
  assert.doesNotMatch(electronHost, /authorizationHeader|accessToken|oidcAuth/i)
  assert.match(main, /return \{ \.\.\.result, authenticated: result\.authenticated, source: 'oidc',\s*localEnrollmentAvailable: result\.authenticated && canEnrollLocalDevice\(\) \}/)
  assert.doesNotMatch(main, /webContents\.send\([^\n]*token|webContents\.send\([^\n]*accessToken/i)
})

test('renderer confirms desktop auth before loading Hub state or creating native surfaces', () => {
  const loadState = shared.slice(shared.indexOf('const loadState = React.useCallback'), shared.indexOf("React.useEffect(() => {\n        if (!desktopAuthRequired", shared.indexOf('const loadState = React.useCallback')))
  assert.match(loadState, /!workbenchAuthReadyRef\.current\) return/)
  assert.match(loadState, /api\('\/api\/state'\)/)
  assert.match(shared, /host\.workbench\.authStatus\(\)\.then/)
  assert.match(shared, /if \(!authReady\).*?fetchSurfaceDescriptor/s)
  assert.match(shared, /if \(!authReady \|\| !deviceId \|\| !online \|\| !visible/)
  assert.match(shared, /const mountedIds = localOnly \? \[localDeviceId\]/)
  assert.match(shared, /wanted\.length && !ids\.includes\(wanted\[0\]\)/)
  assert.match(shared, /if \(authReady && !localOnly && keep\)/)
  assert.match(shared, /visible: view === 'chat', authReady: workbenchAuthReady/)
})
