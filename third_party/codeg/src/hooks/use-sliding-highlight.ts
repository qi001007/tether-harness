"use client"

import { useLayoutEffect, type RefObject } from "react"

const DEFAULT_ACTIVE_SELECTOR =
  '[aria-current="page"], [aria-selected="true"], [data-active="true"]'

/**
 * Keeps a single `.tether-sliding-indicator` backdrop pill aligned to the
 * active element inside `containerRef` using `translate3d` transitions with
 * zero jump on initial mount.
 */
export function useSlidingHighlight(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string | number | null | undefined,
  activeSelector: string = DEFAULT_ACTIVE_SELECTOR
) {
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || typeof container.getBoundingClientRect !== "function") {
      return
    }

    const sync = () => {
      let indicator: HTMLElement | null = null
      for (const child of Array.from(container.children)) {
        if (child instanceof HTMLElement && child.classList.contains("tether-sliding-indicator")) {
          indicator = child
          break
        }
      }
      if (!indicator) {
        indicator = container.ownerDocument.createElement("div")
        indicator.className = "tether-sliding-indicator"
        indicator.setAttribute("aria-hidden", "true")
        container.prepend(indicator)
      }

      const activeEl = container.querySelector<HTMLElement>(activeSelector)
      if (!activeEl) {
        indicator.style.opacity = "0"
        return
      }

      const cRect = container.getBoundingClientRect()
      const aRect = activeEl.getBoundingClientRect()
      const x = Math.round((aRect.left - cRect.left + container.scrollLeft - container.clientLeft) * 10) / 10
      const y = Math.round((aRect.top - cRect.top + container.scrollTop - container.clientTop) * 10) / 10
      const width = Math.round(aRect.width * 10) / 10
      const height = Math.round(aRect.height * 10) / 10
      if (width <= 0 || height <= 0) {
        indicator.style.opacity = "0"
        return
      }

      const isFirst = indicator.dataset.ready !== "1"
      if (isFirst) {
        indicator.style.transition = "none"
      }
      indicator.style.width = `${width}px`
      indicator.style.height = `${height}px`
      indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`
      indicator.style.opacity = "1"
      if (isFirst) {
        void indicator.offsetWidth
        indicator.dataset.ready = "1"
        indicator.style.transition = ""
      }
    }

    sync()

    if (typeof ResizeObserver === "undefined") {
      return
    }
    const observer = new ResizeObserver(() => sync())
    observer.observe(container)
    return () => observer.disconnect()
  }, [activeKey, activeSelector, containerRef])
}
