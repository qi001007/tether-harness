import assert from 'node:assert/strict'
import test from 'node:test'
import { useDeviceHardware } from '../packages/tether-ui/src/device-hardware.js'

const device = {
  device_id: 'LAPTOP-01', owner_id: 'owner', online: true,
  capabilities: { hardware_info_protocol: 1, hardware_refresh: true }
}
const hardware = { cpu: ['Intel Core i7-1360P'], gpu: ['Intel Iris Xe Graphics'] }
const reading = { device_id: device.device_id, hardware_info_protocol: 1, hardware }

function mountHardware(t, post) {
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} }
  let state
  let dependencies
  let cleanup
  let nextEffect
  const ref = { current: 0 }
  const React = {
    useState: initial => [state ?? initial, value => { state = value }],
    useRef: () => ref,
    useEffect(effect, next) {
      if (!dependencies || dependencies.some((value, i) => value !== next[i])) {
        nextEffect = effect
        dependencies = next
      }
    }
  }
  t.after(() => { cleanup?.(); delete globalThis.document })
  return (target = device) => {
    const result = useDeviceHardware(React, {
      devices: [target], owner: 'owner', hub: 'https://hub.example', generation: 1,
      refresh: 0, desktop: true, post
    })
    if (nextEffect) {
      cleanup?.()
      cleanup = nextEffect()
      nextEffect = null
    }
    return result.get(target)
  }
}

test('uncached device retries a temporary offline response before the next polling cycle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const render = mountHardware(t, async (path, body) => {
    calls.push({ path, body })
    if (calls.length === 1) throw Object.assign(new Error('device offline'), { status: 409, code: 'device_offline' })
    return reading
  })

  render({ ...device, online: false })
  assert.equal(calls.length, 0)
  render()
  await Promise.resolve()
  assert.equal(calls.length, 1)
  t.mock.timers.tick(1500)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, Array.from({ length: 2 }, () => ({ path: '/api/devices/LAPTOP-01/fs/hardware_info', body: {} })))
  assert.deepEqual(render()?.data, hardware)
})

test('a snapshot attached to a later roster appears even after the live request failed', async t => {
  let calls = 0
  const render = mountHardware(t, async () => {
    calls += 1
    throw Object.assign(new Error('device permission denied'), { status: 403 })
  })

  render()
  await Promise.resolve()
  assert.equal(render()?.failed, true)
  assert.equal(render()?.data, undefined)
  const entry = render({ ...device, hardware_snapshot: { data: hardware, time: 123 } })
  assert.deepEqual(entry?.data, hardware)
  assert.equal(entry?.time, 123)
  assert.equal(entry?.failed, true)
  assert.equal(calls, 1)
})
