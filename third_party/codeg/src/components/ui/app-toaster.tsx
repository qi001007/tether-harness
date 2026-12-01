"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { useTheme } from "next-themes"
import {
  Toaster,
  toast,
  useSonner,
  type ToastT,
  type ToasterProps,
} from "sonner"

import {
  acquireNativeSurfaceOcclusion,
  subscribeNativeSurfaceReclaim,
} from "@/lib/browser/native-surface-occlusion"

/** Client-only gate that survives hydration: `false` on the server AND on the
 *  hydration pass, `true` on the first render after it — so the portal below
 *  never makes the two disagree. */
const subscribeNever = () => () => {}
const onClient = () => true
const onServer = () => false

const DEFAULT_FEEDBACK_DURATION_MS = {
  success: 2500,
  info: 3000,
  warning: 6000,
  error: 12000,
} as const
const FEEDBACK_DURATION_VARS = {
  success: "--tether-feedback-success",
  info: "--tether-feedback-info",
  warning: "--tether-feedback-warning",
  error: "--tether-feedback-error",
} as const

type FeedbackTone = keyof typeof DEFAULT_FEEDBACK_DURATION_MS

function feedbackDuration(type: ToastT["type"]) {
  const tone: FeedbackTone =
    type === "success" ||
    type === "info" ||
    type === "warning" ||
    type === "error"
      ? type
      : "info"
  const value = Number.parseFloat(
    window.getComputedStyle(document.documentElement).getPropertyValue(
      FEEDBACK_DURATION_VARS[tone]
    )
  )
  return Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_FEEDBACK_DURATION_MS[tone]
}

/** Sonner owns explicit nonzero durations. Apply the feedback defaults here. */
function ToastFeedback({
  paused,
  toasterId,
}: {
  paused: boolean
  toasterId?: string
}) {
  const { toasts } = useSonner()
  const remainingRef = useRef(new Map<ToastT, number>())

  useEffect(() => {
    const remaining = remainingRef.current
    for (const item of remaining.keys()) {
      if (!toasts.includes(item)) remaining.delete(item)
    }
    if (paused) return

    const activeToasts = new Map(toast.getToasts().map((item) => [item.id, item]))
    const startedAt = Date.now()
    const timers: { item: ToastT; lifetime: number; handle: number }[] = []

    for (const item of toasts) {
      if ((item.toasterId || undefined) !== (toasterId || undefined)) continue
      // Sonner treats zero as an unset duration, so apply zero here as well.
      if (
        item.type === "loading" ||
        (item.duration != null && item.duration !== 0)
      ) {
        continue
      }
      const active = activeToasts.get(item.id)
      if (!active) continue
      const lifetime =
        remaining.get(item) ?? item.duration ?? feedbackDuration(item.type)
      remaining.set(item, lifetime)

      const handle = window.setTimeout(() => {
        // The store changes synchronously. Its React subscribers catch up later.
        if (!toast.getToasts().includes(active)) return
        toast.dismiss(item.id)
        item.onAutoClose?.(item)
      }, lifetime)
      timers.push({ item, lifetime, handle })
    }
    return () => {
      const elapsed = Date.now() - startedAt
      for (const { item, lifetime, handle } of timers) {
        window.clearTimeout(handle)
        remaining.set(item, Math.max(0, lifetime - elapsed))
      }
    }
  }, [toasts, paused, toasterId])

  return null
}

/**
 * Longest a run of toasts may keep a page down.
 *
 * Every toast this app raises is bounded by the shared feedback timings (the
 * longest is 12 s), so this is not a reading budget — it is the stop on a toast
 * that never leaves: one raised with an infinite duration, or one whose
 * dismissal was lost. The page comes back; the toast stays, hidden behind it,
 * as it was before any of this.
 */
const MAX_HOLD_MS = 20_000

/**
 * While a toast is on screen, hold the native browser surfaces down.
 *
 * A child webview paints above every DOM element of the window (see
 * `native-surface-occlusion`), so a toast raised while a browser tab is open
 * is not "behind" the page in any way a z-index could fix — it is simply not
 * on screen. The lease is a PASSIVE one: the hosts leave the page's last frame
 * in place, keep the keyboard where it was, refuse to blank a pane that has no
 * frame to leave, and give the page straight back when the user reaches for it
 * — which is what the reclaim below answers, by taking the toasts away.
 *
 * Costs nothing where there is no surface to hold down (every other window,
 * and the workspace whenever no browser tab is showing): the store has no
 * subscribers and the lease is a counter bump.
 */
