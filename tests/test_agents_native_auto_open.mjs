import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createAgentsPage, readCodegEditorPreferences } from '../packages/tether-ui/src/agents-page.js'

function hookRenderer(executeGuest = () => undefined) {
  const instances = new Map()
  const guests = new Map()
  const pending = []
  let current = null
  const React = {
    createElement(type, props, ...children) {
      if ((type === 'webview' || type === 'iframe') && props?.ref && typeof props.ref === 'object') {
        let guest = guests.get(props.key)
        if (!guest) {
          const listeners = new Map()
          guest = {
            url: props.src,
            sent: [],
            getURL() { return this.url },
            isLoadingMainFrame() { return false },
            addEventListener(name, listener) {
              if (!listeners.has(name)) listeners.set(name, new Set())
              listeners.get(name).add(listener)
            },
            removeEventListener(name, listener) { listeners.get(name)?.delete(listener) },
            emit(name, event) { for (const listener of listeners.get(name) || []) listener(event) },
            async send(...args) { this.sent.push(args) },
            executeJavaScript(script) { return Promise.resolve(executeGuest(script)) },
            navigate(url) {
              this.url = url
              this.emit('did-navigate-in-page', { isMainFrame: true, url })
            }
          }
          if (type === 'iframe') guest.contentWindow = { postMessage: (...args) => guest.sent.push(args) }
          guests.set(props.key, guest)
        } else {
          guest.url = props.src
        }
        props.ref.current = guest
      }
      if (type === 'div' && props?.key === 'codeg:home' && props.ref) {
        props.ref.current = {
          querySelector: (selector) => findElement(children, selector)?.props?.ref?.current ?? null
        }
      }
      return { type, props: props || {}, children }
    },
    useState(initial) {
      const slot = current.cursor++
      if (!(slot in current.hooks)) current.hooks[slot] = typeof initial === 'function' ? initial() : initial
      const instance = current
      return [instance.hooks[slot], (value) => {
        const next = typeof value === 'function' ? value(instance.hooks[slot]) : value
        if (!Object.is(next, instance.hooks[slot])) instance.hooks[slot] = next
      }]
    },
    useRef(initial) {
      const slot = current.cursor++
      if (!(slot in current.hooks)) current.hooks[slot] = { current: initial }
      return current.hooks[slot]
    },
    useEffect(effect, dependencies) {
      const slot = current.cursor++
      const previous = current.hooks[slot]
      if (!previous || dependencies.some((value, index) => !Object.is(value, previous.dependencies[index]))) {
        pending.push({ instance: current, slot, effect, dependencies })
      }
    }
  }
  const invoke = (component, props, path) => {
    let instance = instances.get(path)
    if (!instance) { instance = { hooks: [], cursor: 0 }; instances.set(path, instance) }
    const previous = current
    instance.cursor = 0
    current = instance
    const output = component(props)
    current = previous
    return expand(output, path)
  }
  const expand = (node, path) => {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, path + '/' + index))
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function' && ['AgentTargetPage', 'AgentHome'].includes(node.type.name)) {
      return invoke(node.type, node.props, path)
    }
    return { ...node, children: expand(node.children || [], path) }
  }
  return {
    React,
    navigateWebview(key, url) { guests.get(key)?.navigate(url) },
    unmount() {
      for (const { hooks } of instances.values()) for (const hook of hooks) hook?.cleanup?.()
    },
    async render(props) {
      let tree
      for (let round = 0; round < 12; round += 1) {
        pending.length = 0
        tree = invoke(createAgentsPage, props, 'root')
        for (const entry of pending.splice(0)) {
          const previous = entry.instance.hooks[entry.slot]
          if (previous && previous.cleanup) previous.cleanup()
          current = entry.instance
          const cleanup = entry.effect()
          current = null
          entry.instance.hooks[entry.slot] = { dependencies: entry.dependencies, cleanup }
        }
        await new Promise((resolve) => setImmediate(resolve))
      }
      return tree
    }
  }
}

function textContent(node) {
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (!node || typeof node !== 'object') return String(node || '')
  return textContent(node.children || [])
}

