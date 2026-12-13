// Shared with the Hub device map. The APP uses stage percentages, the Hub a free world.
export function networkNodeMode(zoom, count) {
  if (zoom < (count > 12 ? 0.95 : 0.75)) return 'dot'
  return zoom >= 1.12 ? 'glass' : 'pill'
}

export function stepNetworkSprings(list, center, held, world = null) {
  const unit = world?.unit ?? 1
  for (const node of list) {
    node.fx = 0
    node.fy = 0
  }
  for (const node of list) {
    // The pointer fixes the held node, but its spring still pulls on the core.
    if (!center || node === center) {
      node.fx += ((world?.x ?? 50) - node.x) * 0.0006
      node.fy += ((world?.y ?? 50) - node.y) * 0.0006
      continue
    }
    const dx = center.x - node.x, dy = center.y - node.y
    const distance = Math.max(0.001, Math.hypot(dx, dy))
    const rest = node.orbit ?? 40
    const pull = (distance - rest) * 0.0035 + Math.max(0, distance - rest - 15 * unit) * 0.01
    node.fx += dx / distance * pull
    node.fy += dy / distance * pull
    center.fx -= dx / distance * pull * 0.22
    center.fy -= dy / distance * pull * 0.22
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j]
      const dx = b.x - a.x, dy = b.y - a.y
      const distance = Math.max(0.001, Math.hypot(dx, dy))
      if (distance >= 15 * unit) continue
      const push = (15 * unit - distance) * 0.004
      a.fx -= dx / distance * push
      a.fy -= dy / distance * push
      b.fx += dx / distance * push
      b.fy += dy / distance * push
    }
  }
  let moving = false
  for (const node of list) {
    if (node === held) { moving = true; continue }
    node.vx = (node.vx + node.fx) * 0.95
    node.vy = (node.vy + node.fy) * 0.95
    node.x += node.vx
    node.y += node.vy
    if (!world) {
      node.x = Math.min(96, Math.max(4, node.x))
      node.y = Math.min(93, Math.max(7, node.y))
      if (node.x <= 4 || node.x >= 96) node.vx *= -0.35
      if (node.y <= 7 || node.y >= 93) node.vy *= -0.35
    }
    if (Math.abs(node.vx) + Math.abs(node.vy) > 0.002 * unit) moving = true
  }
  return moving
}
