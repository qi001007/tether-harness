import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { herdrCall, isHerdrConnectionError, setHostHerdrTheme, trackHerdrThemeSession } from "./herdr"

const { call, error, dismiss } = vi.hoisted(() => ({
  call: vi.fn(), error: vi.fn(), dismiss: vi.fn(),
}))
vi.mock("sonner", () => ({ toast: { error, dismiss } }))

const launch = { cwd: "/fixture", herdr_agent_type: "codex" }
const capabilities = { action: "poll", args: { capabilities: true } }
type Request = { id: string; action: string; args: Record<string, unknown> }

beforeEach(() => {
  const listeners = new Set<(reply: unknown) => void>()
  vi.stubGlobal("__tetherHerdrBridge", {
    async send(request: Request) {
      try {
        const data = await call(request)
        for (const listener of listeners) listener({ id: request.id, ok: true, data })
      } catch (error) {
        for (const listener of listeners) listener({ id: request.id, ok: false, error })
      }
    },
    onReply(listener: (reply: unknown) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
})

afterEach(async () => {
  call.mockResolvedValue({})
  for (const id of ["modern", "legacy", "restored"]) {
    await herdrCall("stop", { session_id: id })
  }
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

describe("Herdr native themes", () => {
  it("starts with the preference and applies later changes to the original session", async () => {
    setHostHerdrTheme("nord")
    call.mockResolvedValueOnce({ herdr_theme_reload: 1, herdr_native_agent_start: 1 })
      .mockResolvedValueOnce({ session_id: "modern", herdr_theme: "nord" })
    await herdrCall("start", launch)
    expect(call).toHaveBeenNthCalledWith(1, { id: expect.any(String), ...capabilities })
    expect(call).toHaveBeenNthCalledWith(2, {
      id: expect.any(String), action: "start", args: { ...launch, herdr_theme: "nord" },
    })
    dismiss.mockClear()

    call.mockResolvedValueOnce({ herdr_theme_reload: 1 })
      .mockResolvedValueOnce({ session_id: "modern", herdr_theme: "dracula" })
    setHostHerdrTheme("dracula")
    await vi.waitFor(() => expect(dismiss).toHaveBeenCalledWith("herdr-theme-modern"))
    expect(call).toHaveBeenLastCalledWith({
      id: expect.any(String), action: "theme", args: { session_id: "modern", herdr_theme: "dracula" },
    })
    expect(error).not.toHaveBeenCalled()
  })

  it("starts when native agent launch is supported and reports the unavailable theme", async () => {
    setHostHerdrTheme("tokyo-night-day")
    call.mockResolvedValue({ herdr_pending_panes: 1, herdr_native_agent_start: 1 })
      .mockResolvedValueOnce({ herdr_pending_panes: 1, herdr_native_agent_start: 1 })
      .mockResolvedValueOnce({ session_id: "legacy" })
    await herdrCall("start", launch)
    expect(call).toHaveBeenNthCalledWith(2, {
      id: expect.any(String), action: "start", args: launch,
    })
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(
      expect.stringContaining("目标 Node 暂不支持"), { id: "herdr-theme-legacy" },
    ))
    expect(call.mock.calls.some(([request]) => request.action === "theme")).toBe(false)
  })

  it("reports a reload response without a matching receipt", async () => {
    setHostHerdrTheme("rose-pine")
    call.mockResolvedValueOnce({ herdr_theme_reload: 1 }).mockResolvedValueOnce({})
    trackHerdrThemeSession("restored")
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(
      expect.stringContaining("未确认已应用主题"), { id: "herdr-theme-restored" },
    ))
    expect(dismiss).not.toHaveBeenCalled()
  })

  it.each([0, undefined])("requires native agent start support for typed starts (%s)", async (support) => {
    call.mockResolvedValueOnce({ herdr_native_agent_start: support })
    await expect(herdrCall("start", launch)).rejects.toMatchObject({ code: "upgrade_required" })
    expect(call).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), ...capabilities })
  })
})

describe("Herdr host replies", () => {
  it("keeps the error code and status from the webview bridge", async () => {
    const failure = { code: "network_error", message: "mesh timeout", status: 504 }
    call.mockRejectedValueOnce(failure)
    await expect(herdrCall("poll", { session_id: "restored" })).rejects.toEqual(failure)
    expect(isHerdrConnectionError(failure)).toBe(true)
  })

  it("matches the iframe reply by parent window, origin, and request id", async () => {
    const preload = window.__tetherHerdrBridge
    const parent = { postMessage: vi.fn() }
    const origin = "https://controller.test"
    const parentProperty = Object.getOwnPropertyDescriptor(window, "parent")!
    const ancestorOrigins = Object.getOwnPropertyDescriptor(window.location, "ancestorOrigins")
    Object.defineProperty(window, "parent", { configurable: true, value: parent })
    Object.defineProperty(window.location, "ancestorOrigins", { configurable: true, value: [origin] })
    vi.stubGlobal("__tetherHerdrBridge", undefined)
    try {
      const result = herdrCall("poll", { session_id: "restored" })
      const request = parent.postMessage.mock.calls[0][0]
      expect(request).toEqual({ type: "tether:herdr-terminal", id: expect.any(String), action: "poll",
        args: { session_id: "restored" } })
      expect(parent.postMessage).toHaveBeenCalledWith(request, origin)
      const reply = { type: "tether:herdr-terminal-reply", id: request.id, ok: true, data: "unexpected" }
      const deliver = (data: unknown, source: unknown, eventOrigin: string) => window.dispatchEvent(
        Object.assign(new Event("message"), { data, source, origin: eventOrigin })
      )
      deliver(reply, window, origin)
      deliver(reply, parent, "https://other.test")
      deliver({ ...reply, id: "old" }, parent, origin)
      deliver({ ...reply, data: "expected" }, parent, origin)
      await expect(result).resolves.toBe("expected")
    } finally {
      vi.stubGlobal("__tetherHerdrBridge", preload)
      Object.defineProperty(window, "parent", parentProperty)
      if (ancestorOrigins) Object.defineProperty(window.location, "ancestorOrigins", ancestorOrigins)
      else Reflect.deleteProperty(window.location, "ancestorOrigins")
      window.sessionStorage.removeItem("tether_embedded_host")
    }
  })

  it("rejects immediately in standalone CodeG and times out a silent bridge", async () => {
    const preload = window.__tetherHerdrBridge
    vi.stubGlobal("__tetherHerdrBridge", undefined)
    await expect(herdrCall("poll", {})).rejects.toMatchObject({ code: "network_error" })
    const unsubscribe = vi.fn()
    vi.stubGlobal("__tetherHerdrBridge", { send: vi.fn(), onReply: () => unsubscribe })
    vi.useFakeTimers()
    try {
      const timedOut = expect(herdrCall("poll", {})).rejects.toThrow("Request timed out")
      await vi.advanceTimersByTimeAsync(30_000)
      await timedOut
      expect(unsubscribe).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      vi.stubGlobal("__tetherHerdrBridge", preload)
    }
  })
})
