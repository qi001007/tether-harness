import { DIALOG_TOKENS, LIQUID_GLASS_STYLE, MOTION_TOKENS } from './design-tokens.js'
import { MENU_SURFACE_CSS } from '../../../third_party/codeg/src/lib/tether-menu-surface.mjs'

export const TETHER_MENU_Z_INDEX = 2147483000
export const TETHER_DIALOG_Z_INDEX = 2147483100

let dialogIdSeed = 0

export const UI_OVERLAY_MOTION_CSS = `
  :root {
    --tether-dialog-backdrop: ${DIALOG_TOKENS.backdropLight};
    --tether-dialog-bg: ${DIALOG_TOKENS.lightSurface};
    --tether-dialog-border: ${DIALOG_TOKENS.lightBorder};
    --tether-dialog-highlight: ${DIALOG_TOKENS.lightHighlight};
    --tether-dialog-shadow: ${DIALOG_TOKENS.lightShadow};
    --tether-dialog-ink: #101828;
    --tether-dialog-sub: #475467;
    --tether-dialog-mute: #667085;
    --tether-dialog-soft: rgba(16, 24, 40, 0.06);
    --tether-dialog-hover: rgba(16, 24, 40, 0.10);
    --tether-dialog-primary-fallback: #101828;
    --tether-dialog-primary-ink-fallback: #ffffff;
    --tether-dialog-danger-bg: ${DIALOG_TOKENS.dangerFill};
    --tether-dialog-danger-hover: ${DIALOG_TOKENS.dangerHover};
    --tether-dialog-danger-ink: #ffffff;
  }
  :is(.dark, [data-ds-dark-theme], [data-theme="dark"]) {
    --tether-dialog-backdrop: ${DIALOG_TOKENS.backdropDark};
    --tether-dialog-bg: ${DIALOG_TOKENS.darkSurface};
    --tether-dialog-border: ${DIALOG_TOKENS.darkBorder};
    --tether-dialog-highlight: ${DIALOG_TOKENS.darkHighlight};
    --tether-dialog-shadow: ${DIALOG_TOKENS.darkShadow};
    --tether-dialog-ink: #E6E8EC;
    --tether-dialog-sub: #CBD2DC;
    --tether-dialog-mute: #9CA3AF;
    --tether-dialog-soft: rgba(255, 255, 255, 0.08);
    --tether-dialog-hover: rgba(255, 255, 255, 0.14);
    --tether-dialog-primary-fallback: #E6E8EC;
    --tether-dialog-primary-ink-fallback: #121418;
    --tether-dialog-danger-bg: ${DIALOG_TOKENS.dangerFill};
    --tether-dialog-danger-hover: ${DIALOG_TOKENS.dangerHover};
    --tether-dialog-danger-ink: #ffffff;
  }
  .tether-ui-overlay button:not([data-variant="destructive"]) {
    color: inherit !important;
  }
  .tether-ui-overlay button.tether-hover:hover {
    background: var(--tether-menu-hover) !important;
  }
  .tether-dialog-backdrop {
    background: var(--tether-dialog-backdrop) !important;
    -webkit-backdrop-filter: ${DIALOG_TOKENS.backdropFilter};
    backdrop-filter: ${DIALOG_TOKENS.backdropFilter};
  }
  .tether-dialog-surface {
    background: var(--tether-dialog-bg) !important;
    color: var(--tether-dialog-ink) !important;
    border: 1px solid var(--tether-dialog-border) !important;
    border-radius: ${DIALOG_TOKENS.radius}px !important;
    -webkit-backdrop-filter: ${LIQUID_GLASS_STYLE.backdropFilter};
    backdrop-filter: ${LIQUID_GLASS_STYLE.backdropFilter};
    box-shadow: var(--tether-dialog-highlight), var(--tether-dialog-shadow) !important;
  }
  .tether-dialog-btn-cancel {
    height: 32px;
    padding: 0 12px;
    border-radius: ${DIALOG_TOKENS.controlRadius}px;
    border: 1px solid var(--tether-dialog-border);
    background: var(--tether-dialog-soft);
    color: var(--tether-dialog-ink);
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    font-family: inherit;
    transition: background-color 120ms ${DIALOG_TOKENS.ease};
  }
  .tether-dialog-btn-cancel:hover:not(:disabled) {
    background: var(--tether-dialog-hover);
  }
  .tether-dialog-btn-primary {
    height: 32px;
    padding: 0 14px;
    border-radius: ${DIALOG_TOKENS.controlRadius}px;
    border: 0;
    background: var(--dsw-alias-button-primary-fill, var(--tether-dialog-primary-fallback));
    color: var(--dsw-alias-label-primary-inverted, var(--tether-dialog-primary-ink-fallback));
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    font-family: inherit;
    transition: opacity 120ms ${DIALOG_TOKENS.ease};
  }
  .tether-dialog-btn-primary:hover:not(:disabled) {
    opacity: 0.9;
  }
  .tether-dialog-btn-danger {
    height: 32px;
    padding: 0 14px;
    border-radius: ${DIALOG_TOKENS.controlRadius}px;
    border: 0;
    background: var(--tether-dialog-danger-bg);
    color: var(--tether-dialog-danger-ink);
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    font-family: inherit;
    transition: background-color 120ms ${DIALOG_TOKENS.ease};
  }
  .tether-dialog-btn-danger:hover:not(:disabled) {
    background: var(--tether-dialog-danger-hover);
  }
  @keyframes tether-feedback-card-enter {
    from { opacity: 0; transform: translate3d(0, 8px, 0); }
    to { opacity: 1; transform: translate3d(0, 0, 0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .tether-ui-overlay,
    .tether-ui-dialog-backdrop,
    .tether-ui-dialog-panel,
    .tether-dialog-backdrop,
    .tether-dialog-surface,
    .tether-floating-window,
    .tether-feedback-card {
      animation: none !important;
      transition-property: opacity !important;
      transition-duration: 0.01ms !important;
    }
  }
`

