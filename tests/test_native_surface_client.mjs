import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import { createWebHost } from '../packages/tether-ui/src/hosts/web.js'

const clientSource = fs.readFileSync(new URL('../packages/dsh-plugin-tether-client/lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('native surface accepts only ticketed loopback, public ticket and same-host token URLs', () => {
  const start = clientSource.indexOf('    function isSafeNativeSurfaceUrl(value) {')
  const end = clientSource.indexOf('\n\n    function App()', start)
  assert.ok(start >= 0 && end > start, 'native surface URL validator is present')
  const isSafeNativeSurfaceUrl = vm.runInNewContext(clientSource.slice(start, end) + '\n; isSafeNativeSurfaceUrl', { URL })
  assert.equal(isSafeNativeSurfaceUrl('http://127.0.0.1:43123/tether-connect?ticket=one'), true)
  assert.equal(isSafeNativeSurfaceUrl('http://[::1]:43123/tether-connect?ticket=one'), true)
  assert.equal(isSafeNativeSurfaceUrl('http://127.0.0.1:57168/?token=local-one'), true)
  assert.equal(isSafeNativeSurfaceUrl('http://[::1]:57168/?token=local-one'), true)
  assert.equal(isSafeNativeSurfaceUrl('http://127.0.0.1:57168/'), false)
  assert.equal(isSafeNativeSurfaceUrl('http://127.0.0.1:57168/other?token=local-one'), false)
  assert.equal(isSafeNativeSurfaceUrl('https://g46285.8-220-198-26.sslip.io/?token=local-one'), false)
  assert.equal(isSafeNativeSurfaceUrl('http://localhost:43123/tether-connect?ticket=one'), false)
  assert.equal(isSafeNativeSurfaceUrl('http://127.0.0.1.evil.test:43123/tether-connect?ticket=one'), false)
  assert.equal(isSafeNativeSurfaceUrl('http://user:pass@127.0.0.1:43123/tether-connect?ticket=one'), false)
  assert.equal(isSafeNativeSurfaceUrl('http://user:pass@127.0.0.1:43123/?token=local-one'), false)
  assert.equal(isSafeNativeSurfaceUrl('http://127.0.0.1:43123/tether-connect'), false)
  assert.equal(isSafeNativeSurfaceUrl('https://127.0.0.1:43123/tether-connect?ticket=one'), false)
  assert.ok(clientSource.includes("const sameHostToken = parsed.pathname === '/' && !!parsed.searchParams.get('token')"),
    'same-host token URLs bypass the hub-loopback guard')
  assert.ok(clientSource.includes('surfaceBase: () => DSH_APP_BASE'),
    'the DSH host asks the local APP server for the local surface first')
  assert.ok(clientSource.includes('host.surfaceBase(isLocalTarget)'),
    'the surface descriptor asks the host for its fast path')
  assert.ok(clientSource.includes("host.kind === 'dsh' && !isLocalTarget ? '?via=hub' : ''"),
    'only remote surfaces go through the hub; the local device stays on the local route')
  assert.ok(clientSource.includes('localDeviceId: appLocalDevice'),
    'the panel passes the local device into the surface')
  const savedWindow = globalThis.window
  globalThis.window = { localStorage: { getItem: () => JSON.stringify({ url: 'https://hub.example', token: 'test-secret' }) } }
  const webHost = createWebHost({ apiBase: 'http://127.0.0.1:18892' })
  assert.equal(webHost.surfaceBase(true), 'http://127.0.0.1:18892', 'local surface keeps the local fast path')
  assert.equal(webHost.surfaceBase(false), 'https://hub.example', 'remote surface uses the selected Hub')
  if (savedWindow === undefined) delete globalThis.window
  else globalThis.window = savedWindow

  let plugin
  const React = {
    Component: class {},
    createElement() { return {} },
    createContext: (defaultValue) => ({ _currentValue: defaultValue }),
    forwardRef: (render) => render,
    useState() {}, useEffect() {}, useLayoutEffect() {}, useMemo() {}, useRef() {}, useCallback() {},
    Fragment: Symbol('Fragment')
  }
  const Native = { chatZh: {}, workspaceZh: {}, toolZh: {}, markdownLabels: () => ({}), ComposerAttachments() {} }
  const window = {
    location: { href: 'http://127.0.0.1/?tether_native=1' },
    __ModuleLoader__: { load(module) { plugin = module.factory((id) => id === 'react' ? React : id === 'tether-dsh-native-ui' ? Native : {}) } }
  }
  const monacoStart = clientSource.indexOf('var TetherMonacoRuntime=')
  const monacoEnd = clientSource.indexOf('    const EditorRuntime = TetherMonacoRuntime', monacoStart)
  assert.ok(monacoStart > 0 && monacoEnd > monacoStart, 'generated bundle contains the Monaco runtime boundary')
  const executableClientSource = clientSource.slice(0, monacoStart)
    + 'var TetherMonacoRuntime = { monaco: {} };\n'
    + clientSource.slice(monacoEnd)
  vm.runInNewContext(executableClientSource, { window, URL, setTimeout, clearTimeout, queueMicrotask, console })
  const selections = []
  const registrations = []
  const commands = []
  const injectedSlots = []
  const workspaceFiles = { list() {}, readBytes() {} }
  let undeclaredFileDragReads = 0
  const context = new Proxy({
    layout: { selectPanel(value) { selections.push(value) } },
    connection: { rpc: { call() {} } },
    remote: { workspaceFiles, pluginManager: {} },
    uiWorkspace: { startSession() {} },
    sessions: { list: { getSnapshot: () => ({ ids: [] }) } },
    inject(services, apply) {
      assert.equal(Array.from(services).join(','), 'commandUi')
      apply({
        get() { return { register(command) { commands.push(command); return () => {} } } },
        effect(register) { return register() }
      })
    },
    slots: {
      inject(name, register) { injectedSlots.push(name); register() },
      register(options, component) { registrations.push({ options, component }) }
    }
  }, {
    get(target, property, receiver) {
      if (property === 'fileDrag') {
        undeclaredFileDragReads += 1
        throw new Error('cannot get property "fileDrag" without inject')
      }
      return Reflect.get(target, property, receiver)
    }
  })
  assert.doesNotThrow(() => plugin.apply(context))
  assert.equal(undeclaredFileDragReads, 0, 'the plugin never reads a Cordis service it did not inject')
  assert.deepEqual(selections, [null])
  assert.deepEqual(injectedSlots, [
    'conversation.input.attachments',
    'conversation.hero.workspace.directoryFlow',
    'sidebar.workspaces.directoryFlow',
    'conversation.hero.workspace'
  ], 'native iframe injects only its attachment slot plus the host directory flow slots')
  const attachments = registrations.filter((item) => item.options.name === 'conversation.input.attachments')
  assert.equal(attachments.length, 1, 'the attachment slot is registered exactly once')
  assert.equal(attachments[0].options.priority, -1000)
  assert.equal(attachments[0].options.locale, 'conversation')
  const injectedSession = attachments[0].options.inject('SESSION-1')
  assert.deepEqual(Object.keys(injectedSession), ['sessionId'])
  assert.equal(injectedSession.sessionId, 'SESSION-1')
  assert.deepEqual(commands.map((command) => command.name), ['tether-target-files'],
    'the embedded surface registers only the target-file picker command; no duplicate attachment button')
})

