"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { Copy, ExternalLink, Loader2, RotateCw } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"

import { useOptionalWorkspaceActions, type BrowserWorkspaceTab } from "@/contexts/workspace-context"
import { useOverlayHostHidden } from "@/components/ui/overlay-host-hidden"
import {
  bridgeClose,
  bridgeEntryUrl,
  bridgeOpen,
  bridgeOrigin,
  fragmentOf,
  isBridgeableUrl,
  probeBridge,
  type BridgeGrant,
} from "@/lib/browser/browser-bridge"
import { isBlankPageUrl, isLoopbackOrPrivateHost } from "@/lib/browser/browser-url"
import { browserTabBackendId } from "@/lib/file-tab-id"
import { openExternalTab } from "@/lib/link-open"
import { copyTextToClipboard, randomUUID } from "@/lib/utils"

import { BrowserDeviceMenu } from "./browser-device-menu"
import { useBrowserTabCustomSize } from "./browser-device-size"
import { BrowserDeviceStage } from "./browser-device-stage"
// The desktop toolbar's own button shape: this row stands in the same place,
// under the same tab strip.
import { ICON_BTN } from "./browser-toolbar-buttons"
import { normalizeTypedAddress } from "./browser-toolbar"

type BrowserSurfaceRect = {
  x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number
}
type BrowserSurfaceMessage =
  | { id: string; url: string; revision: number; rect: BrowserSurfaceRect }
  | { id: string; closed: true }
type TetherBrowserSurface = {
  show(message: BrowserSurfaceMessage): void
  hide(id: string): void
  openExternal?(url: string): void
}
declare global {
  interface Window {
    __tetherBrowserSurface?: TetherBrowserSurface
  }
}

function PublicBrowserSurface({ bridge, id, url, revision }: {
  bridge: TetherBrowserSurface
  id: string
  url: string
  revision: number
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const hidden = useOverlayHostHidden()
  useEffect(() => {
    const element = anchor.current
    if (hidden || !element) return
    let frame = 0
    let lastRect: BrowserSurfaceRect | null = null
    const update = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const { x, y, width, height } = element.getBoundingClientRect()
        if (!width || !height) {
          if (lastRect) bridge.hide(id)
          lastRect = null
          return
        }
        const rect = {
          x: Math.round(x), y: Math.round(y),
          width: Math.round(width), height: Math.round(height),
          viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
        }
        if (lastRect && Object.keys(rect).every((key) => {
          const field = key as keyof BrowserSurfaceRect
          return rect[field] === lastRect?.[field]
        })) return
        lastRect = rect
        bridge.show({ id, url, revision, rect })
      })
    }
    const onTransitionEnd = (event: TransitionEvent) => {
      // ResizeObserver doesn't see a pure x-offset change. Recheck at the
      // end of a sidebar push, including when an in-flight push reverses.
      if (event.propertyName === "flex-basis") update()
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    observer.observe(document.documentElement)
    window.addEventListener("resize", update)
    document.addEventListener("transitionend", onTransitionEnd)
    update()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener("resize", update)
      document.removeEventListener("transitionend", onTransitionEnd)
      if (lastRect) bridge.hide(id)
    }
  }, [bridge, hidden, id, revision, url])
  return <div ref={anchor} className="absolute inset-0" />
}

/** The frame keeps its origin (this target's own, shared with nothing) and
 *  never navigates the workbench. */
export const BRIDGE_FRAME_SANDBOX =
  "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"

type Phase =
  | { kind: "opening" }
  | { kind: "ready"; grant: BridgeGrant; src: string }
  | { kind: "unreachable"; grant: BridgeGrant; origin: string; src: string }
  | { kind: "error"; message: string }

function messageOf(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === "string" && message) return message
  }
  return String(error)
}

