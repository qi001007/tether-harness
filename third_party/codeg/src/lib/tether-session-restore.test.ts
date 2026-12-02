import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The guest-side half of the session-restore bridge. In jsdom `window.parent`
 * is the window itself, so these exercise the Electron `<webview>` (hash)
 * channel — the one that carries the request id and a closed payload set.
 */

type CapabilityWindow = Window & {
  __tetherHostCapabilities?: { sessionRestoreBridge?: unknown }
}

function setInjectedCapability(value: unknown) {
  const win = window as CapabilityWindow
  win.__tetherHostCapabilities = { sessionRestoreBridge: value }
}

function clearInjectedCapability() {
  delete (window as CapabilityWindow).__tetherHostCapabilities
}

async function loadModule() {
  vi.resetModules()
  return await import("./tether-session-restore")
}

function replyRequest(data: Record<string, unknown>) {
  window.dispatchEvent(
    new MessageEvent("message", { data, source: window })
  )
}

function requestHash() {
  return new URLSearchParams(window.location.hash.slice(1))
}

beforeEach(() => {
  window.sessionStorage.clear()
  clearInjectedCapability()
  window.location.hash = ""
})

describe("tether session restore capability", () => {
  it("stays off outside the embedded host", async () => {
    setInjectedCapability(true)
    const mod = await loadModule()
    // No embedded host marker and no iframe parent: tetherPickMode is "".
    expect(mod.hasTetherSessionRestoreBridge()).toBe(false)
  })

  it("is on when the host injects the flag into the embedded guest", async () => {
    window.sessionStorage.setItem("tether_embedded_host", "1")
    setInjectedCapability(true)
    const mod = await loadModule()
    expect(mod.hasTetherSessionRestoreBridge()).toBe(true)
  })

  it("accepts the capability from a same-window host message", async () => {
    window.sessionStorage.setItem("tether_embedded_host", "1")
    const mod = await loadModule()
    expect(mod.hasTetherSessionRestoreBridge()).toBe(false)
    replyRequest({
      type: "tether:host-capabilities",
      sessionRestoreBridge: true,
    })
    expect(mod.hasTetherSessionRestoreBridge()).toBe(true)
  })
})

describe("restoreTetherLinkedSessions", () => {
  it("sends a closed payload and sanitizes the host answer", async () => {
    window.sessionStorage.setItem("tether_embedded_host", "1")
    const mod = await loadModule()
    const pending = mod.restoreTetherLinkedSessions(["a", "b", "b", "  "])

    const params = requestHash()
    expect(params.get("tether_action")).toBe("session_restore")
    const id = params.get("request_id") || ""
    expect(JSON.parse(params.get("payload") || "{}")).toEqual({
      sessionIds: ["a", "b"],
    })

    replyRequest({
      type: "tether:session-restore-result",
      id,
      ok: true,
      restored: [
        { externalId: "a", folderId: 5, path: "/work/app" },
        { externalId: "a", folderId: 5, path: "/work/app" },
        { externalId: "", folderId: 1, path: "/ignored" },
        { externalId: "c", folderId: "7", path: " /work/lib " },
      ],
    })

    await expect(pending).resolves.toEqual({
      status: "restored",
      restored: [
        { externalId: "a", folderId: 5, path: "/work/app" },
        { externalId: "c", folderId: 7, path: "/work/lib" },
      ],
    })
  })

  it("reports an unknown operation so the caller can fall back", async () => {
    window.sessionStorage.setItem("tether_embedded_host", "1")
    const mod = await loadModule()
    const pending = mod.restoreTetherLinkedSessions(["a"])
    const id = requestHash().get("request_id") || ""
    replyRequest({
      type: "tether:session-restore-result",
      id,
      ok: false,
      error: { code: "unsupported" },
    })
    await expect(pending).resolves.toEqual({ status: "unsupported" })
  })

  it("rejects on a real failure instead of pretending nothing happened", async () => {
    window.sessionStorage.setItem("tether_embedded_host", "1")
    const mod = await loadModule()
    const pending = mod.restoreTetherLinkedSessions(["a"])
    const id = requestHash().get("request_id") || ""
    replyRequest({
      type: "tether:session-restore-result",
      id,
      ok: false,
      error: { code: "failed", message: "device busy" },
    })
    await expect(pending).rejects.toThrow(/device busy/)
  })

  it("ignores a reply that did not come from the host window", async () => {
    window.sessionStorage.setItem("tether_embedded_host", "1")
    const mod = await loadModule()
    const pending = mod.restoreTetherLinkedSessions(["a"])
    const id = requestHash().get("request_id") || ""
    const other = new MessageEvent("message", {
      data: {
        type: "tether:session-restore-result",
        id,
        ok: false,
        error: { code: "failed", message: "spoofed" },
      },
      source: null,
    })
    window.dispatchEvent(other)
    replyRequest({
      type: "tether:session-restore-result",
      id,
      ok: true,
      restored: [],
    })
    await expect(pending).resolves.toEqual({
      status: "restored",
      restored: [],
    })
  })
})