test('native surface state is device-bound and its iframe remains mounted while hidden views change', () => {
  const stateStart = clientSource.indexOf('    function nativeSurfaceStateForDevice(state, deviceId, online) {')
  const nativeStart = clientSource.indexOf('\n\n    function NativeSurface(', stateStart)
  assert.ok(stateStart >= 0 && nativeStart > stateStart, 'device-bound surface state helpers are present')
  const helpers = vm.runInNewContext(clientSource.slice(stateStart, nativeStart) + '\n;({ nativeSurfaceStateForDevice, nativeSurfaceContainerStyle })')

  const oldReady = { deviceId: 'device-a', status: 'document-loaded', url: 'http://127.0.0.1:40001/tether-connect?ticket=a' }
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.nativeSurfaceStateForDevice(oldReady, 'device-b', true))), {
    deviceId: 'device-b', status: 'loading', url: ''
  })
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.nativeSurfaceStateForDevice(oldReady, 'device-b', false))), {
    deviceId: 'device-b', status: 'offline', url: ''
  })
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.nativeSurfaceStateForDevice(oldReady, 'device-a', false))), {
    deviceId: 'device-a', status: 'offline', url: ''
  })
  assert.equal(helpers.nativeSurfaceStateForDevice({ deviceId: 'device-b', status: 'document-loaded', url: 'http://127.0.0.1:40002/tether-connect?ticket=b' }, 'device-b', true).status, 'document-loaded')
  const hiddenLayer = helpers.nativeSurfaceContainerStyle(false, true)
  assert.equal(hiddenLayer.display, 'flex', 'a preloaded layer keeps its box while inactive')
  assert.equal(hiddenLayer.visibility, 'hidden')
  assert.equal(hiddenLayer.pointerEvents, 'none')
  assert.equal(hiddenLayer.position, 'absolute')
  assert.equal(helpers.nativeSurfaceContainerStyle(true, true).visibility, 'visible')
  assert.equal(helpers.nativeSurfaceContainerStyle(true, true).zIndex, 1)
  assert.equal(helpers.nativeSurfaceContainerStyle(false).display, 'none')

  const mainStart = clientSource.indexOf("h('main', { className: 'tether-workbench', style: { flex: '1 1 auto', display: 'flex'")
  const nativeChild = clientSource.indexOf('h(SurfaceDeck, { devices:', mainStart)
  const filesStage = clientSource.indexOf("(filesMounted || view === 'files') ? h('div'", mainStart)
  const networkStage = clientSource.indexOf("(networkMounted || view === 'network') ? h('div'", mainStart)
  const transferStage = clientSource.indexOf("(transferMounted || view === 'transfer') ? h('div'", mainStart)
  assert.ok(mainStart >= 0 && nativeChild > mainStart && filesStage > nativeChild
    && networkStage > filesStage && transferStage > networkStage,
    'the surface deck and all three staged views are siblings in the workbench')
  assert.match(clientSource.slice(nativeChild, filesStage),
    /^h\(SurfaceDeck, \{[^\n]*deviceId, localDeviceId: appLocalDevice, visible: view === 'chat', authReady: workbenchAuthReady[^\n]*\}\),\s*$/)
  assert.match(clientSource.slice(filesStage, networkStage), /stagedViewStyle\('files'\)[^}]*\}, renderExplorer\(\)\)/)
  assert.match(clientSource.slice(networkStage, transferStage), /stagedViewStyle\('network'\)[^}]*\}, renderNetwork\(\)\)/)
  assert.match(clientSource.slice(transferStage), /stagedViewStyle\('transfer'\)[^}]*\},\s*h\(createTransferPage,/)
  assert.equal(clientSource.includes('nativeSurfaceEnabled'), false, 'legacy Tether chat toggle is removed')
})