function parseAddress(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/**
 * The web-mode body of a browser tab: a dev server on the codeg host shown
 * through the port bridge in an iframe. Each attempt (a mount, a reload, a
 * new address) takes a fresh grant under a hold id of its own and releases
 * exactly that hold when it is over — after the open has settled, so an
 * unmount during the round trip cannot leave a hold behind or take a later
 * attempt's away. The bridge origin is probed from this browser before the
 * frame shows, so one it cannot reach is explained instead of left blank.
 * "Open in a new tab" stays available throughout: whatever the frame cannot
 * show, a top-level tab on the same bridge origin can.
 */
export function BrowserBridgeView({ tab }: { tab: BrowserWorkspaceTab }) {
  const t = useTranslations("Browser.bridge")
  const toolbar = useTranslations("Browser.toolbar")
  const zh = useLocale().startsWith("zh")
  const setWebBrowserTabUrl = useOptionalWorkspaceActions()?.setWebBrowserTabUrl
  const url = tab.browser.initialUrl
  const tabId = browserTabBackendId(tab.id) ?? tab.id
  const blank = isBlankPageUrl(url)
  const bridgeable = isBridgeableUrl(url)
  const parsed = !blank && !bridgeable ? parseAddress(url) : null
  const publicPage = parsed && /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password &&
    parsed.hostname.includes(".") && !isLoopbackOrPrivateHost(parsed.hostname)
  const [nativeSurface, setNativeSurface] = useState<TetherBrowserSurface>()
  const [typed, setTyped] = useState<{ address: string; text: string }>()
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { setNativeSurface(window.__tetherBrowserSurface) }, [])
  const setCustomSize = useBrowserTabCustomSize(tab.id)
  const [attempt, setAttempt] = useState(0)
  // The outcome is stamped with the attempt it belongs to; a new attempt
  // (a reload, another address) reads as "opening" until its own outcome
  // lands, without a synchronous reset in the effect.
  const [outcome, setOutcome] = useState<{
    attempt: number
    url: string
    phase: Phase
  } | null>(null)
  const phase: Phase =
    outcome && outcome.attempt === attempt && outcome.url === url
      ? outcome.phase
      : { kind: "opening" }

  useEffect(() => {
    if (!bridgeable) return
    let cancelled = false
    const settle = (phase: Phase) => {
      if (!cancelled) setOutcome({ attempt, url, phase })
    }
    // `randomUUID` from utils: `crypto.randomUUID` is missing in a
    // non-secure context, which is where web mode over a LAN address runs.
    const holdId = `${tabId}:${randomUUID()}`
    const opening = bridgeOpen(url, holdId)
    void (async () => {
      let grant: BridgeGrant
      try {
        grant = await opening
      } catch (error) {
        settle({ kind: "error", message: messageOf(error) })
        return
      }
      const page = window.location
      const origin = bridgeOrigin(grant, page)
      const src = bridgeEntryUrl(grant, page, fragmentOf(url))
      const reachable = await probeBridge(origin)
      settle(
        reachable
          ? { kind: "ready", grant, src }
          : { kind: "unreachable", grant, origin, src }
      )
    })()
    return () => {
      cancelled = true
      // Release this attempt's hold once its open has settled — on
      // rejection too: a lost response or a timeout does not say whether
      // the server recorded the hold, and releasing an unknown id is a
      // no-op there. The listener closes a minute later unless another
      // tab uses it; coming back mints a new grant and reloads.
      const release = () => bridgeClose(holdId).catch(() => {})
      void opening.then(release, release)
    }
  }, [url, tabId, attempt, bridgeable])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = typed?.address === url ? typed.text : blank ? "" : url
    if (!text.trim()) return
    const next = normalizeTypedAddress(text)
    const address = next ? new URL(next) : null
    if (!address || address.username || address.password) {
      toast.error(toolbar("invalidUrl"))
      return
    }
    if (next === url) setAttempt((n) => n + 1)
    else if (next) setWebBrowserTabUrl?.(tab.id, next)
    setEditing(false)
    inputRef.current?.blur()
  }

  const src =
    bridgeable && (phase.kind === "ready" || phase.kind === "unreachable") ? phase.src
      : publicPage ? url : null

  const copyAddress = async () => {
    const ok = await copyTextToClipboard(url)
    if (ok) toast.success(t("copied"))
  }
  const openExternal = (address: string) => {
    if (nativeSurface?.openExternal) nativeSurface.openExternal(address)
    else openExternalTab(address)
  }

  return (
    // Marked for the device menu, as the desktop view is.
    <div data-browser-tab-view="" className="flex h-full min-h-0 flex-col">
      {/* Same shape as the desktop toolbar's row, and for the same reason:
          a browser tab has no title header above it, so this is the file
          column's top row (see `file-workspace-header.tsx`). */}
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border/50 px-2 text-xs">
        <form onSubmit={submit} className="min-w-0 flex-1">
          <input ref={inputRef} value={editing && typed?.address === url ? typed.text : blank ? "" : url}
            onChange={(event) => setTyped({ address: url, text: event.target.value })}
            onFocus={(event) => {
              setTyped({ address: url, text: blank ? "" : url })
              setEditing(true)
              event.currentTarget.select()
            }}
            onBlur={() => setEditing(false)}
            autoFocus={blank}
            spellCheck={false}
            autoComplete="off"
            placeholder={toolbar("addressPlaceholder")}
            aria-label={toolbar("addressPlaceholder")}
            className="h-7 w-full min-w-0 rounded-md bg-muted/40 px-2 outline-none focus:ring-1 focus:ring-ring"
          />
        </form>
        {bridgeable && <BrowserDeviceMenu tab={tab} />}
        <button
          type="button"
          className={ICON_BTN}
          disabled={blank}
          onClick={() => setAttempt((n) => n + 1)}
          title={t("reload")}
          aria-label={t("reload")}
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          className={ICON_BTN}
          disabled={src === null}
          onClick={() => {
            if (src) openExternal(src)
          }}
          title={t("openExternal")}
          aria-label={t("openExternal")}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          className={ICON_BTN}
          disabled={blank}
          onClick={() => void copyAddress()}
          title={t("copyAddress")}
          aria-label={t("copyAddress")}
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {publicPage && nativeSurface && (
          <PublicBrowserSurface bridge={nativeSurface} id={tabId} url={url} revision={attempt} />
        )}
        {!blank && !bridgeable && (!publicPage || !nativeSurface) && (
          <Notice title={publicPage
            ? (zh ? "请在系统浏览器打开" : "Open in your browser")
            : (zh ? "目标地址无法预览" : "Address unavailable")}
            body={publicPage
              ? (zh ? "网页版支持预览目标设备的 localhost 服务。" : "The web app previews localhost services on the target device.")
              : (zh ? "请使用目标设备的 HTTP localhost 地址。" : "Use an HTTP localhost address on the target device.")} />
        )}
        {bridgeable && phase.kind === "opening" ? (
          <div
            role="status"
            className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("opening")}
          </div>
        ) : null}
        {bridgeable && phase.kind === "ready" ? (
          <BrowserDeviceStage
            device={tab.browser.device ?? "desktop"}
            onCustomSize={setCustomSize}
            // Scaled by a transform, which goes as small as it has to: the
            // page is at the device's own size however small the frame.
            minZoom={0}
          >
            {({ viewport, frame }) => (
              <iframe
                key={phase.src}
                title={t("frameTitle")}
                src={phase.src}
                sandbox={BRIDGE_FRAME_SANDBOX}
                referrerPolicy="no-referrer"
                className="absolute top-0 left-0 h-full w-full border-0 bg-white"
                // A device's page is laid out in the device's viewport — a
                // frame element's own size — and shrunk whole to the frame
                // around it: a transform scales what is drawn, not the
                // viewport the document inside sees.
                style={
                  viewport && frame
                    ? {
                        width: viewport.width,
                        height: viewport.height,
                        transform: `scale(${frame.width / viewport.width}, ${frame.height / viewport.height})`,
                        transformOrigin: "0 0",
                      }
                    : undefined
                }
              />
            )}
          </BrowserDeviceStage>
        ) : null}
        {bridgeable && phase.kind === "unreachable" ? (
          <Notice
            title={t("unreachableTitle")}
            // Two ways of reaching the bridge, two things to check: a port
            // the deployment has to publish, or a hostname its DNS and its
            // proxy have to carry.
            body={t(
              phase.grant.bridgeHost
                ? "unreachableHostHint"
                : "unreachableHint",
              { origin: phase.origin }
            )}
            action={{
              label: t("openExternal"),
              onClick: () => openExternal(phase.src),
            }}
          />
        ) : null}
        {bridgeable && phase.kind === "error" ? (
          <Notice title={t("errorTitle")} body={phase.message} />
        ) : null}
      </div>
    </div>
  )
}

function Notice({
  title,
  body,
  action,
}: {
  title: string
  body: string
  action?: { label: string; onClick: () => void }
}) {
  return (
    <div
      role="status"
      className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="max-w-md text-xs text-muted-foreground">{body}</p>
      {action ? (
        <button
          type="button"
          className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-foreground hover:bg-primary/8"
          onClick={action.onClick}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {action.label}
        </button>
      ) : null}
    </div>
  )
}
