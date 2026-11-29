import { ICON_METRICS, LIQUID_GLASS_STYLE, MOTION_TOKENS } from './design-tokens.js'

const IMAGE_VIEWER_MIN_ZOOM = 0.1
const IMAGE_VIEWER_MAX_ZOOM = 8
const IMAGE_VIEWER_IDLE_MS = 2000

function clampImageZoom(value) {
  return Math.max(IMAGE_VIEWER_MIN_ZOOM, Math.min(IMAGE_VIEWER_MAX_ZOOM, value))
}

function formatImageViewerBytes(n) {
  if (n == null || !Number.isFinite(Number(n))) return ''
  const v = Number(n)
  if (v < 1024) return v + ' B'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
  return (v / 1024 / 1024).toFixed(1) + ' MB'
}

export function createImageViewer(React) {
  const h = React.createElement
  const controlIconSize = (typeof ICON_METRICS !== 'undefined' && ICON_METRICS && ICON_METRICS.sizes && ICON_METRICS.sizes.control) || 15
  const easeCurve = (typeof MOTION_TOKENS !== 'undefined' && MOTION_TOKENS && MOTION_TOKENS.ease) || 'cubic-bezier(0.22, 1, 0.36, 1)'
  const glassBackdrop = (typeof LIQUID_GLASS_STYLE !== 'undefined' && LIQUID_GLASS_STYLE && LIQUID_GLASS_STYLE.backdropFilter) || 'blur(16px) saturate(165%)'

  return function ImageViewer({
    src = '',
    fallbackSrc = '',
    file = null,
    Glyph,
    C = {},
    siblings = [],
    onNavigate,
    onCopy,
    onDownload,
    onClose,
    onSrcError
  }) {
    const stageRef = React.useRef(null)
    const imgRef = React.useRef(null)
    const dragRef = React.useRef(null)
    const idleTimerRef = React.useRef(null)
    const barHoveredRef = React.useRef(false)

    const [activeSrc, setActiveSrc] = React.useState(src)
    const [failed, setFailed] = React.useState(false)
    const [naturalSize, setNaturalSize] = React.useState(() => ({
      w: Number(file && file.width) || 0,
      h: Number(file && file.height) || 0
    }))
    const [stageSize, setStageSize] = React.useState({ w: 0, h: 0 })
    const [mode, setMode] = React.useState('fit') // 'fit' | 'manual'
    const [zoom, setZoom] = React.useState(1)
    const [pan, setPan] = React.useState({ x: 0, y: 0 })
    const [rotation, setRotation] = React.useState(0)
    const [flipX, setFlipX] = React.useState(false)
    const [checkerboard, setCheckerboard] = React.useState(false)
    const [dragging, setDragging] = React.useState(false)
    const [smoothTransform, setSmoothTransform] = React.useState(false)
    const [hudVisible, setHudVisible] = React.useState(true)
    const [copied, setCopied] = React.useState(false)

    const filePath = (file && file.path) || ''
    React.useEffect(() => {
      setActiveSrc(src)
      setFailed(false)
      setNaturalSize({
        w: Number(file && file.width) || 0,
        h: Number(file && file.height) || 0
      })
      setMode('fit')
      setZoom(1)
      setPan({ x: 0, y: 0 })
      setRotation(0)
      setFlipX(false)
      setSmoothTransform(false)
    }, [filePath, src])

    const pingHud = React.useCallback(() => {
      setHudVisible(true)
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
      idleTimerRef.current = setTimeout(() => {
        if (!barHoveredRef.current) setHudVisible(false)
      }, IMAGE_VIEWER_IDLE_MS)
    }, [])

    React.useEffect(() => {
      pingHud()
      return () => {
        if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
      }
    }, [pingHud, filePath])

    React.useEffect(() => {
      const el = stageRef.current
      if (!el || typeof ResizeObserver !== 'function') return undefined
      const measure = () => {
        const rect = el.getBoundingClientRect()
        setStageSize({ w: rect.width || 0, h: rect.height || 0 })
      }
      measure()
      const ro = new ResizeObserver(measure)
      ro.observe(el)
      return () => ro.disconnect()
    }, [])

    const rotatedQuarter = ((rotation % 180) + 180) % 180 === 90
    const effW = rotatedQuarter ? naturalSize.h : naturalSize.w
    const effH = rotatedQuarter ? naturalSize.w : naturalSize.h
    const fitScale = React.useMemo(() => {
      if (!effW || !effH || !stageSize.w || !stageSize.h) return 1
      const pad = 48
      const availW = Math.max(80, stageSize.w - pad)
      const availH = Math.max(80, stageSize.h - pad)
      return clampImageZoom(Math.min(1, availW / effW, availH / effH))
    }, [effW, effH, stageSize.w, stageSize.h])

    const displayScale = mode === 'fit' ? fitScale : zoom

    const siblingIndex = React.useMemo(() => {
      if (!Array.isArray(siblings) || !siblings.length || !filePath) return -1
      return siblings.findIndex((item) => item && item.path === filePath)
    }, [siblings, filePath])
    const hasSiblings = Array.isArray(siblings) && siblings.length > 1 && siblingIndex >= 0
    const stepSibling = React.useCallback((delta) => {
      if (!hasSiblings || typeof onNavigate !== 'function') return
      const nextIdx = (siblingIndex + delta + siblings.length) % siblings.length
      if (siblings[nextIdx]) onNavigate(siblings[nextIdx])
    }, [hasSiblings, siblingIndex, siblings, onNavigate])

    const setManualZoomCentered = React.useCallback((nextScale, anchorClientX, anchorClientY, animate = false) => {
      const target = clampImageZoom(nextScale)
      const el = stageRef.current
      setSmoothTransform(!!animate)
      if (!el || anchorClientX == null || anchorClientY == null) {
        setMode('manual')
        setZoom(target)
        return
      }
      const rect = el.getBoundingClientRect()
      const cx = anchorClientX - (rect.left + rect.width / 2)
      const cy = anchorClientY - (rect.top + rect.height / 2)
      const ratio = displayScale > 0 ? target / displayScale : 1
      setPan((prev) => ({
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio
      }))
      setMode('manual')
      setZoom(target)
    }, [displayScale])

    const zoomBy = React.useCallback((factor, animate = true) => {
      pingHud()
      setSmoothTransform(!!animate)
      setMode('manual')
      setZoom(clampImageZoom(displayScale * factor))
    }, [displayScale, pingHud])

    const resetFit = React.useCallback(() => {
      pingHud()
      setSmoothTransform(true)
      setMode('fit')
      setZoom(fitScale)
      setPan({ x: 0, y: 0 })
    }, [fitScale, pingHud])

    const zoomActual = React.useCallback(() => {
      pingHud()
      setSmoothTransform(true)
      setMode('manual')
      setZoom(1)
      setPan({ x: 0, y: 0 })
    }, [pingHud])

    const rotateClockwise = React.useCallback(() => {
      pingHud()
      setSmoothTransform(true)
      setRotation((value) => (value + 90) % 360)
    }, [pingHud])

    const toggleFlip = React.useCallback(() => {
      pingHud()
      setSmoothTransform(true)
      setFlipX((value) => !value)
    }, [pingHud])

    const handleCopy = React.useCallback(async () => {
      pingHud()
      let ok = false
      if (typeof onCopy === 'function') {
        ok = await Promise.resolve(onCopy(file, activeSrc, imgRef.current))
      } else if (typeof navigator !== 'undefined' && navigator.clipboard && file && file.path) {
        try { await navigator.clipboard.writeText(file.path); ok = true } catch (_) { ok = false }
      }
      if (ok) {
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }
    }, [file, activeSrc, onCopy, pingHud])

    const handleDownload = React.useCallback(() => {
      pingHud()
      if (typeof onDownload === 'function') { onDownload(file, activeSrc); return }
      if (!activeSrc || typeof document === 'undefined') return
      const a = document.createElement('a')
      a.href = activeSrc
      a.download = (file && file.name) || 'image'
      document.body.appendChild(a)
      a.click()
      a.remove()
    }, [file, activeSrc, onDownload, pingHud])

    React.useEffect(() => {
      const el = stageRef.current
      if (!el) return undefined
      const onWheel = (event) => {
        event.preventDefault()
        pingHud()
        const factor = Math.pow(0.9982, event.deltaY)
        setManualZoomCentered(displayScale * factor, event.clientX, event.clientY, false)
      }
      el.addEventListener('wheel', onWheel, { passive: false })
      return () => el.removeEventListener('wheel', onWheel)
    }, [displayScale, setManualZoomCentered, pingHud])

    React.useEffect(() => {
      const onKeyDown = (event) => {
        const target = event.target
        const tag = target && target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return
        if (event.ctrlKey || event.metaKey || event.altKey) return
        if (event.key === 'Escape') {
          if (typeof onClose === 'function') { event.preventDefault(); onClose() }
          return
        }
        if (event.key === 'ArrowLeft') {
          if (hasSiblings) { event.preventDefault(); pingHud(); stepSibling(-1) }
          return
        }
        if (event.key === 'ArrowRight') {
          if (hasSiblings) { event.preventDefault(); pingHud(); stepSibling(1) }
          return
        }
        if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.25, true); return }
        if (event.key === '-' || event.key === '_') { event.preventDefault(); zoomBy(1 / 1.25, true); return }
        if (event.key === '0') { event.preventDefault(); resetFit(); return }
        if (event.key === '1') { event.preventDefault(); zoomActual(); return }
        if (event.key === 'r' || event.key === 'R') { event.preventDefault(); rotateClockwise(); return }
        if (event.key === 'h' || event.key === 'H') { event.preventDefault(); toggleFlip(); return }
        if (event.key === 'b' || event.key === 'B') { event.preventDefault(); pingHud(); setCheckerboard((v) => !v) }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [hasSiblings, stepSibling, zoomBy, resetFit, zoomActual, rotateClockwise, toggleFlip, onClose, pingHud])

    const onPointerDown = (event) => {
      if (event.button !== 0) return
      if (event.target && event.target.closest && event.target.closest('[data-iv-hud="true"]')) return
      event.preventDefault()
      pingHud()
      setSmoothTransform(false)
      setDragging(true)
      dragRef.current = { startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y, moved: false }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }
    const onPointerMove = (event) => {
      pingHud()
      const drag = dragRef.current
      if (!drag) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      if (!drag.moved && Math.hypot(dx, dy) >= 3) drag.moved = true
      setPan({ x: drag.originX + dx, y: drag.originY + dy })
    }
    const onPointerUp = () => {
      dragRef.current = null
      setDragging(false)
    }
    const onDoubleClick = (event) => {
      if (event.target && event.target.closest && event.target.closest('[data-iv-hud="true"]')) return
      pingHud()
      if (mode === 'fit') setManualZoomCentered(1, event.clientX, event.clientY, true)
      else resetFit()
    }

    const glyph = (name, size = controlIconSize) => Glyph
      ? h(Glyph, { name, size })
      : h('span', { style: { fontSize: 12 } }, name)

    const hudBtn = (iconName, title, onClick, disabled = false, active = false, customIcon = null) => h('button', {
      type: 'button',
      title,
      'aria-label': title,
      'aria-pressed': active ? 'true' : undefined,
      disabled,
      onClick: (event) => { event.stopPropagation(); onClick(event) },
      className: 'tether-hover tether-press',
      style: {
        width: 28, height: 28, border: 0, borderRadius: 999,
        display: 'grid', placeItems: 'center', flex: '0 0 auto',
        background: active ? (C.active || 'rgba(38,49,72,0.12)') : 'transparent',
        color: disabled ? (C.mute || '#667085') : (active ? (C.blue || '#2563eb') : (C.ink || '#101828')),
        opacity: disabled ? 0.38 : 1,
        cursor: disabled ? 'default' : 'pointer', padding: 0
      }
    }, customIcon || glyph(iconName))

    const divider = () => h('span', {
      'aria-hidden': true,
      style: { width: 1, height: 14, background: C.line || 'rgba(16,24,40,0.12)', margin: '0 2px', flex: '0 0 auto' }
    })

    const checkerIcon = h('svg', {
      width: controlIconSize, height: controlIconSize, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
    },
      h('rect', { x: 4, y: 4, width: 16, height: 16, rx: 3 }),
      h('path', { d: 'M12 4v16M4 12h16' }),
      h('rect', { x: 5, y: 5, width: 6, height: 6, fill: 'currentColor', opacity: 0.28, stroke: 'none' }),
      h('rect', { x: 13, y: 13, width: 6, height: 6, fill: 'currentColor', opacity: 0.28, stroke: 'none' })
    )

    const darkTheme = typeof document !== 'undefined' && !!document.body && document.body.hasAttribute('data-ds-dark-theme')
    const checkerTint = darkTheme ? 'rgba(255,255,255,0.045)' : 'rgba(16,24,40,0.045)'
    const checkerStyle = checkerboard ? {
      backgroundColor: darkTheme ? '#181B21' : '#F5F6F8',
      backgroundImage: `linear-gradient(45deg, ${checkerTint} 25%, transparent 25%), linear-gradient(-45deg, ${checkerTint} 25%, transparent 25%), linear-gradient(45deg, transparent 75%, ${checkerTint} 75%), linear-gradient(-45deg, transparent 75%, ${checkerTint} 75%)`,
      backgroundSize: '18px 18px',
      backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0'
    } : { background: C.panel || '#f5f6f8' }

    const dimText = naturalSize.w && naturalSize.h ? `${naturalSize.w}×${naturalSize.h}` : ''
    const sizeText = formatImageViewerBytes(file && file.size)
    const metaText = [dimText, sizeText].filter(Boolean).join(' · ')

    return h('div', {
      ref: stageRef,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onDoubleClick,
      style: {
        position: 'relative', flex: '1 1 auto', minHeight: 0, minWidth: 0,
        overflow: 'hidden', display: 'grid', placeItems: 'center',
        userSelect: 'none', touchAction: 'none',
        cursor: dragging ? 'grabbing' : 'grab',
        ...checkerStyle
      }
    },
      activeSrc && !failed ? h('img', {
        ref: imgRef,
        src: activeSrc,
        alt: (file && file.name) || '',
        draggable: false,
        onDragStart: (event) => event.preventDefault(),
        onLoad: (event) => {
          const el = event.currentTarget
          if (el && el.naturalWidth && el.naturalHeight) {
            setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
          }
        },
        onError: () => {
          if (fallbackSrc && activeSrc !== fallbackSrc) {
            setActiveSrc(fallbackSrc)
            return
          }
          if (typeof onSrcError === 'function') {
            onSrcError(file, activeSrc)
            return
          }
          setFailed(true)
        },
        style: {
          maxWidth: 'none', maxHeight: 'none',
          width: naturalSize.w ? naturalSize.w + 'px' : 'auto',
          height: naturalSize.h ? naturalSize.h + 'px' : 'auto',
          transformOrigin: 'center center',
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${displayScale}) rotate(${rotation}deg) scaleX(${flipX ? -1 : 1})`,
          transition: smoothTransform ? `transform 160ms ${easeCurve}` : 'none',
          willChange: 'transform',
          pointerEvents: 'none',
          borderRadius: 2
        }
      }) : h('span', { style: { color: C.mute || '#667085', fontSize: 12.5 } }, '图片预览失败'),

      metaText ? h('div', {
        'data-iv-hud': 'true',
        className: 'tether-num tether-glass',
        style: {
          position: 'absolute', top: 12, left: 12, zIndex: 5,
          padding: '5px 11px', borderRadius: 999, fontSize: 12, fontWeight: 500,
          color: C.ink || '#101828', pointerEvents: 'none',
          backdropFilter: glassBackdrop, WebkitBackdropFilter: glassBackdrop,
          opacity: hudVisible ? 1 : 0.25,
          transition: `opacity 220ms ${easeCurve}`
        }
      }, metaText) : null,

      h('div', {
        'data-iv-hud': 'true',
        onPointerEnter: () => { barHoveredRef.current = true; setHudVisible(true) },
        onPointerLeave: () => { barHoveredRef.current = false; pingHud() },
        onPointerDown: (event) => event.stopPropagation(),
        className: 'tether-glass',
        style: {
          position: 'absolute', left: '50%', bottom: 14, zIndex: 6,
          transform: 'translateX(-50%)',
          display: 'inline-flex', alignItems: 'center', gap: 2,
          padding: '4px 8px', borderRadius: 999, maxWidth: 'calc(100% - 24px)',
          overflowX: 'auto', scrollbarWidth: 'none',
          backdropFilter: glassBackdrop, WebkitBackdropFilter: glassBackdrop,
          opacity: hudVisible ? 1 : 0.22,
          transition: `opacity 220ms ${easeCurve}`
        }
      },
        hasSiblings ? h(React.Fragment, null,
          hudBtn('chevronLeft', '上一张 (←)', () => stepSibling(-1)),
          h('span', { className: 'tether-num', style: { fontSize: 12, fontWeight: 500, color: C.sub || '#475467', padding: '0 4px', whiteSpace: 'nowrap' } },
            `${siblingIndex + 1}/${siblings.length}`),
          hudBtn('chevronRight', '下一张 (→)', () => stepSibling(1)),
          divider()
        ) : null,
        hudBtn('zoomOut', '缩小 (-)', () => zoomBy(1 / 1.25, true), displayScale <= IMAGE_VIEWER_MIN_ZOOM + 0.001),
        h('button', {
          type: 'button',
          title: '切换适应窗口 / 100%',
          onClick: (event) => { event.stopPropagation(); if (mode === 'fit') zoomActual(); else resetFit() },
          className: 'tether-hover tether-num',
          style: {
            border: 0, background: 'transparent', borderRadius: 999, height: 26, padding: '0 7px',
            fontSize: 12, fontWeight: 500, color: C.ink || '#101828', cursor: 'pointer', whiteSpace: 'nowrap'
          }
        }, Math.round(displayScale * 100) + '%'),
        hudBtn('zoomIn', '放大 (+)', () => zoomBy(1.25, true), displayScale >= IMAGE_VIEWER_MAX_ZOOM - 0.001),
        divider(),
        hudBtn('maximize', '适应窗口 (0)', resetFit, false, mode === 'fit'),
        h('button', {
          type: 'button',
          title: '原始大小 100% (1)',
          'aria-label': '原始大小 100% (1)',
          'aria-pressed': mode === 'manual' && Math.abs(zoom - 1) < 0.01 ? 'true' : undefined,
          onClick: (event) => { event.stopPropagation(); zoomActual() },
          className: 'tether-hover tether-press tether-num',
          style: {
            height: 26, padding: '0 6px', border: 0, borderRadius: 999,
            background: mode === 'manual' && Math.abs(zoom - 1) < 0.01 ? (C.active || 'rgba(38,49,72,0.12)') : 'transparent',
            color: mode === 'manual' && Math.abs(zoom - 1) < 0.01 ? (C.blue || '#2563eb') : (C.ink || '#101828'),
            fontSize: 11, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap'
          }
        }, '1:1'),
        divider(),
        hudBtn('rotateCw', '顺时针旋转 90° (R)', rotateClockwise),
        hudBtn('flipH', '水平翻转 (H)', toggleFlip, false, flipX),
        hudBtn('checker', '切换透明棋盘底 (B)', () => { pingHud(); setCheckerboard((v) => !v) }, false, checkerboard, checkerIcon),
        divider(),
        hudBtn('copy', copied ? '已复制' : '复制路径', handleCopy, false, copied),
        hudBtn('download', '下载图片', handleDownload)
      )
    )
  }
}