function findButton(node, label) {
  if (Array.isArray(node)) {
    for (const child of node) { const found = findButton(child, label); if (found) return found }
    return null
  }
  if (!node || typeof node !== 'object') return null
  if (node.type === 'button' && textContent(node).includes(label)) return node
  return findButton(node.children || [], label)
}

function findElement(node, type) {
  if (Array.isArray(node)) {
    for (const child of node) { const found = findElement(child, type); if (found) return found }
    return null
  }
  if (!node || typeof node !== 'object') return null
  if (node.type === type) return node
  return findElement(node.children || [], type)
}

function pageProps(React, open, calls, options = {}) {
  return {
    React,
    Glyph: () => null,
    C: new Proxy({}, { get: () => '#777' }),
    post: options.post || (async (url) => url.endsWith('/terminal_shells')
      ? { shells: [{ id: 'herdr', available: true }], herdr_installed: true, herdr_pending_panes: 1, herdr_native_agent_start: 1 }
      : { harnesses: [] }),
    devices: [{ device_id: 'target-a', online: true, name: 'Target A' }],
    localDevice: 'target-a',
    activeDevice: 'target-a',
    isActive: options.isActive === undefined ? true : options.isActive,
    host: { kind: 'app', workbench: {
      catalog: async () => {
        calls.catalog += 1
        return options.catalog || { protocol: 1, services: [{ id: 'codeg', state: 'ready' }] }
      },
      open: async (targetId, serviceId) => {
        calls.open += 1
        return open(targetId, serviceId)
      },
      openLegacyCodeg: options.openLegacyCodeg,
      openDshSurface: async () => { calls.dsh += 1 },
      view: async () => ({ ok: true })
    } }
  }
}

const herdrRequest = 'tether:herdr-terminal'
const herdrReply = 'tether:herdr-terminal-reply'
const herdrCapabilities = {
  herdr_installed: true, herdr_pending_panes: 1, herdr_empty_workspace: 1,
  herdr_theme_reload: 1, herdr_native_agent_start: 1
}
const flushHerdr = () => new Promise((resolve) => setImmediate(resolve))

