import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgentsPage } from '../packages/tether-ui/src/agents-page.js'

const endpoint = 'https://target-a.example.test/'
const authority = 'https://controller.example.test'
const flush = () => new Promise((resolve) => setImmediate(resolve))

async function mountCodeg(t, nativeAgentStart, workModeAgents) {
  const requests = []
  const replies = []
  const guest = new EventTarget()
  guest.getURL = () => endpoint
  guest.isLoadingMainFrame = () => false
  guest.send = async (...args) => { replies.push(args) }

  const previousWindow = globalThis.window
  globalThis.window = Object.assign(new EventTarget(), { innerHeight: 900 })
  const workbenchPage = []
  const targetPage = []
  let hooks
  let cursor
  const effects = []
  const React = {
    createElement(type, props, ...children) {
      if (type === 'webview' && props.ref) props.ref.current = guest
      return { type, props, children }
    },
    useState(initial) {
      const slots = hooks
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
    },
    useRef(initial) {
      const index = cursor++
      return (hooks[index] ??= { current: initial })
    },
    useEffect(effect, deps) {
      const slots = hooks
      const index = cursor++
      const previous = slots[index]
      if (previous && deps.length === previous.deps.length
          && deps.every((value, i) => Object.is(value, previous.deps[i]))) return
      effects.push(() => {
        previous?.cleanup?.()
        slots[index] = { deps, cleanup: effect() }
      })
    }
  }
  t.after(() => {
    for (const slots of [workbenchPage, targetPage]) {
      for (const hook of slots) hook?.cleanup?.()
    }
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  })

  const props = {
    React,
    Glyph: () => null,
    C: new Proxy({}, { get: () => '#777' }),
    devices: [{ device_id: 'target-a', online: true }],
    localDevice: 'target-a',
    activeDevice: 'target-a',
    host: {
      kind: 'app',
      activeApiBase: () => authority,
      workbench: {
        catalog: async () => ({ protocol: 1, services: [{ id: 'codeg', state: 'ready' }] }),
        open: async (targetId, serviceId) => ({
          targetId, serviceId, endpoint, partition: 'persist:codeg-target-a', managedBootstrap: true
        }),
        view: async () => ({ ok: true })
      }
    },
    post: async (path, body, pinnedBase) => {
      if (pinnedBase === undefined) return { harnesses: [], shells: [] }
      requests.push({ path, body, pinnedBase })
      if (path.endsWith('/terminal_shells')) {
        return { herdr_native_agent_start: nativeAgentStart, herdr_work_mode_agents: workModeAgents }
      }
      return { session_id: body.herdr_agent_type + '-session' }
    }
  }

  for (let round = 0; round < 4; round += 1) {
    hooks = workbenchPage
    cursor = 0
    const target = createAgentsPage(props).children[0].children[0]
    hooks = targetPage
    cursor = 0
    target.type(target.props)
    for (const effect of effects.splice(0)) effect()
    await flush()
  }

  return {
    requests,
    replies,
    async start(id, args) {
      guest.dispatchEvent(Object.assign(new Event('ipc-message'), {
        channel: 'tether:herdr-terminal', args: [{ id, action: 'start', args }]
      }))
      await flush()
    }
  }
}

test('the Codeg Herdr bridge preserves the project and Agent on the selected Node', async (t) => {
  const { requests, replies, start } = await mountCodeg(t, 1)
  const cwd = 'D:\\work\\project\\'
  await start('codex-tab', { cwd, herdr_agent_type: 'codex', command: ['ignored'], herdr_codeg: 0 })
  await start('claude-tab', { cwd, herdr_agent_type: 'claude_code' })

  assert.deepEqual(requests, [
    { path: '/api/devices/target-a/fs/terminal_shells', body: {}, pinnedBase: authority },
    ...['codex', 'claude_code'].map((type) => ({
      path: '/api/devices/target-a/fs/terminal_start',
      body: { herdr_codeg: 1, cwd, herdr_agent_type: type },
      pinnedBase: authority
    }))
  ])
  assert.deepEqual(replies, [
    ['tether:herdr-terminal-reply', { id: 'codex-tab', ok: true, data: { session_id: 'codex-session' } }],
    ['tether:herdr-terminal-reply', { id: 'claude-tab', ok: true, data: { session_id: 'claude_code-session' } }]
  ])
})

test('the Codeg Herdr bridge rejects Agent starts on a Node without native Agent support', async (t) => {
  const { requests, replies, start } = await mountCodeg(t, 0)
  await start('legacy-node', { cwd: 'D:/work/project', herdr_agent_type: 'codex' })

  assert.deepEqual(requests, [
    { path: '/api/devices/target-a/fs/terminal_shells', body: {}, pinnedBase: authority }
  ])
  assert.deepEqual(replies, [
    ['tether:herdr-terminal-reply', { id: 'legacy-node', ok: false, error: {
      code: 'upgrade_required', message: 'Update the target Node to use Herdr.', status: 0
    } }]
  ])
})

test('the bridge forwards work-mode rules only when the target advertises work-mode support', async (t) => {
  const args = { cwd: 'D:/project', herdr_agent_type: 'codex', herdr_work_mode: 'Project workers: qoder' }
  await t.test('upgraded target', async (subtest) => {
    const { requests, start } = await mountCodeg(subtest, 1, ['codex', 'qoder'])
    await start('work-mode', args)
    assert.deepEqual(requests[1].body, { herdr_codeg: 1, ...args })
  })
  await t.test('legacy target', async (subtest) => {
    const { requests, replies, start } = await mountCodeg(subtest, 1)
    await start('work-mode', args)
    assert.equal(requests.length, 1)
    assert.equal(replies[0][1].error.code, 'upgrade_required')
  })
})