function ToastOcclusion() {
  const { toasts } = useSonner()
  const showing = toasts.length > 0

  useEffect(() => {
    if (!showing) return
    // One lease and one timer per RUN of toasts, not per toast: the effect
    // only re-runs when the screen goes empty, so toasts arriving back to
    // back hold the page down once instead of flickering it in between.
    const release = acquireNativeSurfaceOcclusion("toast", { passive: true })
    const timer = window.setTimeout(release, MAX_HOLD_MS)
    const unsubscribe = subscribeNativeSurfaceReclaim(() => toast.dismiss())
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
      release()
    }
  }, [showing])

  return null
}

const TOAST_LIST = "[data-sonner-toaster]"

/** True while the page is hidden (backgrounded tab/window). */
function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange)
  return () => document.removeEventListener("visibilitychange", onChange)
}
const getDocumentHidden = () => document.hidden
const getDocumentHiddenOnServer = () => false

function setSonnerFocusPause(list: Element | null | undefined, paused: boolean) {
  // Sonner pauses explicit timers using the expanded state of its list.
  list?.dispatchEvent(
    new MouseEvent(paused ? "mousemove" : "mouseout", { bubbles: true })
  )
}

export function AppToaster(props: ToasterProps) {
  const { resolvedTheme } = useTheme()
  const theme = props.theme ?? (resolvedTheme === "dark" ? "dark" : "light")
  const mounted = useSyncExternalStore(subscribeNever, onClient, onServer)
  // A backgrounded page must not burn a toast's lifetime while nobody can see
  // it, so being hidden pauses the countdown alongside hover/focus.
  const hidden = useSyncExternalStore(
    subscribeVisibility,
    getDocumentHidden,
    getDocumentHiddenOnServer
  )
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const focusedTarget = useRef<Element | null>(null)
  const portalRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!focused || !portalRef.current) return
    const portal = portalRef.current
    // Removing the focused toast can skip the browser's blur event.
    const observer = new MutationObserver(() => {
      const target = focusedTarget.current
      if (!target) return
      const closing = target.closest("[data-sonner-toast][data-removed='true']")
      if (portal.contains(target) && !closing) return
      focusedTarget.current = null
      setFocused(false)
      if (!hovered) setSonnerFocusPause(portal.querySelector(TOAST_LIST), false)
    })
    observer.observe(portal, {
      attributeFilter: ["data-removed"],
      childList: true,
      subtree: true,
    })
    return () => observer.disconnect()
  }, [focused, hovered])

  if (!mounted) return null
  // Portalled to the body, because sonner's z-index is only worth what its
  // stacking context is: the workspace shell's root is `fixed inset-0`, which
  // establishes one, and every dialog portals to the body at z-50 — so a toast
  // raised while a dialog is open (the error that explains why the button did
  // nothing) painted UNDER it. In the body the toaster sits in the root
  // stacking context, above every overlay, wherever it is mounted from.
  return createPortal(
    <div
      ref={portalRef}
      className="contents"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false)
        setSonnerFocusPause(focusedTarget.current?.closest(TOAST_LIST), true)
      }}
      onFocus={(event) => {
        const list = event.target.closest(TOAST_LIST)
        if (!list) return
        focusedTarget.current = event.target
        setFocused(true)
        setSonnerFocusPause(list, true)
      }}
      onBlur={(event) => {
        const nextList =
          event.relatedTarget instanceof Element
            ? event.relatedTarget.closest(TOAST_LIST)
            : null
        if (nextList && event.currentTarget.contains(nextList)) return
        focusedTarget.current = null
        setFocused(false)
        if (!hovered) setSonnerFocusPause(event.target.closest(TOAST_LIST), false)
      }}
    >
      <Toaster
        {...props}
        position={props.position ?? "bottom-right"}
        duration={Infinity}
        toastOptions={{ ...props.toastOptions, duration: Infinity }}
        theme={theme}
      />
      <ToastFeedback paused={hovered || focused || hidden} toasterId={props.id} />
      {/* Its own component so the toast list it watches re-renders nothing
          but itself. */}
      <ToastOcclusion />
    </div>,
    document.body
  )
}