test('CodeG webview bridges Device FS operations and drops the old target reply', async () => {
  const previousWindow = globalThis.window
  const events = new EventTarget()
  globalThis.window = { innerHeight: 900, addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events) }
  const renderer = hookRenderer()
  try {
    const base = 'https://controller.example.test'
    const calls = { catalog: 0, open: 0, dsh: 0 }
    const requests = []
    let finishPoll
    const props = pageProps(renderer.React, async (targetId) => ({
      targetId, serviceId: 'codeg', endpoint: 'https://' + targetId + '.example.test/',
      partition: 'persist:codeg-' + targetId, managedBootstrap: true
    }), calls, { post: async (url, body, pinnedBase) => {
      if (pinnedBase === undefined) return { harnesses: [], shells: [] }
      requests.push([url, body, pinnedBase])
      if (url.endsWith('/terminal_shells')) return herdrCapabilities
      if (url.endsWith('/terminal_poll')) return new Promise((resolve) => { finishPoll = resolve })
      if (url.endsWith('/terminal_write')) throw Object.assign(new Error('mesh timeout'), { code: 'network_error', status: 504 })
      return { session_id: 'restored-session' }
    } })
    props.host.activeApiBase = () => base
    props.devices.push({ device_id: 'target-b', online: true })
    const guest = findElement(await renderer.render(props), 'webview').props.ref.current
    const send = (id, action, args, channel = herdrRequest) => guest.emit('ipc-message', { channel, args: [{ id, action, args }] })
    send('wrong-channel', 'poll', { capabilities: true }, 'ignored')
    guest.url = 'https://untrusted.example.test/'
    send('wrong-origin', 'poll', { capabilities: true })
    assert.deepEqual(requests, [])
    guest.url = 'https://target-a.example.test/workspace'

    send('capabilities', 'poll', { capabilities: true, session_id: 'ignored' })
    await flushHerdr()
    assert.deepEqual(guest.sent[0], [herdrReply, { id: 'capabilities', ok: true, data: herdrCapabilities }])
    send('split', 'start', {
      cwd: '/project', cols: 100, rows: 30, herdr_agent_type: 'codex', herdr_session_id: 'restored-session',
      pending_pane_id: 'pane-2', herdr_theme: 'nord', command: ['ignored'], shell: 'ignored', herdr_codeg: 0
    })
    send('input', 'write', { session_id: 'restored-session', data: 'YQ==', herdr_only: 0 })
    await flushHerdr()
    assert.deepEqual(requests, [
      ['/api/devices/target-a/fs/terminal_shells', {}, base],
      ['/api/devices/target-a/fs/terminal_start', { herdr_codeg: 1, cwd: '/project', cols: 100, rows: 30,
        herdr_agent_type: 'codex', herdr_session_id: 'restored-session', pending_pane_id: 'pane-2', herdr_theme: 'nord' }, base],
      ['/api/devices/target-a/fs/terminal_write', { herdr_only: 1, session_id: 'restored-session', data: 'YQ==' }, base]
    ])
    assert.deepEqual(guest.sent[1], [herdrReply, { id: 'split', ok: true, data: { session_id: 'restored-session' } }])
    assert.deepEqual(guest.sent[2], [herdrReply, { id: 'input', ok: false,
      error: { code: 'network_error', message: 'mesh timeout', status: 504 } }])

    send('stale', 'poll', { session_id: 'restored-session', since: 0 })
    assert.deepEqual(requests.at(-1), ['/api/devices/target-a/fs/terminal_poll', { herdr_only: 1, session_id: 'restored-session', since: 0 }, base])
    await renderer.render({ ...props, activeDevice: 'target-b' })
    finishPoll({ data: 'old-device output' })
    await flushHerdr()
    assert.equal(guest.sent.length, 3)
  } finally {
    renderer.unmount()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('CodeG iframe checks source and origin and discards a pre-navigation Herdr reply', async () => {
  const previousWindow = globalThis.window
  const events = new EventTarget()
  globalThis.window = { innerHeight: 900, location: { href: 'https://controller.example.test/' },
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) }
  const renderer = hookRenderer()
  try {
    const origin = 'https://codeg.example.test'
    const base = 'https://controller.example.test'
    const requests = []
    let capabilities = { herdr_installed: true }
    let finishTheme
    const props = pageProps(renderer.React, null, {}, { post: async (url, body, pinnedBase) => {
      if (url.endsWith('/agents_runtime_start')) return { running: true, url: origin + '/token.html' }
      if (pinnedBase === undefined) return { harnesses: [], shells: [] }
      requests.push([url, body, pinnedBase])
      if (url.endsWith('/terminal_shells')) return capabilities
      return new Promise((resolve) => { finishTheme = resolve })
    } })
    props.host = { kind: 'web', activeApiBase: () => base }
    const frame = findElement(await renderer.render(props), 'iframe').props.ref.current
    const send = (id, action, args, source = frame.contentWindow, eventOrigin = origin) => events.dispatchEvent(
      Object.assign(new Event('message'), { data: { type: herdrRequest, id, action, args }, source, origin: eventOrigin })
    )
    send('wrong-source', 'poll', { capabilities: true }, {})
    send('wrong-origin', 'poll', { capabilities: true }, frame.contentWindow, base)
    assert.deepEqual(requests, [])

    const args = { session_id: 'restored-session', herdr_theme: 'nord' }
    send('old-node', 'theme', args)
    await flushHerdr()
    assert.equal(requests.length, 1)
    assert.equal(frame.sent.at(-1)[0].error.code, 'upgrade_required')

    capabilities = herdrCapabilities
    send('capabilities', 'poll', { capabilities: true })
    await flushHerdr()
    assert.deepEqual(frame.sent.at(-1), [
      { type: herdrReply, id: 'capabilities', ok: true, data: herdrCapabilities }, origin
    ])
    send('stale-theme', 'theme', args)
    assert.deepEqual(requests.at(-1), ['/api/devices/target-a/fs/terminal_theme', { ...args, herdr_only: 1 }, base])
    frame.emit('load', {})
    finishTheme(args)
    await flushHerdr()
    const replies = frame.sent.filter((entry) => entry[0]?.type === herdrReply)
    assert.equal(replies.at(-1)[0].id, 'capabilities')
  } finally {
    renderer.unmount()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('native Agents keeps hidden tabs dormant and auto-opens Codeg directly once visible', async () => {
  const previousWindow = globalThis.window
  globalThis.window = { innerHeight: 900, addEventListener() {}, removeEventListener() {} }
  try {
    const success = { targetId: 'target-a', serviceId: 'codeg', endpoint: 'https://codeg.example.test', partition: 'persist:codeg', bootstrapRevision: 1 }
    const calls = { catalog: 0, open: 0, dsh: 0 }
    const renderer = hookRenderer()
    const props = pageProps(renderer.React, async (targetId, serviceId) => {
      assert.equal(targetId, 'target-a')
      assert.equal(serviceId, 'codeg')
      return success
    }, calls)
    let tree = await renderer.render({ ...props, isActive: false })
    assert.equal(calls.open, 0, 'a hidden Agents page does not open Codeg in the background')
    assert.equal(calls.dsh, 0, 'the Agents page never opens a DSH surface itself')
    tree = await renderer.render(props)
    assert.equal(calls.catalog, 1, 'the native catalog is read once')
    assert.equal(calls.open, 1, 'a visible ready native catalog auto-opens Codeg directly without a 3-button landing page')
    assert.equal(calls.dsh, 0, 'the default mapped DSH surface stays owned by the shell openDshSurface entry')
    assert.equal(findElement(tree, 'webview').props.src, 'https://codeg.example.test/workspace?tether_home=1')
    assert.equal(findButton(tree, '打开 Codeg'), null, 'no intermediate 3-button landing page blocks Codeg')
    const guestKey = findElement(tree, 'webview').props.key
    await renderer.render({ ...props, isActive: false, devices: [...props.devices] })
    tree = await renderer.render(props)
    assert.equal(calls.open, 1, 're-entry keeps the retained guest without reopening Codeg')
    assert.equal(findElement(tree, 'webview').props.key, guestKey,
      'the opened guest instance survives leave-and-return unchanged')
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('native Codeg editor settings reuse the guest handshake and retain local editor preferences', async () => {
  const previousWindow = globalThis.window
  const storage = new Map()
  const changes = []
  globalThis.window = {
    innerHeight: 900,
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: (event) => changes.push(event.detail.editorPreferences),
  }
  try {
    const origin = 'https://codeg.example.test'
    const scripts = []
    const renderer = hookRenderer((script) => {
      scripts.push(script)
      return script.includes('tether:open-editor-settings')
    })
    const calls = { catalog: 0, open: 0, dsh: 0 }
    const props = pageProps(renderer.React, async () => ({
      targetId: 'target-a', serviceId: 'codeg', endpoint: origin, partition: 'persist:codeg'
    }), calls)
    const acknowledged = []
    const tree = await renderer.render({
      ...props,
      codegSettingsRequest: { targetId: 'target-a', id: 'fonts-1', kind: 'editor' },
      onCodegSettingsSettled: (id) => acknowledged.push(id)
    })
    const guest = findElement(tree, 'webview').props.key
    assert.deepEqual(acknowledged, ['fonts-1'])
    await renderer.render(props)

    const preference = { fontId: 'fira-code', customFont: '', fontSize: 18, ligatures: true, wordWrap: true }
    const notify = (from, editorPreference, binding = '', initial = true) => renderer.navigateWebview(
      guest, from + '/workspace#' + new URLSearchParams({
        tether_action: 'editor_preferences', binding, value: JSON.stringify(editorPreference), initial: initial ? '1' : '0'
      })
    )
    notify(origin, preference)
    assert.deepEqual(changes, [])
    renderer.navigateWebview(guest, origin + '/workspace#tether_action=settings_ready')
    assert.match(scripts.at(-1), /"editorBindingVersion":1/)
    assert.doesNotMatch(scripts.at(-1), /"editorBinding":|editorPreferences/)
    renderer.navigateWebview(guest, origin + '/workspace#tether_action=settings_ready&editor_binding=1')
    const binding = scripts.at(-1).match(/"editorBinding":"([a-f0-9]{32})"/)[1]
    notify('https://wrong.example.test', preference, binding)
    notify(origin, { ...preference, fontSize: 9 }, binding)
    assert.deepEqual(changes, [])
    notify(origin, preference, binding)
    notify(origin, { ...preference, fontSize: 13 }, binding)
    assert.deepEqual(changes, [preference])
    assert.deepEqual(readCodegEditorPreferences(), preference)
    renderer.navigateWebview(guest, origin + '/workspace#tether_action=settings_ready&editor_binding=1')
    assert.ok(scripts.at(-1).includes(JSON.stringify(preference)))
    notify(origin, { ...preference, fontSize: 20 }, binding, false)
    assert.deepEqual(readCodegEditorPreferences(), preference)
    assert.equal(calls.dsh, 0)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('target switch rejects late settings acknowledgements and seeds from retained Codeg guests', async () => {
  const previousWindow = globalThis.window
  const events = new EventTarget()
  const storage = new Map()
  globalThis.window = {
    innerHeight: 900,
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  }
  try {
    const a = 'https://agent-a.example.test'
    const b = 'https://agent-b.example.test'
    let resolveOld
    const scripts = []
    const renderer = hookRenderer((script) => {
      scripts.push(script)
      if (script.includes('"id":"old-request"')) return new Promise((resolve) => { resolveOld = resolve })
      return script.includes('"id":"new-request"')
    })
    const calls = { catalog: 0, open: 0, dsh: 0 }
    const props = pageProps(renderer.React, async (targetId) => ({
      targetId, serviceId: 'codeg', endpoint: targetId === 'target-a' ? a : b, partition: 'persist:codeg-' + targetId,
      bootstrapRevision: targetId === 'target-a' ? 4 : 7
    }), calls)
    props.devices.push({ device_id: 'target-b', online: true, name: 'Target B' })
    const ready = (key, origin) => {
      renderer.navigateWebview(key, origin + '/workspace#tether_action=settings_ready&editor_binding=1')
      return scripts.at(-1).match(/"editorBinding":"([a-f0-9]{32})"/)[1]
    }
    const preference = { fontId: 'fira-code', customFont: '', fontSize: 18, ligatures: true, wordWrap: true }
    const notify = (key, origin, token, fontSize, initial) => renderer.navigateWebview(key, origin + '/workspace#' + new URLSearchParams({
      tether_action: 'editor_preferences', binding: token, value: JSON.stringify({ ...preference, fontSize }), initial: initial ? '1' : '0'
    }))
    const aTree = await renderer.render(props)
    const aKey = findElement(aTree, 'webview').props.key
    const aBinding = ready(aKey, a)
    const settled = []
    const onCodegSettingsSettled = (id) => settled.push(id)
    await renderer.render({
      ...props, codegSettingsRequest: { targetId: 'target-a', id: 'old-request', kind: 'delegation' }, onCodegSettingsSettled
    })
    assert.equal(typeof resolveOld, 'function')

    const bProps = { ...props, activeDevice: 'target-b' }
    const bTree = await renderer.render({
      ...bProps, codegSettingsRequest: { targetId: 'target-b', id: 'new-request', kind: 'editor' }, onCodegSettingsSettled
    })
    const bKey = findElement(bTree.children.find((node) => node.props.key === 'target-b'), 'webview').props.key
    assert.equal(calls.open, 2)
    assert.deepEqual(settled, ['new-request'])
    const send = scripts.find((script) => script.includes('"id":"new-request"'))
    assert.ok(send.includes(b) && send.includes('"targetId":"target-b","bootstrapRevision":7,"openRevision":1'))
    resolveOld(true)
    await renderer.render(bProps)
    assert.deepEqual(settled, ['new-request'])

    notify(aKey, a, aBinding, 13, true)
    assert.equal(readCodegEditorPreferences(), null)
    const bBinding = ready(bKey, b)
    notify(bKey, b, aBinding, 13, true)
    assert.equal(readCodegEditorPreferences(), null)
    notify(bKey, b, bBinding, 18, true)
    assert.deepEqual(readCodegEditorPreferences(), preference)
    assert.ok(scripts.some((script) => script.includes(a) && script.includes(JSON.stringify(preference))))
    notify(aKey, a, aBinding, 20, false)
    assert.deepEqual(readCodegEditorPreferences(), preference)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('independent settings sends its frozen target and the main window rejects a stale target', () => {
  const source = fs.readFileSync(new URL('../packages/tether-ui/src/app.js', import.meta.url), 'utf8')
  const start = source.indexOf('      const openTargetCodegSettings =')
  const end = source.indexOf('      const settingsPanelProps =', start)
  const makeHandlers = new Function('scope', `
    const {deviceIdRef, setNotice, setCodegSettingsRequest, setView, setActivePanel, setSidebarCollapsed,
      setShowAppSettings, setSettingsCloseRequested, standaloneWindowKind, mainWindowTarget, standaloneDeviceId, syncChannelRef, closeSettingsPanel} = scope
    ${source.slice(start, end)}
    return {openTargetCodegSettings, openCodegSettings}
  `)
  const deviceIdRef = { current: 'target-b' }
  const notices = [], messages = [], requests = []
  const noop = () => {}
  const fixture = {
    deviceIdRef, setNotice: (message) => notices.push(message), setCodegSettingsRequest: (request) => requests.push(request),
    setView: noop, setActivePanel: noop, setSidebarCollapsed: noop, setShowAppSettings: noop, setSettingsCloseRequested: noop,
    standaloneWindowKind: 'settings', mainWindowTarget: 'target-a', standaloneDeviceId: 'target-a',
    syncChannelRef: { current: { postMessage: (message) => messages.push(message) } }, closeSettingsPanel: noop
  }
  makeHandlers(fixture).openCodegSettings('editor')
  assert.deepEqual(messages, [{ type: 'open-codeg-editor-settings', targetId: 'target-a' }])
  const main = makeHandlers({ ...fixture, standaloneWindowKind: '' })
  main.openTargetCodegSettings('editor', messages[0].targetId)
  assert.equal(requests.length, 0)
  assert.equal(notices.length, 1)
  main.openCodegSettings('delegation')
  assert.equal(requests[0].targetId, 'target-b')
  assert.equal(requests[0].kind, 'delegation')
})

test('native Agents retains an active host CLI terminal pane and returning to Codeg does not reopen it', async () => {
  const previousWindow = globalThis.window
  globalThis.window = { innerHeight: 900, addEventListener() {}, removeEventListener() {} }
  try {
    const success = { targetId: 'target-a', serviceId: 'codeg', endpoint: 'https://codeg.example.test', partition: 'persist:codeg', bootstrapRevision: 1 }
    const calls = { catalog: 0, open: 0, dsh: 0 }
    const renderer = hookRenderer()
    const props = pageProps(renderer.React, async () => success, calls)
    let tree = await renderer.render(props)
    assert.equal(calls.open, 1, 'Codeg opens directly once on first visible entry')
    const initialGuestKey = findElement(tree, 'webview').props.key
    renderer.navigateWebview(initialGuestKey,
      'https://codeg.example.test/workspace#tether_action=open_cli&request_id=12345678-1234-1234-1234-123456789abc&agent_type=codex&cwd=C%3A%5Cproject')
    tree = await renderer.render(props)
    assert.equal(calls.open, 1, 'opening a host CLI terminal does not reopen Codeg')
    assert.ok(findButton(tree, '返回 Codeg'), 'the host CLI terminal exposes the existing return-to-Codeg control')

    await renderer.render({ ...props, isActive: false, devices: [...props.devices] })
    tree = await renderer.render(props)
    assert.equal(calls.open, 1, 'returning to Agents while the host CLI terminal is active does not open or select Codeg')
    assert.ok(findButton(tree, '返回 Codeg'), 'the existing host CLI terminal pane remains active after returning to Agents')

    findButton(tree, '返回 Codeg').props.onClick()
    tree = await renderer.render(props)
    assert.equal(calls.open, 1, 'returning to the visible Codeg pane keeps the retained guest')
    assert.equal(findElement(tree, 'webview').props.key, initialGuestKey,
      'the retained guest is shown again without a remount')
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('native Agents auto-opens ready legacy Codeg after its runtime readiness guard and blocks mismatched legacy mode', async () => {
  const previousWindow = globalThis.window
  globalThis.window = { innerHeight: 900, addEventListener() {}, removeEventListener() {} }
  try {
    const sequence = []
    const calls = { catalog: 0, open: 0, dsh: 0, legacy: 0, runtime: 0 }
    const renderer = hookRenderer()
    const props = pageProps(renderer.React, async () => {
      calls.open += 1
      throw new Error('modern opener must not be used for legacy Codeg')
    }, calls, {
      catalog: { protocol: 1, legacy: true, services: [
        { id: 'codeg', state: 'ready', open_mode: 'legacy-codeg' }
      ] },
      post: async (url) => {
        if (url.endsWith('/agents_runtime_status')) {
          calls.runtime += 1
          sequence.push('runtime-ready')
          return { running: true, url: 'https://runtime.example.test' }
        }
        return url.endsWith('/terminal_shells') ? { shells: [] } : { harnesses: [] }
      },
      openLegacyCodeg: async (targetId) => {
        calls.legacy += 1
        sequence.push('legacy-open')
        return { targetId, serviceId: 'codeg', endpoint: 'https://codeg.example.test', partition: 'persist:codeg' }
      }
    })
    let tree = await renderer.render(props)
    assert.deepEqual(sequence, ['runtime-ready', 'legacy-open'], 'visible ready legacy Codeg follows the runtime readiness check and opens directly')
    assert.equal(calls.runtime, 1)
    assert.equal(calls.legacy, 1)
    assert.equal(calls.open, 0, 'legacy uses its dedicated existing opener')

    const blockedCalls = { catalog: 0, open: 0, dsh: 0, legacy: 0, runtime: 0 }
    const blockedRenderer = hookRenderer()
    const blockedProps = pageProps(blockedRenderer.React, async () => {
      blockedCalls.open += 1
      return { targetId: 'target-a', serviceId: 'codeg', endpoint: 'https://codeg.example.test', partition: 'persist:codeg' }
    }, blockedCalls, {
      catalog: { protocol: 1, legacy: true, services: [
        { id: 'codeg', state: 'ready', open_mode: 'native' }
      ] },
      post: async (url) => {
        if (url.endsWith('/agents_runtime_status')) blockedCalls.runtime += 1
        return url.endsWith('/terminal_shells') ? { shells: [] } : { harnesses: [] }
      },
      openLegacyCodeg: async () => { blockedCalls.legacy += 1 }
    })
    tree = await blockedRenderer.render(blockedProps)
    assert.equal(blockedCalls.legacy, 0, 'legacy mode mismatch stays blocked')
    assert.equal(blockedCalls.runtime, 0, 'blocked legacy Codeg does not start or probe runtime')
    assert.equal(blockedCalls.open, 0, 'blocked legacy Codeg never falls through to the modern opener')
    const blockedButton = findButton(tree, '重试')
    assert.ok(blockedButton && blockedButton.props.disabled === true, 'the blocked legacy retry button is disabled instead of opening')
    assert.ok(findButton(tree, 'Agent 主页'), 'Agent home fallback stays available when Codeg is blocked')
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
test('native Agents Agent home fallback starts Tether structured sessions when Codeg is missing', async () => {
  const previousWindow = globalThis.window
  globalThis.window = { innerHeight: 900, addEventListener() {}, removeEventListener() {} }
  try {
    const calls = { catalog: 0, open: 0, dsh: 0, acpStart: 0 }
    const renderer = hookRenderer()
    const props = pageProps(renderer.React, async () => {
      calls.open += 1
      return { targetId: 'target-a', serviceId: 'codeg', endpoint: 'https://codeg.example.test', partition: 'persist:codeg' }
    }, calls, {
      catalog: { protocol: 1, services: [{ id: 'codeg', state: 'missing' }] },
      post: async (url, body) => {
        if (url.endsWith('/agents_catalog')) { calls.catalog += 1; return { agents: [{ id: 'opencode', name: 'OpenCode', available: true, enabled: true, transports: ['terminal', 'acp'], command: 'D:\\Tether\\agents\\opencode.CMD', version: '1.18.21' }] } }
        if (url.endsWith('/acp_detect')) return { harnesses: [{ id: 'opencode', name: 'OpenCode', command: 'opencode' }] }
        if (url.endsWith('/terminal_shells')) return { shells: [{ id: 'herdr', available: true }] }
        if (url.endsWith('/acp_start')) { calls.acpStart += 1; return { session_id: 'session-1', harness: body.harness, cwd: 'D:/work' } }
        if (url.endsWith('/acp_poll')) return { next: 1, events: [{ type: 'ready', agent: { title: 'OpenCode' } }] }
        if (url.endsWith('/acp_stop')) return { ok: true }
        return {}
      }
    })
    let tree = await renderer.render(props)
    const home = findButton(tree, 'Agent 主页')
    assert.ok(home, 'when Codeg is missing, fallback offers Agent home')
    home.props.onClick()
    tree = await renderer.render(props)
    assert.ok(findButton(tree, 'OpenCode'), 'the Agent home lists the detected OpenCode agent')
    const structured = findButton(tree, '结构化')
    assert.ok(structured, 'OpenCode has a structured action in the Tether home')
    structured.props.onClick()
    tree = await renderer.render(props)
    assert.equal(calls.acpStart, 1, 'structured starts the Tether ACP session')
    const back = findButton(tree, '← 返回 Agent 主页')
    assert.ok(back, 'the structured session becomes the active draft')
    back.props.onClick()
    await renderer.render(props)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('native Agents Agent home fallback opens the agent CLI terminal with the device workspace', async () => {
  const previousWindow = globalThis.window
  globalThis.window = { innerHeight: 900, addEventListener() {}, removeEventListener() {} }
  try {
    const calls = { catalog: 0, open: 0, dsh: 0 }
    const renderer = hookRenderer()
    const base = pageProps(renderer.React, async () => ({ targetId: 'target-a', serviceId: 'codeg', endpoint: 'https://codeg.example.test', partition: 'persist:codeg' }), calls, {
      catalog: { protocol: 1, services: [{ id: 'codeg', state: 'missing' }] }
    })
    const props = { ...base, devices: [{ device_id: 'target-a', online: true, name: 'Target A', capabilities: { workspace: 'D:\\Tether\\work' } }] }
    props.post = async (url) => {
      if (url.endsWith('/agents_catalog')) return { agents: [{ id: 'opencode', name: 'OpenCode', available: true, enabled: true, transports: ['terminal', 'acp'], command: 'D:\\Tether\\agents\\opencode.CMD', version: '1.18.21' }] }
      if (url.endsWith('/acp_detect')) return { harnesses: [{ id: 'opencode', name: 'OpenCode', command: 'opencode' }] }
      if (url.endsWith('/terminal_shells')) return { shells: [{ id: 'herdr', available: true }] }
      if (url.endsWith('/terminal_start')) return { session_id: 'term-1' }
      if (url.endsWith('/terminal_output')) return { output: '', cursor: 0 }
      return {}
    }
    let tree = await renderer.render(props)
    findButton(tree, 'Agent 主页').props.onClick()
    tree = await renderer.render(props)
    const terminal = findButton(tree, '终端')
    assert.ok(terminal, 'the Agent home lists a terminal action')
    terminal.props.onClick()
    tree = await renderer.render(props)
    assert.ok(findButton(tree, 'open_code CLI') || findButton(tree, '← 返回 Agent 主页'), 'the Tether CLI terminal pane opens with the runtime agent type')
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
