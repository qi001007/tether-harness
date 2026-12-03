import { DIALOG_TOKENS, MOTION_TOKENS } from './design-tokens.js'
import { overlayMotionDuration, UI_OVERLAY_MOTION_CSS } from './ui-overlays.js'

// Non-blocking draggable & resizable floating window shell with standalone OS-window support.
let floatingWindowZSeed = 50
let floatingWindowOpenCount = 0

export function createFloatingWindow(React) {
  const h = React.createElement

  function MotionDialog({ children, onExited }) {
    const open = !!children
    const [retained, setRetained] = React.useState(null)
    const mounted = !!retained
    const [shown, setShown] = React.useState(false)
    React.useLayoutEffect(() => {
      if (children) setRetained(children)
    }, [children])
    React.useEffect(() => {
      if (open) {
        if (shown) return undefined
        let frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => setShown(true))
        })
        return () => cancelAnimationFrame(frame)
      }
      if (!mounted) return undefined
      const timer = setTimeout(() => {
        setRetained(null)
        setShown(false)
        onExited?.()
      }, overlayMotionDuration(DIALOG_TOKENS.exit))
      return () => clearTimeout(timer)
    }, [open, shown, mounted, onExited])
    const content = children || retained
    if (!content) return null
    const visible = open && shown
    const duration = (open ? DIALOG_TOKENS.enter : DIALOG_TOKENS.exit) + ' var(--tether-ease, ' + DIALOG_TOKENS.ease + ')'
    const transform = visible || !overlayMotionDuration(DIALOG_TOKENS.exit) ? 'none' : 'translate3d(0, 6px, 0) scale(0.98)'
    const panel = content.props.children
    const backdropClass = ['tether-ui-dialog-backdrop', 'tether-dialog-backdrop', content.props.className].filter(Boolean).join(' ')
    const panelClass = ['tether-ui-dialog-panel', 'tether-dialog-surface', panel && panel.props && panel.props.className].filter(Boolean).join(' ')
    return h(React.Fragment, null,
      h('style', null, UI_OVERLAY_MOTION_CSS),
      React.cloneElement(content, {
        className: backdropClass,
        inert: open ? undefined : '',
        style: { ...content.props.style, opacity: visible ? 1 : 0, transition: 'opacity ' + duration }
      }, React.cloneElement(panel, {
        className: panelClass,
        style: { ...panel.props.style, transform, transition: 'opacity ' + duration + ', transform ' + duration }
      })))
  }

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
    animated = true,
    closeRequested = false,
    closeResetKey,
    windowControls = null,
    windowMaximized = false,
    maximizable = true,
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
    const [visible, setVisible] = React.useState(false)
    const [closing, setClosing] = React.useState(false)
    const closeTimerRef = React.useRef(null)
    const closeRequestedRef = React.useRef(false)
    const closeControlRef = React.useRef({ onClose, disabledClose })
    closeControlRef.current = { onClose, disabledClose }
    React.useLayoutEffect(() => {
      if (!closeRequestedRef.current) return
      clearTimeout(closeTimerRef.current)
      closeRequestedRef.current = false
      setClosing(false)
    }, [closeResetKey])
    React.useEffect(() => {
      if (!animated) return undefined
      const timer = standalone ? null : setTimeout(() => setVisible(true), 0)
      return () => {
        clearTimeout(timer)
        if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current)
      }
    }, [animated, standalone])
    const requestClose = React.useCallback(() => {
      const control = closeControlRef.current
      if (control.disabledClose || !control.onClose || closeRequestedRef.current) return
      closeRequestedRef.current = true
      if (!animated) { control.onClose(); return }
      setClosing(true)
      closeTimerRef.current = setTimeout(
        () => control.onClose(),
        overlayMotionDuration(MOTION_TOKENS.fast)
      )
    }, [animated])
    React.useEffect(() => {
      if (closeRequested) requestClose()
    }, [closeRequested, requestClose])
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
          requestClose()
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [standalone, zIndex, disabledClose, onClose, requestClose])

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
    const shown = (standalone || visible) && !closing
    const motionDuration = closing ? MOTION_TOKENS.fast : MOTION_TOKENS.normal
    const offsetTransform = 'translate3d(' + Math.round(offset.x) + 'px, ' + Math.round(offset.y) + 'px, 0)'
    const frameTransform = offsetTransform + (shown
      ? ' translate3d(0, 0, 0) scale(1)'
      : ' translate3d(0, 8px, 0) scale(0.99)')

    const captionButton = (action, label, kind) => h('button', {
      type: 'button',
      title: label,
      'aria-label': label,
      className: 'tether-window-control' + (action === 'close' ? ' tether-window-close' : ''),
      onClick: () => {
        if (action === 'close' && onClose) { requestClose(); return }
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
        maximizable && captionButton('toggle-maximize', windowMaximized ? '还原' : '最大化', windowMaximized ? 'restore' : 'maximize'),
        captionButton('close', '关闭', 'close')
      ) : (onClose ? h('button', {
        type: 'button',
        disabled: disabledClose,
        onClick: requestClose,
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
        className: 'tether-floating-window',
        inert: closing ? '' : undefined,
        style: {
          position: 'fixed',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: bg,
          color: ink,
          ...(animated ? {
            opacity: shown ? 1 : 0,
            transform: overlayMotionDuration(motionDuration) ? frameTransform : undefined,
            pointerEvents: closing ? 'none' : 'auto',
            transition: 'opacity ' + motionDuration + ' var(--tether-ease, ' + MOTION_TOKENS.ease + '), transform ' + motionDuration + ' var(--tether-ease, ' + MOTION_TOKENS.ease + ')'
          } : {})
        }
      }, h('style', null, UI_OVERLAY_MOTION_CSS), headerEl, bodyEl, footer || null)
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
      h('style', null, UI_OVERLAY_MOTION_CSS),
      h('section', {
        ref: frameRef,
        role: 'dialog',
        'aria-label': ariaLabel || title || '浮窗',
        className: 'tether-floating-window',
        onPointerDown: bringToFront,
        style: {
          position: 'relative',
          pointerEvents: closing ? 'none' : 'auto',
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
          opacity: shown ? 1 : 0,
          transform: frameTransform,
          transition: dragging || resizing ? 'none' : 'opacity ' + motionDuration + ' var(--tether-ease, ' + MOTION_TOKENS.ease + '), transform ' + motionDuration + ' var(--tether-ease, ' + MOTION_TOKENS.ease + '), box-shadow ' + MOTION_TOKENS.fast + ' var(--tether-ease, ' + MOTION_TOKENS.ease + ')'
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

  return { FloatingWindow, MotionDialog }
}
