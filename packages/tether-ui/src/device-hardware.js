export function hasInventoryReader(device) {
  return device?.capabilities?.hardware_info_protocol === 1
}

function cachedHardwareKey(hub, owner, device) {
  return 'tether.hardware.v1:' + JSON.stringify([hub, owner, device.device_id, device.capabilities?.os])
}

export function useDeviceHardware(React, { devices, owner, hub, generation, refresh, post, desktop }) {
  const scope = JSON.stringify([hub, owner, generation])
  const targets = new Map()
  for (const device of devices) {
    if (owner && device.owner_id === owner) targets.set(device.device_id, device)
  }
  const key = JSON.stringify([...targets].map(([id, device]) => [
    id, device.online, device.capabilities?.os, device.capabilities?.node_version,
    device.capabilities?.hardware_info_protocol, device.capabilities?.hardware_refresh
  ]).sort())
  const [state, setState] = React.useState(null)
  const previousRefresh = React.useRef(refresh)
  React.useEffect(() => {
    const manual = previousRefresh.current !== refresh
    previousRefresh.current = refresh
    let active = true
    const items = new Map()
    const busy = new Set()
    const publish = () => setState({ scope, items: new Map(items), busy: busy.size > 0 })
    for (const [id, device] of targets) {
      const current = state?.scope === scope && state.items.get(id)
      if (current?.data) {
        items.set(id, current)
        continue
      }
      if (desktop) {
        if (device.hardware_snapshot?.data) items.set(id, device.hardware_snapshot)
        continue
      }
      try {
        const saved = JSON.parse(localStorage.getItem(cachedHardwareKey(hub, owner, device)))
        if (saved?.data) items.set(id, saved)
      } catch (_) { /* Storage may be disabled. */ }
    }
    const sample = async (id, device, force) => {
      if (!device.online || !hasInventoryReader(device) || busy.has(id)) return
      const previous = items.get(id)
      busy.add(id)
      try {
        const body = force && device.capabilities.hardware_refresh ? { refresh: true } : {}
        const path = '/api/devices/' + encodeURIComponent(id) + '/fs/hardware_info'
        let result
        try {
          result = await post(path, body)
        } catch (error) {
          if (previous?.data || !['device_offline', 'node_timeout'].includes(error.code)) throw error
          await new Promise(resolve => setTimeout(resolve, 1500))
          if (!active || (document.hidden && !force)) return
          result = await post(path, body)
        }
        if (!active) return
        if (result?.device_id !== id || result.hardware_info_protocol !== 1 || !result.hardware) {
          throw new Error('设备信息不匹配')
        }
        const data = result.hardware
        const time = Date.now()
        items.set(id, { data, time, sampled: true })
        if (!desktop && (force || !previous?.data || JSON.stringify(hardwareSnapshot(previous.data)) !== JSON.stringify(hardwareSnapshot(data)))) {
          const snapshot = { data: hardwareSnapshot(data), time }
          try { localStorage.setItem(cachedHardwareKey(hub, owner, device), JSON.stringify(snapshot)) } catch (_) {}
        }
      } catch (error) {
        const denied = [401, 403].includes(error.status) || error.code === 'policy_locked'
        items.set(id, { ...previous, failed: true, denied })
      } finally {
        busy.delete(id)
        if (active) publish()
      }
    }
    const update = (force = false) => {
      if (document.hidden && !force) return publish()
      for (const [id, device] of targets) {
        const entry = items.get(id)
        if (!force && (entry?.denied || (entry?.sampled && Date.now() - entry.time < 15000))) continue
        void sample(id, device, force)
      }
      publish()
    }
    if (!targets.size) return
    if (![...targets.values()].some(device => device.online && hasInventoryReader(device))) return publish()
    update(manual)
    const onVisible = () => update()
    const timer = setInterval(onVisible, 30000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [scope, key, refresh, desktop])
  const active = state?.scope === scope && targets.size > 0
  return {
    busy: !!(active && state.busy),
    get(device) {
      const target = active && device && targets.get(device.device_id)
      if (!target) return null
      const entry = state.items.get(target.device_id)
      const cached = desktop && target.hardware_snapshot
      return !entry?.data && cached?.data ? { ...cached, ...entry } : entry
    }
  }
}

export function hardwareSnapshot(data) {
  const fields = ['os', 'cpu', 'cpu_cores', 'cpu_threads', 'gpu', 'gpu_vram', 'memory_bytes', 'storage_scope', 'storage_bytes']
  return Object.fromEntries(fields.filter(key => data[key] != null).map(key => [key, data[key]]))
}
