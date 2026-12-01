// Shared custom UI controls following Owner UI Design rules (no raw <select> or checkbox).
import { TETHER_MENU_Z_INDEX } from './ui-overlays.js'

export function pointInSafeTriangle(point, apex, corner1, corner2) {
  if (!point || !apex || !corner1 || !corner2) return false
  const sign = (a, b, c) => (a.x - c.x) * (b.y - c.y) - (b.x - c.x) * (a.y - c.y)
  const d1 = sign(point, apex, corner1)
  const d2 = sign(point, corner1, corner2)
  const d3 = sign(point, corner2, apex)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

export function updateSlidingHighlight(
  container,
  itemSelector = '[data-nav-item]',
  activeSelector = '[aria-current="page"], [aria-selected="true"], [data-active="true"]'
) {
  if (!container || typeof container.getBoundingClientRect !== 'function') return null
  const ownerDoc = container.ownerDocument || (typeof document !== 'undefined' ? document : null)
  let indicator = null
  if (container.children) {
    for (const child of Array.from(container.children)) {
      if (child && child.classList && child.classList.contains('tether-sliding-indicator')) {
        indicator = child
        break
      }
    }
  }
  if (!indicator && typeof container.querySelector === 'function') {
    indicator = container.querySelector('.tether-sliding-indicator')
  }
  if (!indicator && ownerDoc && typeof ownerDoc.createElement === 'function') {
    indicator = ownerDoc.createElement('div')
    indicator.className = 'tether-sliding-indicator'
    indicator.setAttribute('aria-hidden', 'true')
    if (typeof container.prepend === 'function') container.prepend(indicator)
    else if (typeof container.insertBefore === 'function') container.insertBefore(indicator, container.firstChild || null)
  }
  if (!indicator) return null

  let activeEl = null
  if (activeSelector && typeof activeSelector === 'object' && typeof activeSelector.getBoundingClientRect === 'function') {
    activeEl = activeSelector
  } else if (typeof container.querySelector === 'function') {
    if (activeSelector) activeEl = container.querySelector(activeSelector)
    if (!activeEl && itemSelector) {
      const items = container.querySelectorAll(itemSelector)
      for (const el of Array.from(items)) {
        if (el.getAttribute('aria-current') === 'page' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('data-active') === 'true') {
          activeEl = el
          break
        }
      }
    }
  }

  if (!activeEl || typeof activeEl.getBoundingClientRect !== 'function') {
    indicator.style.opacity = '0'
    return null
  }

  const cRect = container.getBoundingClientRect()
  const aRect = activeEl.getBoundingClientRect()
  const x = Math.round((aRect.left - cRect.left + (container.scrollLeft || 0) - (container.clientLeft || 0)) * 10) / 10
  const y = Math.round((aRect.top - cRect.top + (container.scrollTop || 0) - (container.clientTop || 0)) * 10) / 10
  const width = Math.round(aRect.width * 10) / 10
  const height = Math.round(aRect.height * 10) / 10
  if (width <= 0 || height <= 0) {
    indicator.style.opacity = '0'
    return null
  }

  const isFirst = !(indicator.dataset && indicator.dataset.ready === '1')
  if (isFirst) {
    indicator.style.transition = 'none'
  }
  indicator.style.position = 'absolute'
  indicator.style.left = '0px'
  indicator.style.top = '0px'
  indicator.style.pointerEvents = 'none'
  indicator.style.width = width + 'px'
  indicator.style.height = height + 'px'
  indicator.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0)'
  indicator.style.opacity = '1'
  if (isFirst) {
    void indicator.offsetWidth
    if (indicator.dataset) indicator.dataset.ready = '1'
    indicator.style.transition = ''
  }
  return { x, y, width, height }
}

