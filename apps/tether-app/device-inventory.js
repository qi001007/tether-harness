const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

// Store only specifications. Free space and available memory are live samples.
function createDeviceInventory(dataDir) {
  let current
  return (origin, owner) => {
    const scope = createHash('sha256').update(JSON.stringify([origin, owner])).digest('hex')
    if (current?.scope === scope) return current
    const file = path.join(dataDir, 'hardware-' + scope + '.json')
    let snapshots
    try { snapshots = new Map(JSON.parse(fs.readFileSync(file, 'utf8'))) }
    catch { snapshots = new Map() }
    current = {
      scope,
      attach(devices) {
        for (const device of devices) {
          if (device.owner_id !== owner) continue
          const snapshot = snapshots.get(device.device_id)
          if (snapshot) device.hardware_snapshot = snapshot
        }
      },
      save(id, result, force = false) {
        if (!owner || !id || result?.device_id !== id || result.hardware_info_protocol !== 1 || !result.hardware) return
        const hardware = result.hardware
        const fields = ['os', 'cpu', 'cpu_cores', 'cpu_threads', 'gpu', 'gpu_vram', 'memory_bytes', 'storage_scope', 'storage_bytes']
        const data = Object.fromEntries(fields.filter(k => hardware[k] != null).map(k => [k, hardware[k]]))
        if (!Object.keys(data).length) return
        const previous = snapshots.get(id)
        if (!force && previous && JSON.stringify(previous.data) === JSON.stringify(data)) return
        snapshots.set(id, { data, time: Date.now() })
        try {
          fs.writeFileSync(file + '.tmp', JSON.stringify([...snapshots]), { mode: 0o600 })
          fs.renameSync(file + '.tmp', file)
        } catch { /* The current reading is still available in memory. */ }
      }
    }
    return current
  }
}

module.exports = { createDeviceInventory }