test('the native frame reloads when the DSH host pid changes', () => {
  assert.match(clientSource, /key: deviceId \+ ':' \+ \(currentState\.pid \|\| 0\)/)
  assert.match(clientSource, /pid && \(prev\.pid \|\| 0\) !== pid/)
  assert.match(clientSource, /status: 'document-loading', url: url\.href, pid: Number\(data\.pid\) \|\| 0/)
})


test('the DSH plugin embeds the local workspace with the current same-origin session', () => {
  const start = clientSource.indexOf('    function isSafeNativeSurfaceUrl(value) {')
  const end = clientSource.indexOf('\n\n    function App()', start)
  assert.ok(start >= 0 && end > start)
  const isSafe = vm.runInNewContext(clientSource.slice(start, end) + '\n; isSafeNativeSurfaceUrl',
    { URL, window: { location: { origin: 'http://127.0.0.1:43123' } } })
  assert.equal(isSafe('http://127.0.0.1:43123/'), true)
  assert.equal(isSafe('http://127.0.0.1:43124/'), false)
  assert.ok(clientSource.includes("host.kind === 'dsh' && localDeviceId && id === localDeviceId"))
})

test('the local device id participates in the surface effect dependencies', () => {
  const deps = [...clientSource.matchAll(/\}, \[([^\]]*localDeviceId[^\]]*surfaceSourceKey[^\]]*)\]\)/g)].map((match) => match[1])
  assert.equal(deps.length, 2, 'both surface effects depend on the local device and the surface source key')
  assert.ok(deps.every((list) => list.includes('authReady')), 'the surface effects wait for the host auth before loading')
  assert.ok(deps.some((list) => list.includes('attempt')), 'the preload retry effect keeps its attempt counter')
})

test('NativeSurface reports document readiness only after iframe onLoad and bounds retries', () => {
  assert.match(clientSource, /status: 'document-loading', url: url\.href/)
  assert.match(clientSource, /onLoad: \(\) => \{[\s\S]*status: 'document-loaded'/)
  assert.match(clientSource, /NATIVE_SURFACE_DOCUMENT_RETRIES = 1/)
  assert.match(clientSource, /NATIVE_SURFACE_DOCUMENT_TIMEOUT_MS = 90000/)
  assert.match(clientSource, /pollFlightRef\.current/)
  assert.match(clientSource, /document\.visibilityState === 'hidden'/)
  assert.match(clientSource, /controller\.abort\(\)/)
  assert.match(clientSource, /reportNativeSurfaceTiming\('descriptor'/)
  assert.match(clientSource, /reportNativeSurfaceTiming\('document'/)
})

test('an embedded DSH page never registers the Tether plugin', () => {
  assert.ok(clientSource.includes('window.top !== window.self'))
  assert.ok(clientSource.includes("embedded || new URL(window.location.href).searchParams.has('tether_native')"))
  assert.ok(clientSource.includes("const nativeSurfaceStyleId = 'tether-native-surface-chrome'"))
  assert.ok(clientSource.includes(':has([aria-label="全局面板"])'))
  assert.ok(clientSource.includes('border-right-color: transparent !important'))
})