export function computeSelectPlacement(rect, viewport, itemCount, useSearch = false, menuMinWidth = 180) {
  if (!rect) return null
  const vw = (viewport && viewport.width) || 1200
  const vh = (viewport && viewport.height) || 800
  const spaceBelow = Math.max(0, vh - rect.bottom - 10)
  const spaceAbove = Math.max(0, rect.top - 10)
  const estHeight = Math.min(260, Math.max(60, itemCount * 32 + (useSearch ? 38 : 8)))
  const flipUp = spaceBelow < Math.min(180, estHeight) && spaceAbove > spaceBelow
  const maxHeight = Math.max(110, Math.min(260, flipUp ? spaceAbove : spaceBelow))
  const width = Math.min(360, Math.max(rect.width, menuMinWidth))
  const left = Math.max(8, Math.min(rect.left, vw - width - 8))
  return {
    left,
    width,
    maxHeight,
    ...(flipUp ? { bottom: Math.max(8, vh - rect.top + 4) } : { top: Math.max(8, rect.bottom + 4) })
  }
}

export function createUiControls(React) {
  const h = React.createElement
  const useIsomorphicLayoutEffect = React.useLayoutEffect || React.useEffect

  function chevronSvg(open) {
    return h('svg', {
      width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      style: {
        flex: '0 0 auto',
        transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
        transition: 'transform var(--tether-duration-fast, 150ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1))'
      }
    }, h('path', { d: 'M3 4.5L6 7.5L9 4.5' }))
  }

  function checkSvg() {
    return h('svg', {
      width: 10, height: 10, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor',
      strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
    }, h('path', { d: 'M2.5 6.2L5 8.7L9.5 3.6' }))
  }

  function StyledSelect({
    value = '',
    options = [],
    onChange,
    disabled = false,
    placeholder = '请选择…',
    searchable,
    ariaLabel,
    title,
    style = {},
    menuMinWidth = 180
  }) {
    const [open, setOpen] = React.useState(false)
    const [query, setQuery] = React.useState('')
    const [activeIndex, setActiveIndex] = React.useState(-1)
    const [placement, setPlacement] = React.useState(null)
    const rootRef = React.useRef(null)
    const triggerRef = React.useRef(null)
    const listRef = React.useRef(null)

    const normalized = React.useMemo(() => (options || []).map((item) => (
      typeof item === 'object' && item !== null
        ? { value: String(item.value ?? ''), label: String(item.label ?? item.value ?? ''), disabled: !!item.disabled }
        : { value: String(item), label: String(item), disabled: false }
    )), [options])

    const current = normalized.find((item) => item.value === String(value ?? '')) || null
    const useSearch = typeof searchable === 'boolean' ? searchable : normalized.length > 8
    const filtered = React.useMemo(() => {
      const term = query.trim().toLowerCase()
      if (!useSearch || !term) return normalized
      return normalized.filter((item) => item.label.toLowerCase().includes(term) || item.value.toLowerCase().includes(term))
    }, [normalized, query, useSearch])
    const filteredCountRef = React.useRef(filtered.length)
    filteredCountRef.current = filtered.length

    const resolvePlacement = React.useCallback((itemCount = filteredCountRef.current) => {
      const anchor = triggerRef.current || rootRef.current
      if (!anchor || typeof window === 'undefined') return null
      return computeSelectPlacement(
        anchor.getBoundingClientRect(),
        { width: window.innerWidth || 1200, height: window.innerHeight || 800 },
        itemCount,
        useSearch,
        menuMinWidth
      )
    }, [useSearch, menuMinWidth])

    const commitPlacement = React.useCallback((next) => {
      if (!next) return
      setPlacement((prev) => {
        if (
          prev &&
          prev.left === next.left &&
          prev.width === next.width &&
          prev.maxHeight === next.maxHeight &&
          prev.top === next.top &&
          prev.bottom === next.bottom
        ) {
          return prev
        }
        return next
      })
    }, [])

    const openMenu = React.useCallback(() => {
      const selectedIdx = normalized.findIndex((item) => item.value === String(value ?? '') && !item.disabled)
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : normalized.findIndex((item) => !item.disabled))
      const next = resolvePlacement(normalized.length)
      if (next) commitPlacement(next)
      setOpen(true)
    }, [normalized, value, resolvePlacement, commitPlacement])

    useIsomorphicLayoutEffect(() => {
      if (!open) return undefined
      const next = resolvePlacement(filtered.length)
      if (next) commitPlacement(next)
      return undefined
    }, [open, filtered.length, resolvePlacement, commitPlacement])

    React.useEffect(() => {
      if (!open) { setQuery(''); setPlacement(null); return undefined }
      const selectedIdx = filtered.findIndex((item) => item.value === String(value ?? '') && !item.disabled)
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : filtered.findIndex((item) => !item.disabled))
      const onPointerDown = (event) => {
        if (rootRef.current && rootRef.current.contains(event.target)) return
        if (listRef.current && listRef.current.contains(event.target)) return
        setOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') { setOpen(false); event.stopPropagation() }
      }
      const onBlur = () => setOpen(false)
      let rafId = 0
      let lastTriggerKey = ''
      const scheduleReposition = (event) => {
        if (event && event.type === 'scroll' && listRef.current && event.target && (listRef.current === event.target || listRef.current.contains(event.target))) return
        if (rafId) return
        const schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16)
        rafId = schedule(() => {
          rafId = 0
          const anchor = triggerRef.current || rootRef.current
          if (!anchor || typeof window === 'undefined') return
          const rect = anchor.getBoundingClientRect()
          const nextKey = [
            Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height),
            window.innerWidth || 0, window.innerHeight || 0
          ].join(':')
          if (nextKey === lastTriggerKey) return
          lastTriggerKey = nextKey
          commitPlacement(resolvePlacement(filteredCountRef.current))
        })
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('blur', onBlur)
      window.addEventListener('resize', scheduleReposition)
      window.addEventListener('scroll', scheduleReposition, true)
      return () => {
        if (rafId) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
          else clearTimeout(rafId)
        }
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('blur', onBlur)
        window.removeEventListener('resize', scheduleReposition)
        window.removeEventListener('scroll', scheduleReposition, true)
      }
    }, [open, resolvePlacement, commitPlacement])

    const selectValue = (nextValue) => {
      setOpen(false)
      if (onChange && nextValue !== value) onChange(nextValue)
    }

    const onTriggerKeyDown = (event) => {
      if (disabled) return
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (!open) { openMenu(); return }
        const pick = filtered[activeIndex]
        if (pick && !pick.disabled) selectValue(pick.value)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (!open) { openMenu(); return }
        if (!filtered.length) return
        const step = event.key === 'ArrowDown' ? 1 : -1
        let next = activeIndex
        for (let i = 0; i < filtered.length; i += 1) {
          next = (next + step + filtered.length) % filtered.length
          if (!filtered[next].disabled) { setActiveIndex(next); break }
        }
      }
    }

    const border = 'var(--dsw-alias-border-l2, rgba(9, 30, 66, 0.14))'
    const bg = style.background || 'var(--dsw-specific-input-major, var(--dsw-alias-bg-base, #ffffff))'
    const ink = style.color || 'var(--dsw-alias-label-primary, #101828)'
    const mute = 'var(--dsw-alias-label-tertiary, #667085)'

    return h('div', {
      ref: rootRef,
      style: {
        position: 'relative',
        display: 'inline-flex',
        minWidth: 0,
        ...(style.flex ? { flex: style.flex } : {}),
        ...(style.width ? { width: style.width } : {})
      }
    },
      h('button', {
        ref: triggerRef,
        type: 'button',
        role: 'combobox',
        'aria-expanded': open,
        'aria-haspopup': 'listbox',
        'aria-label': ariaLabel || title || placeholder,
        title: title || (current ? current.label : placeholder),
        disabled,
        onClick: () => { if (!disabled) { if (open) setOpen(false); else openMenu() } },
        onKeyDown: onTriggerKeyDown,
        className: 'tether-hover',
        style: {
          width: '100%',
          height: style.height || 32,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '0 10px',
          boxSizing: 'border-box',
          border: style.border !== undefined ? style.border : ('1px solid ' + border),
          borderRadius: style.borderRadius || 'var(--tether-radius-sm, 6px)',
          background: bg,
          color: current ? ink : mute,
          fontSize: style.fontSize || 12,
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.5 : 1,
          minWidth: 0,
          textAlign: 'left',
          outline: 'none'
        }
      },
        h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
          current ? current.label : placeholder),
        chevronSvg(open)
      ),
      open && placement ? (() => {
        const portalFn = typeof document !== 'undefined' && document.body
          ? ((typeof globalThis !== 'undefined' && typeof globalThis.__tetherCreatePortal === 'function' && globalThis.__tetherCreatePortal)
            || (typeof globalThis !== 'undefined' && globalThis.ReactDOM && typeof globalThis.ReactDOM.createPortal === 'function' && globalThis.ReactDOM.createPortal)
            || null)
          : null
        const backdropEl = h('div', {
          onPointerDown: (event) => event.preventDefault(),
          onClick: (event) => { event.stopPropagation(); setOpen(false) },
          style: { position: 'fixed', inset: 0, background: 'transparent' }
        })
        const menuEl = h('div', {
          ref: listRef,
          role: 'listbox',
          className: 'tether-menu-surface tether-scroll',
          style: {
            position: 'fixed',
            left: placement.left,
            minWidth: placement.width,
            maxWidth: 360,
            maxHeight: placement.maxHeight,
            ...(placement.top !== undefined ? { top: placement.top } : {}),
            ...(placement.bottom !== undefined ? { bottom: placement.bottom } : {}),
            overflowY: 'auto',
            padding: 4,
            borderRadius: 'var(--tether-radius-md, 10px)',
            display: 'grid',
            gap: 2
          }
        },
          useSearch ? h('input', {
            type: 'text',
            className: 'tether-select-search',
            value: query,
            autoFocus: true,
            placeholder: '筛选…',
            onChange: (event) => { setQuery(event.target.value); setActiveIndex(0) },
            style: {
              height: 28,
              marginBottom: 2,
              padding: '0 8px',
              boxSizing: 'border-box',
              border: '1px solid ' + border,
              borderRadius: 'var(--tether-radius-sm, 6px)',
              background: 'var(--dsw-specific-input-major, var(--dsw-alias-bg-base, #ffffff))',
              color: ink,
              fontSize: 12,
              outline: 'none'
            }
          }) : null,
          filtered.length ? filtered.map((item, idx) => {
            const isSelected = item.value === String(value ?? '')
            const isActive = idx === activeIndex
            return h('button', {
              key: item.value,
              type: 'button',
              role: 'option',
              'aria-selected': isSelected,
              disabled: item.disabled,
              onMouseEnter: () => setActiveIndex(idx),
              onClick: () => { if (!item.disabled) selectValue(item.value) },
              style: {
                width: '100%',
                minHeight: 30,
                padding: '4px 8px',
                border: 0,
                borderRadius: 'var(--tether-radius-sm, 6px)',
                background: isSelected
                  ? 'var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.10))'
                  : (isActive ? 'var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06))' : 'transparent'),
                color: item.disabled ? mute : ink,
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                textAlign: 'left',
                cursor: item.disabled ? 'default' : 'pointer',
                opacity: item.disabled ? 0.5 : 1
              }
            },
              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.label),
              isSelected ? h('span', { style: { color: 'var(--dsw-alias-state-business-primary, #1570ef)', display: 'inline-flex', flex: '0 0 auto' } }, checkSvg()) : null
            )
          }) : h('div', { style: { padding: '8px 10px', color: mute, fontSize: 12, textAlign: 'center' } }, '无匹配项')
        )
        const layer = h('div', {
          // Portal events otherwise bubble through the owning FloatingWindow in React.
          onPointerDown: (event) => event.stopPropagation(),
          style: { position: 'fixed', inset: 0, zIndex: TETHER_MENU_Z_INDEX }
        }, backdropEl, menuEl)
        return portalFn ? portalFn(layer, document.body) : layer
      })() : null
    )
  }

  function ToggleSwitch({ checked = false, onChange, disabled = false, label, ariaLabel }) {
    const activeBg = 'var(--dsw-alias-state-business-primary, #1570ef)'
    const offBg = 'var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.18))'
    return h('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': !!checked,
      'aria-label': ariaLabel || label || '切换',
      disabled,
      onClick: () => { if (!disabled && onChange) onChange(!checked) },
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        border: 0,
        padding: 0,
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary, #101828)',
        fontSize: 12.5,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1
      }
    },
      h('span', {
        style: {
          position: 'relative',
          width: 34,
          height: 20,
          borderRadius: 999,
          background: checked ? activeBg : offBg,
          transition: 'background-color var(--tether-duration-fast, 150ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1))',
          flex: '0 0 auto'
        }
      },
        h('span', {
          style: {
            position: 'absolute',
            top: 2,
            left: 2,
            width: 16,
            height: 16,
            borderRadius: '50%',
            background: '#ffffff',
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.24)',
            transform: checked ? 'translateX(14px)' : 'translateX(0)',
            transition: 'transform var(--tether-duration-fast, 150ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1))'
          }
        })
      ),
      label ? h('span', { style: { textAlign: 'left' } }, label) : null
    )
  }

  function StyledCheckbox({ checked = false, onChange, disabled = false, label, title }) {
    const border = 'var(--dsw-alias-border-l2, rgba(9, 30, 66, 0.2))'
    const active = 'var(--dsw-alias-state-business-primary, #1570ef)'
    const ink = 'var(--dsw-alias-label-secondary, #475467)'
    const mute = 'var(--dsw-alias-label-tertiary, #98a2b3)'
    return h('button', {
      type: 'button',
      role: 'checkbox',
      'aria-checked': !!checked,
      disabled,
      title,
      onClick: () => { if (!disabled && onChange) onChange(!checked) },
      className: 'tether-hover',
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 6px',
        border: 0,
        borderRadius: 'var(--tether-radius-sm, 6px)',
        background: 'transparent',
        color: disabled ? mute : ink,
        fontSize: 12,
        cursor: disabled ? 'default' : 'pointer',
        textAlign: 'left',
        minWidth: 0
      }
    },
      h('span', {
        'aria-hidden': true,
        style: {
          width: 16,
          height: 16,
          borderRadius: 'var(--tether-radius-sm, 6px)',
          border: '1px solid ' + (checked ? active : border),
          background: checked ? active : 'transparent',
          color: '#ffffff',
          display: 'grid',
          placeItems: 'center',
          flex: '0 0 auto',
          transition: 'background-color var(--tether-duration-fast, 150ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--tether-duration-fast, 150ms)'
        }
      }, checked ? checkSvg() : null),
      label ? h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label) : null
    )
  }

  function SegmentedControl({ value, options = [], onChange, disabled = false, ariaLabel }) {
    const track = 'var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06))'
    const activeBg = 'var(--dsw-alias-bg-base, #ffffff)'
    const ink = 'var(--dsw-alias-label-primary, #101828)'
    const mute = 'var(--dsw-alias-label-tertiary, #667085)'
    return h('div', {
      role: 'radiogroup',
      'aria-label': ariaLabel,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 2,
        borderRadius: 'var(--tether-radius-sm, 6px)',
        background: track,
        opacity: disabled ? 0.55 : 1
      }
    }, (options || []).map((item) => {
      const val = String(item.value)
      const active = val === String(value)
      return h('button', {
        key: val,
        type: 'button',
        role: 'radio',
        'aria-checked': active,
        disabled: disabled || !!item.disabled,
        onClick: () => { if (!disabled && !item.disabled && onChange) onChange(val) },
        style: {
          height: 26,
          padding: '0 10px',
          border: 0,
          borderRadius: 4,
          background: active ? activeBg : 'transparent',
          color: active ? ink : mute,
          fontSize: 12,
          fontWeight: active ? 500 : 400,
          boxShadow: active ? '0 1px 2px rgba(16, 24, 40, 0.10)' : 'none',
          cursor: disabled || item.disabled ? 'default' : 'pointer',
          transition: 'background-color var(--tether-duration-fast, 150ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1)), color var(--tether-duration-fast, 150ms)'
        }
      }, item.label)
    }))
  }

  return { StyledSelect, ToggleSwitch, StyledCheckbox, SegmentedControl, updateSlidingHighlight }
}