export function overlayMotionDuration(token) {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
  const duration = Number.parseFloat(token)
  return Number.isFinite(duration) ? duration : 0
}

function normalizeMenu(menu) {
  const value = menu && typeof menu === 'object' ? menu : {}
  return {
    ...value,
    x: Number.isFinite(value.x) ? value.x : 8,
    y: Number.isFinite(value.y) ? value.y : 8
  }
}

export function resolveOverlayPortal(options = {}) {
  if (typeof options.createPortal === 'function') return options.createPortal
  if (options.createPortal === null || options.createPortal === false) return null
  if (typeof globalThis !== 'undefined') {
    if (typeof globalThis.__tetherCreatePortal === 'function') return globalThis.__tetherCreatePortal
    if (globalThis.ReactDOM && typeof globalThis.ReactDOM.createPortal === 'function') {
      return globalThis.ReactDOM.createPortal
    }
  }
  return null
}

export function createUiOverlays(React, options = {}) {
  const h = React.createElement
  // Portals render outside transformed/clipped ancestors. A host that cannot
  // provide createPortal (the concat DSH bundle injects it, see build.mjs) falls
  // back to an inline render instead of crashing.
  const portal = resolveOverlayPortal(options)

  function TetherMenu({ menu = null, onClose, label = '菜单', children }) {
    const [renderedMenu, setRenderedMenu] = React.useState(null)
    const [visible, setVisible] = React.useState(false)
    const [position, setPosition] = React.useState({ x: 8, y: 8 })
    const menuRef = React.useRef(null)
    const renderedRef = React.useRef(null)
    const latestRef = React.useRef({ menu, onClose })
    const closeTimerRef = React.useRef(null)
    const openTimerRef = React.useRef(null)
    const closeNotifiedRef = React.useRef(false)
    renderedRef.current = renderedMenu
    latestRef.current = { menu, onClose }

    React.useEffect(() => {
      if (openTimerRef.current !== null) {
        clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (menu != null) {
        closeNotifiedRef.current = false
        const next = normalizeMenu(menu)
        if (renderedRef.current) {
          setRenderedMenu(next)
          setVisible(true)
        } else {
          setRenderedMenu(next)
          setVisible(false)
          openTimerRef.current = setTimeout(() => {
            openTimerRef.current = null
            setVisible(true)
          }, 0)
        }
      } else if (renderedRef.current) {
        setVisible(false)
        closeTimerRef.current = setTimeout(() => {
          closeTimerRef.current = null
          setRenderedMenu(null)
        }, overlayMotionDuration(MOTION_TOKENS.fast))
      }
    }, [menu])

    React.useEffect(() => () => {
      if (openTimerRef.current !== null) clearTimeout(openTimerRef.current)
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current)
    }, [])

    const requestClose = React.useCallback(() => {
      if (latestRef.current.menu == null || closeNotifiedRef.current) return
      closeNotifiedRef.current = true
      setVisible(false)
      const close = latestRef.current.onClose
      if (typeof close === 'function') close()
    }, [])

    React.useEffect(() => {
      if (menu == null || typeof window === 'undefined') return undefined
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        requestClose()
      }
      const onOutside = (event) => {
        const node = menuRef.current
        if (node && event.target && node.contains(event.target)) return
        requestClose()
      }
      const outsideEvent = typeof window.PointerEvent === 'function' ? 'pointerdown' : 'mousedown'
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('blur', requestClose)
      window.addEventListener(outsideEvent, onOutside, true)
      return () => {
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('blur', requestClose)
        window.removeEventListener(outsideEvent, onOutside, true)
      }
    }, [menu, requestClose])

    React.useEffect(() => {
      if (!renderedMenu || typeof window === 'undefined') return undefined
      const updatePosition = () => {
        const node = menuRef.current
        const rect = node && typeof node.getBoundingClientRect === 'function'
          ? node.getBoundingClientRect()
          : null
        const width = (node && node.offsetWidth) || (rect && rect.width) || 180
        const height = (node && node.offsetHeight) || (rect && rect.height) || 110
        const maxX = Math.max(8, window.innerWidth - width - 8)
        const maxY = Math.max(8, window.innerHeight - height - 8)
        const next = {
          x: Math.max(8, Math.min(renderedMenu.x, maxX)),
          y: Math.max(8, Math.min(renderedMenu.y, maxY))
        }
        setPosition((previous) => previous.x === next.x && previous.y === next.y ? previous : next)
      }
      updatePosition()
      window.addEventListener('resize', updatePosition)
      return () => window.removeEventListener('resize', updatePosition)
    }, [renderedMenu])

    if (!renderedMenu) return null
    const duration = visible ? MOTION_TOKENS.normal : MOTION_TOKENS.fast
    const menuElement = h(React.Fragment, null,
      h('style', null, MENU_SURFACE_CSS + UI_OVERLAY_MOTION_CSS),
      h('div', {
        ref: menuRef,
        role: 'menu',
        'aria-label': label,
        'data-state': visible ? 'open' : 'closed',
        className: 'tether-menu-surface tether-ui-overlay',
        style: {
          position: 'fixed',
          left: position.x,
          top: position.y,
          zIndex: TETHER_MENU_Z_INDEX,
          minWidth: 150,
          maxWidth: 'calc(100vw - 16px)',
          maxHeight: 'calc(100vh - 16px)',
          overflowY: 'auto',
          padding: 4,
          opacity: visible ? 1 : 0,
          transform: visible ? 'translate3d(0, 0, 0) scale(1)' : 'translate3d(0, -4px, 0) scale(0.98)',
          transformOrigin: 'top left',
          transition: 'opacity ' + duration + ' var(--tether-ease, ' + MOTION_TOKENS.ease + '), transform ' + duration + ' var(--tether-ease, ' + MOTION_TOKENS.ease + ')',
          pointerEvents: visible ? 'auto' : 'none'
        }
      }, typeof children === 'function' ? children(renderedMenu) : null))
    // Render into document.body so an ancestor's transform+overflow (the
    // explorer split / floating window) cannot offset a fixed menu or clip it.
    if (portal && typeof document !== 'undefined' && document.body) {
      return portal(menuElement, document.body)
    }
    return menuElement
  }

  function useDialogPresence(open, onExited) {
    const [mounted, setMounted] = React.useState(!!open)
    const [visible, setVisible] = React.useState(false)
    const openTimerRef = React.useRef(null)
    const closeTimerRef = React.useRef(null)
    const onExitedRef = React.useRef(onExited)
    onExitedRef.current = onExited

    React.useEffect(() => {
      if (openTimerRef.current !== null) {
        clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (open) {
        setMounted(true)
        setVisible(false)
        openTimerRef.current = setTimeout(() => {
          openTimerRef.current = null
          setVisible(true)
        }, 0)
      } else if (mounted) {
        setVisible(false)
        const exitMs = overlayMotionDuration(DIALOG_TOKENS.exit)
        if (exitMs <= 0) {
          setMounted(false)
          if (typeof onExitedRef.current === 'function') onExitedRef.current()
        } else {
          closeTimerRef.current = setTimeout(() => {
            closeTimerRef.current = null
            setMounted(false)
            if (typeof onExitedRef.current === 'function') onExitedRef.current()
          }, exitMs)
        }
      }
    }, [open, mounted])

    React.useEffect(() => () => {
      if (openTimerRef.current !== null) clearTimeout(openTimerRef.current)
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current)
    }, [])

    return { mounted: !!open || mounted, visible: !!open && visible }
  }

  function useDialogEscape(active, onDismiss) {
    const dismissRef = React.useRef(onDismiss)
    dismissRef.current = onDismiss
    React.useEffect(() => {
      if (!active || typeof window === 'undefined') return undefined
      const onKeyDown = (event) => {
        if (!event || event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        if (typeof dismissRef.current === 'function') dismissRef.current()
      }
      window.addEventListener('keydown', onKeyDown, true)
      return () => window.removeEventListener('keydown', onKeyDown, true)
    }, [active])
  }

  function renderDialogLayer(node, usePortal) {
    if (usePortal && portal && typeof document !== 'undefined' && document.body) {
      return portal(node, document.body)
    }
    return node
  }

  function ModalDialog({
    open = false,
    onClose,
    onExited,
    label = '对话框',
    ariaLabelledBy,
    width = 'min(420px, calc(100vw - 32px))',
    maxHeight = 'calc(100vh - 48px)',
    zIndex = TETHER_DIALOG_Z_INDEX,
    usePortal = true,
    closeOnBackdrop = true,
    closeOnEscape = true,
    backdropStyle = null,
    panelStyle = null,
    children
  }) {
    const { mounted, visible } = useDialogPresence(open, onExited)
    const backdropDownRef = React.useRef(null)
    useDialogEscape(open && closeOnEscape, onClose)
    if (!mounted) return null
    const duration = open ? DIALOG_TOKENS.enter : DIALOG_TOKENS.exit
    const transitionCurve = 'var(--tether-ease, ' + DIALOG_TOKENS.ease + ')'
    const layer = h(React.Fragment, null,
      h('style', null, UI_OVERLAY_MOTION_CSS),
      h('div', {
        className: 'tether-dialog-backdrop tether-ui-dialog-backdrop',
        'data-state': visible ? 'open' : 'closed',
        inert: open ? undefined : '',
        onMouseDown: (event) => { backdropDownRef.current = (event && event.target === event.currentTarget) },
        onClick: (event) => {
          const started = backdropDownRef.current
          backdropDownRef.current = null
          if (closeOnBackdrop && event && event.target === event.currentTarget && started !== false) {
            if (typeof onClose === 'function') onClose()
          }
        },
        style: {
          position: 'fixed',
          inset: 0,
          zIndex,
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          boxSizing: 'border-box',
          opacity: visible ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity ' + duration + ' ' + transitionCurve,
          ...(backdropStyle || {})
        }
      },
        h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': ariaLabelledBy ? undefined : label,
          'aria-labelledby': ariaLabelledBy || undefined,
          className: 'tether-dialog-surface tether-ui-dialog-panel',
          'data-state': visible ? 'open' : 'closed',
          onMouseDown: (event) => { if (event && typeof event.stopPropagation === 'function') event.stopPropagation() },
          onClick: (event) => { if (event && typeof event.stopPropagation === 'function') event.stopPropagation() },
          style: {
            width,
            maxWidth: 'calc(100vw - 32px)',
            maxHeight,
            overflow: 'auto',
            boxSizing: 'border-box',
            borderRadius: DIALOG_TOKENS.radius,
            padding: 16,
            textAlign: 'left',
            opacity: visible ? 1 : 0,
            transform: visible ? 'translate3d(0, 0, 0) scale(1)' : 'translate3d(0, 6px, 0) scale(0.98)',
            transition: 'opacity ' + duration + ' ' + transitionCurve + ', transform ' + duration + ' ' + transitionCurve,
            ...(panelStyle || {})
          }
        }, children)))
    return renderDialogLayer(layer, usePortal)
  }

  function ConfirmDialog({
    open = false,
    title = '确认操作',
    message = '',
    confirmLabel = '确定',
    cancelLabel = '取消',
    danger = false,
    width = 'min(400px, calc(100vw - 32px))',
    zIndex = TETHER_DIALOG_Z_INDEX,
    usePortal = true,
    onConfirm,
    onCancel,
    onExited
  }) {
    const { mounted, visible } = useDialogPresence(open, onExited)
    const backdropDownRef = React.useRef(null)
    const snapshotRef = React.useRef({ title, message, confirmLabel, cancelLabel, danger })
    if (open) {
      snapshotRef.current = { title, message, confirmLabel, cancelLabel, danger }
    }
    const idBase = React.useRef(null)
    if (!idBase.current) idBase.current = 'tether-confirm-' + (++dialogIdSeed)
    useDialogEscape(open, onCancel)
    if (!mounted) return null
    const snap = open ? { title, message, confirmLabel, cancelLabel, danger } : snapshotRef.current
    const duration = open ? DIALOG_TOKENS.enter : DIALOG_TOKENS.exit
    const transitionCurve = 'var(--tether-ease, ' + DIALOG_TOKENS.ease + ')'
    const titleId = idBase.current + '-title'
    const descId = idBase.current + '-desc'
    const layer = h(React.Fragment, null,
      h('style', null, UI_OVERLAY_MOTION_CSS),
      h('div', {
        className: 'tether-dialog-backdrop tether-ui-dialog-backdrop',
        'data-state': visible ? 'open' : 'closed',
        inert: open ? undefined : '',
        onMouseDown: (event) => { backdropDownRef.current = (event && event.target === event.currentTarget) },
        onClick: (event) => {
          const started = backdropDownRef.current
          backdropDownRef.current = null
          if (event && event.target === event.currentTarget && started !== false && typeof onCancel === 'function') {
            onCancel()
          }
        },
        style: {
          position: 'fixed',
          inset: 0,
          zIndex,
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          boxSizing: 'border-box',
          opacity: visible ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity ' + duration + ' ' + transitionCurve
        }
      },
        h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'aria-describedby': snap.message ? descId : undefined,
          className: 'tether-dialog-surface tether-ui-dialog-panel',
          'data-state': visible ? 'open' : 'closed',
          'data-danger': snap.danger ? 'true' : 'false',
          onMouseDown: (event) => { if (event && typeof event.stopPropagation === 'function') event.stopPropagation() },
          onClick: (event) => { if (event && typeof event.stopPropagation === 'function') event.stopPropagation() },
          style: {
            width,
            maxWidth: 'calc(100vw - 32px)',
            boxSizing: 'border-box',
            borderRadius: DIALOG_TOKENS.radius,
            padding: 16,
            display: 'grid',
            gap: 12,
            textAlign: 'left',
            opacity: visible ? 1 : 0,
            transform: visible ? 'translate3d(0, 0, 0) scale(1)' : 'translate3d(0, 6px, 0) scale(0.98)',
            transition: 'opacity ' + duration + ' ' + transitionCurve + ', transform ' + duration + ' ' + transitionCurve
          }
        },
          h('div', {
            id: titleId,
            style: {
              fontSize: 15,
              fontWeight: 600,
              lineHeight: 1.35,
              color: 'var(--tether-dialog-ink)',
              textAlign: 'left'
            }
          }, snap.title || '确认操作'),
          snap.message ? h('div', {
            id: descId,
            style: {
              fontSize: 13,
              lineHeight: 1.55,
              color: 'var(--tether-dialog-sub)',
              whiteSpace: 'pre-line',
              overflowWrap: 'anywhere',
              textAlign: 'left'
            }
          }, snap.message) : null,
          h('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 8,
              marginTop: 4
            }
          },
            h('button', {
              type: 'button',
              autoFocus: !!snap.danger,
              onClick: () => { if (typeof onCancel === 'function') onCancel() },
              className: 'tether-dialog-btn-cancel',
              style: { borderRadius: DIALOG_TOKENS.controlRadius }
            }, snap.cancelLabel || '取消'),
            h('button', {
              type: 'button',
              autoFocus: !snap.danger,
              onClick: () => { if (typeof onConfirm === 'function') onConfirm() },
              'data-variant': snap.danger ? 'destructive' : 'primary',
              className: snap.danger ? 'tether-dialog-btn-danger' : 'tether-dialog-btn-primary',
              style: { borderRadius: DIALOG_TOKENS.controlRadius }
            }, snap.confirmLabel || (snap.danger ? '删除' : '确定'))
          )
        )
      )
    )
    return renderDialogLayer(layer, usePortal)
  }

  function useConfirmDialog() {
    const [state, setState] = React.useState(null)
    const resolverRef = React.useRef(null)

    const settle = React.useCallback((accepted) => {
      const resolve = resolverRef.current
      resolverRef.current = null
      setState(null)
      if (typeof resolve === 'function') resolve(!!accepted)
    }, [])

    React.useEffect(() => () => {
      const resolve = resolverRef.current
      resolverRef.current = null
      if (typeof resolve === 'function') resolve(false)
    }, [])

    const confirmAction = React.useCallback((opts) => {
      const config = typeof opts === 'string'
        ? { message: opts }
        : (opts && typeof opts === 'object' ? opts : {})
      if (typeof resolverRef.current === 'function') {
        const previous = resolverRef.current
        resolverRef.current = null
        previous(false)
      }
      return new Promise((resolve) => {
        resolverRef.current = resolve
        setState({
          title: config.title || '确认操作',
          message: config.message || '',
          confirmLabel: config.confirmLabel || (config.danger ? '删除' : '确定'),
          cancelLabel: config.cancelLabel || '取消',
          danger: !!config.danger
        })
      })
    }, [])

    const confirmDialogProps = {
      open: !!state,
      title: state ? state.title : '',
      message: state ? state.message : '',
      confirmLabel: state ? state.confirmLabel : '确定',
      cancelLabel: state ? state.cancelLabel : '取消',
      danger: !!(state && state.danger),
      onConfirm: () => settle(true),
      onCancel: () => settle(false)
    }

    return { confirmAction, confirmDialogProps }
  }

  return { TetherMenu, ModalDialog, ConfirmDialog, useConfirmDialog }
}
