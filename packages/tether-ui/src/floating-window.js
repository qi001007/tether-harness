// Non-blocking draggable & resizable floating window shell with standalone OS-window support.
let floatingWindowZSeed = 50
let floatingWindowOpenCount = 0

export function createFloatingWindow(React) {
  const h = React.createElement

  function windowControlIcon(kind) {
    return h('svg', {
      width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.2, strokeLinecap: 'round', 'aria-hidden': true
    },
      kind === 'minimize' ? h('path', { d: 'M3 8h10' }) : null,
      kind === 'maximize' ? h('rect', { x: 3, y: 3, width: 10, height: 10, rx: 0.5 }) : null,
      kind === 'restore' ? [h('rect', { key: 'a', x: 3, y: 5, width: 8, height: 8, rx: 0.5 }), h('path', { key: 'b', d: 'M5.5 5V3.5h8v8H12' })] : null,
      kind === 'close' ? [h('path', { key: 'a', d: 'M4 4l8 8' }), h('path', { key: 'b', d: 'M12 4l-8 8' })] : null)
  }

  function FloatingWindow({
    title,
    subtitle,
    onClose,
    width = 'min(760px, calc(100% - 32px))',
    height,
    maxHeight = 'min(600px, calc(100% - 32px))',
    minWidth = 360,
    minHeight = 260,
    topOffset = 40,
    disabledClose = false,
    standalone = false,
    windowControls = null,
    windowMaximized = false,
    resizable = true,
    ariaLabel,
    headerExtra,
    footer,
    bodyStyle = {},
    children
  }) {
    const [zIndex, setZIndex] = React.useState(() => {
      floatingWindowZSeed += 1
      return floatingWindowZSeed
    })
    const [offset, setOffset] = React.useState(() => {
      if (standalone) return { x: 0, y: 0 }
      const slot = floatingWindowOpenCount
      floatingWindowOpenCount += 1
      return { x: (slot % 5) * 28, y: (slot % 5) * 24 }
    })
    React.useEffect(() => {
      if (standalone) return undefined
      return () => {
        floatingWindowOpenCount = Math.max(0, floatingWindowOpenCount - 1)
      }
    }, [standalone])
    const [size, setSize] = React.useState(null)
    const [dragging, setDragging] = React.useState(false)
    const [resizing, setResizing] = React.useState(false)
    const dragRef = React.useRef(null)
    const resizeRef = React.useRef(null)
    const frameRef = React.useRef(null)
    const offsetRef = React.useRef(offset)
    offsetRef.current = offset

    const bringToFront = React.useCallback(() => {
      floatingWindowZSeed += 1
      setZIndex(floatingWindowZSeed)
    }, [])

    React.useEffect(() => {
      if (standalone) return undefined
      const onKeyDown = (event) => {
        if (event.key !== 'Escape' || disabledClose) return
        if (floatingWindowZSeed === zIndex && onClose) {
          event.stopPropagation()
          onClose()
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [standalone, zIndex, disabledClose, onClose])

    const startDrag = (event) => {
      if (standalone || event.button !== 0) return
      if (event.target && typeof event.target.closest === 'function' && event.target.closest('button, input, a, [role="button"], [role="combobox"]')) return
      event.preventDefault()
      bringToFront()
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_) { /* ignore */ }
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: offsetRef.current.x,
        originY: offsetRef.current.y
      }
      setDragging(true)
    }

    const moveDrag = (event) => {
      const d = dragRef.current
      if (!d || d.pointerId !== event.pointerId) return
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800
      const box = frameRef.current && frameRef.current.getBoundingClientRect()
      const maxX = box ? Math.max(40, (vw - box.width) / 2 + box.width * 0.45) : 360
      const maxY = box ? Math.max(40, (vh - topOffset - box.height) / 2 + box.height * 0.4) : 260
      const nx = Math.max(-maxX, Math.min(maxX, d.originX + (event.clientX - d.startX)))
      const ny = Math.max(-maxY, Math.min(maxY, d.originY + (event.clientY - d.startY)))
      setOffset({ x: nx, y: ny })
    }

    const endDrag = (event) => {
      if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) return
      dragRef.current = null
      setDragging(false)
      try { event.currentTarget.releasePointerCapture(event.pointerId) } catch (_) { /* ignore */ }
    }

    const startResize = (dir) => (event) => {
      if (standalone || !resizable || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      bringToFront()
      const box = frameRef.current && frameRef.current.getBoundingClientRect()
      if (!box) return
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_) { /* ignore */ }
      resizeRef.current = {
        dir,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWidth: box.width,
        startHeight: box.height,
        originX: offsetRef.current.x,
        originY: offsetRef.current.y
      }
      setResizing(true)
    }

    const moveResize = (event) => {
      const r = resizeRef.current
      if (!r || r.pointerId !== event.pointerId) return
      const vw = typeof window !== 'undefined' ? window.innerWidth - 24 : 1160
      const vh = typeof window !== 'undefined' ? window.innerHeight - topOffset - 24 : 740
      const dx = event.clientX - r.startX
      const dy = event.clientY - r.startY
      let nextW = r.startWidth
      let nextH = r.startHeight
      let nextX = r.originX
      let nextY = r.originY
      if (r.dir.includes('e')) {
        nextW = Math.max(minWidth, Math.min(vw, r.startWidth + dx))
        nextX = r.originX + (nextW - r.startWidth) / 2
      } else if (r.dir.includes('w')) {
        nextW = Math.max(minWidth, Math.min(vw, r.startWidth - dx))
        nextX = r.originX - (nextW - r.startWidth) / 2
      }
      if (r.dir.includes('s')) {
        nextH = Math.max(minHeight, Math.min(vh, r.startHeight + dy))
        nextY = r.originY + (nextH - r.startHeight) / 2
      } else if (r.dir.includes('n')) {
        nextH = Math.max(minHeight, Math.min(vh, r.startHeight - dy))
        nextY = r.originY - (nextH - r.startHeight) / 2
      }
      setSize({ width: Math.round(nextW), height: Math.round(nextH) })
      setOffset({ x: Math.round(nextX), y: Math.round(nextY) })
    }

    const endResize = (event) => {
      if (!resizeRef.current || resizeRef.current.pointerId !== event.pointerId) return
      resizeRef.current = null
      setResizing(false)
      try { event.currentTarget.releasePointerCapture(event.pointerId) } catch (_) { /* ignore */ }
    }

    const bg = 'var(--dsw-alias-bg-base, #ffffff)'
    const panel = 'var(--dsw-specific-sidebar-fill, #f9fafb)'
    const line = 'var(--dsw-alias-border-l1, rgba(9, 30, 66, 0.10))'
    const ink = 'var(--dsw-alias-label-primary, #101828)'
    const mute = 'var(--dsw-alias-label-tertiary, #667085)'

    const captionButton = (action, label, kind) => h('button', {
      type: 'button',
      title: label,
      'aria-label': label,
      className: 'tether-window-control' + (action === 'close' ? ' tether-window-close' : ''),
      onClick: () => {
        if (action === 'close' && onClose) { onClose(); return }
        if (windowControls && typeof windowControls.action === 'function') {
          windowControls.action(action).catch(() => {})
        }
      },
      style: {
        width: 42,
        height: '100%',
        border: 0,
        background: 'transparent',
        color: mute,
        display: 'grid',
        placeItems: 'center',
        cursor: 'default',
        padding: 0,
        WebkitAppRegion: 'no-drag'
      }
    }, windowControlIcon(kind))

    const headerEl = h('header', {
      onPointerDown: startDrag,
      onPointerMove: moveDrag,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      style: {
        height: standalone ? 40 : 44,
        padding: standalone && windowControls ? '0 0 0 14px' : '0 14px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        background: panel,
        flex: '0 0 auto',
        cursor: standalone ? 'default' : (dragging ? 'grabbing' : 'grab'),
        userSelect: 'none',
        ...(standalone ? { WebkitAppRegion: 'drag' } : {})
      }
    },
      h('strong', { style: { fontSize: 13.5, fontWeight: 'var(--tether-strong, 600)', color: ink } }, title),
      subtitle ? h('span', { className: 'tether-num', style: { fontSize: 11.5, color: mute } }, subtitle) : null,
      headerExtra ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, ...(standalone ? { WebkitAppRegion: 'no-drag' } : {}) } }, headerExtra) : null,
      standalone && windowControls ? h('div', {
        style: { marginLeft: 'auto', display: 'flex', alignSelf: 'stretch', WebkitAppRegion: 'no-drag' }
      },
        captionButton('minimize', '最小化', 'minimize'),
        captionButton('toggle-maximize', windowMaximized ? '还原' : '最大化', windowMaximized ? 'restore' : 'maximize'),
        captionButton('close', '关闭', 'close')
      ) : (onClose ? h('button', {
        type: 'button',
        disabled: disabledClose,
        onClick: onClose,
        title: '关闭',
        'aria-label': '关闭',
        className: 'tether-hover',
        style: {
          marginLeft: headerExtra ? 4 : 'auto',
          width: 28,
          height: 28,
          border: 0,
          borderRadius: 'var(--tether-radius-sm, 6px)',
          background: 'transparent',
          fontSize: 18,
          lineHeight: '28px',
          display: 'grid',
          placeItems: 'center',
          cursor: disabledClose ? 'default' : 'pointer',
          color: mute,
          opacity: disabledClose ? 0.4 : 1,
          ...(standalone ? { WebkitAppRegion: 'no-drag' } : {})
        }
      }, '×') : null)
    )

    const bodyEl = h('div', {
      style: {
        flex: '1 1 auto',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        ...bodyStyle
      }
    }, children)

    if (standalone) {
      return h('section', {
        ref: frameRef,
        role: 'dialog',
        'aria-label': ariaLabel || title || '窗口',
        style: {
          position: 'fixed',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: bg,
          color: ink
        }
      }, headerEl, bodyEl, footer || null)
    }

    const resizeHandles = resizable ? [
      { dir: 'e', cursor: 'ew-resize', style: { top: 8, right: -3, bottom: 8, width: 6 } },
      { dir: 'w', cursor: 'ew-resize', style: { top: 8, left: -3, bottom: 8, width: 6 } },
      { dir: 's', cursor: 'ns-resize', style: { left: 8, right: 8, bottom: -3, height: 6 } },
      { dir: 'n', cursor: 'ns-resize', style: { left: 8, right: 8, top: -3, height: 6 } },
      { dir: 'se', cursor: 'nwse-resize', style: { right: -3, bottom: -3, width: 12, height: 12 } },
      { dir: 'sw', cursor: 'nesw-resize', style: { left: -3, bottom: -3, width: 12, height: 12 } },
      { dir: 'ne', cursor: 'nesw-resize', style: { right: -3, top: -3, width: 12, height: 12 } },
      { dir: 'nw', cursor: 'nwse-resize', style: { left: -3, top: -3, width: 12, height: 12 } }
    ] : []

    return h('div', {
      style: {
        position: 'absolute',
        inset: topOffset + 'px 0 0 0',
        zIndex,
        pointerEvents: 'none',
        display: 'grid',
        placeItems: 'center',
        padding: 16,
        boxSizing: 'border-box'
      }
    },
      h('section', {
        ref: frameRef,
        role: 'dialog',
        'aria-label': ariaLabel || title || '浮窗',
        onPointerDown: bringToFront,
        style: {
          position: 'relative',
          pointerEvents: 'auto',
          width: size ? size.width : width,
          ...(size ? { height: size.height } : (height ? { height } : {})),
          maxWidth: 'calc(100% - 16px)',
          maxHeight: size ? 'calc(100% - 16px)' : maxHeight,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: 'var(--tether-radius-lg, 16px)',
          background: bg,
          color: ink,
          border: '1px solid var(--tether-glass-border, ' + line + ')',
          boxShadow: 'var(--tether-glass-shadow, 0 20px 56px rgba(16, 24, 40, 0.22), 0 4px 12px rgba(16, 24, 40, 0.10))',
          ...(offset.x !== 0 || offset.y !== 0 ? { transform: 'translate3d(' + Math.round(offset.x) + 'px, ' + Math.round(offset.y) + 'px, 0)' } : {}),
          transition: dragging || resizing ? 'none' : 'box-shadow 150ms var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1))'
        }
      },
        headerEl,
        bodyEl,
        footer || null,
        resizeHandles.map((item) => h('div', {
          key: item.dir,
          'aria-hidden': true,
          onPointerDown: startResize(item.dir),
          onPointerMove: moveResize,
          onPointerUp: endResize,
          onPointerCancel: endResize,
          style: {
            position: 'absolute',
            zIndex: 6,
            cursor: item.cursor,
            touchAction: 'none',
            ...item.style
          }
        }))
      )
    )
  }

  return { FloatingWindow }
}
