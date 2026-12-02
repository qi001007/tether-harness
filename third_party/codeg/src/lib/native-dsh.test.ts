import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Guest-side half of the native DeepSeek bridge. The host owns the node
 * token/base; the guest can only name one of the six bounded commands, and
 * prompt text must travel through the bridge payload (never a URL/hash).
 */

const transport = vi.hoisted(() => ({
  calls: [] as { command: string; args: Record<string, unknown> }[],
}))
vi.mock("@/lib/transport", () => ({
  getTransport: () => ({
    call: (command: string, args: Record<string, unknown>) => {
      transport.calls.push({ command, args })
      return Promise.resolve({ viaTransport: true })
    },
  }),
  isDesktop: () => false,
  isRemoteDesktopMode: () => false,
}))
const pick = vi.hoisted(() => ({ mode: "" as "" | "iframe" | "hash" }))
vi.mock("@/lib/tether-folder-pick", () => ({
  tetherPickMode: () => pick.mode,
}))
vi.mock("sonner", () => {
  const toast = Object.assign(vi.fn(), {
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  })
  return { toast }
})

type Request = { id: string; command: string; args: Record<string, unknown> }
type Reply =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string; status: number } }
type ReplyWithId = { id: string } & Reply

function installPreload(handler: (request: Request) => Reply) {
  const listeners = new Set<(reply: ReplyWithId) => void>()
  const sent: Request[] = []
  ;(window as unknown as { __tetherNativeDshBridge?: unknown }).__tetherNativeDshBridge = {
    send: (request: Request) => {
      sent.push(request)
      const reply = handler(request)
      queueMicrotask(() => listeners.forEach((listener) => listener({ id: request.id, ...reply })))
    },
    onReply: (listener: (reply: ReplyWithId) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return { sent }
}

function creation(folderId: number, conversationId: number | null = 7) {
  return {
    session: {
      sessionId: `native-${folderId}`,
      workspaceId: "ws",
      projectPath: `/work/${folderId}`,
      agentPreset: null,
    },
    conversationId,
    warning: null,
  }
}

async function load() {
  vi.resetModules()
  return await import("./native-dsh")
}

beforeEach(() => {
  delete (window as unknown as { __tetherNativeDshBridge?: unknown }).__tetherNativeDshBridge
  transport.calls.length = 0
  pick.mode = ""
  vi.restoreAllMocks()
})

describe("native DeepSeek host bridge", () => {
  it("forks only the selected conversation, project and persisted turn", async () => {
    const { sent } = installPreload(() => ({ ok: true, data: creation(9) }))
    const mod = await load()
    expect(mod.hasNativeDshBridge()).toBe(true)
    await mod.forkNativeDshConversation(7, 3, "turn-1")
    expect(sent).toMatchObject([{ command: "native_dsh_fork", args: {
      conversationId: 7, folderId: 3, turnId: "turn-1",
    } }])
    expect(transport.calls).toEqual([])
  })

  it("routes every command through the preload bridge, never the transport", async () => {
    const { sent } = installPreload((request) =>
      request.command === "native_dsh_create"
        ? { ok: true, data: creation(request.args.folderId as number) }
        : { ok: true, data: {} }
    )
    const mod = await load()

    await mod.createNativeDshConversation(3)
    await mod.readNativeDshHistory(7, 12, true)
    await mod.promptNativeDsh(7, "hello", "req-1")
    await mod.archiveNativeDshConversation(7)
    await mod.readNativeDshSettings(3, 7)
    await mod.selectNativeDshModel(7, { provider: "p", model: "m" })
    await mod.setNativeDshPlan(7, true)
    await mod.nativeDshCapabilities()

    expect(sent.map((item) => item.command)).toEqual([
      "native_dsh_create",
      "native_dsh_history",
      "native_dsh_prompt",
      "native_dsh_archive",
      "native_dsh_settings",
      "native_dsh_settings",
      "native_dsh_settings",
      "native_dsh_capabilities",
    ])
    expect(sent[0].args).toEqual({ folderId: 3 })
    expect(sent[1].args).toEqual({ conversationId: 7, afterSeq: 12, recheckArchive: true })
    expect(sent[2].args).toEqual({ conversationId: 7, text: "hello", requestId: "req-1" })
    expect(sent[3].args).toEqual({ conversationId: 7 })
    expect(sent[4].args).toEqual({ folderId: 3, conversationId: 7 })
    expect(sent[5].args).toEqual({ conversationId: 7, selection: { provider: "p", model: "m" } })
    expect(sent[6].args).toEqual({ conversationId: 7, planActive: true })
    expect(transport.calls).toEqual([])
  })

  it("uses the iframe parent channel when the preload is absent", async () => {
    pick.mode = "iframe"
    const mod = await load()
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => {})

    const pending = mod.nativeDshCapabilities()
    const request = post.mock.calls[0]?.[0] as { type: string; id: string; command: string }
    expect(request.type).toBe("tether:native-dsh")
    expect(request.command).toBe("native_dsh_capabilities")

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "tether:native-dsh-reply", id: request.id, ok: true, data: { nativeSessions: 4 } },
        source: window.parent,
      })
    )
    await expect(pending).resolves.toEqual({ nativeSessions: 4 })
  })

  it("falls back to the in-process transport outside an embedded host", async () => {
    const mod = await load()
    await expect(mod.nativeDshCapabilities()).resolves.toEqual({ viaTransport: true })
    expect(transport.calls).toEqual([{ command: "native_dsh_capabilities", args: {} }])
  })

  it("translates a missing adapter into upgrade_required", async () => {
    installPreload(() => ({
      ok: false,
      error: { code: "not_implemented", message: "unknown command", status: 0 },
    }))
    const mod = await load()
    await expect(mod.nativeDshCapabilities()).rejects.toMatchObject({ code: "upgrade_required" })
  })

  it("keeps every other host error unchanged", async () => {
    installPreload(() => ({
      ok: false,
      error: { code: "session/not-found", message: "gone", status: 404 },
    }))
    const mod = await load()
    await expect(mod.readNativeDshHistory(7, 0)).rejects.toMatchObject({ code: "session/not-found" })
  })
})

describe("createNativeDshDraftOnce", () => {
  it("creates once per tab/project across concurrent StrictMode-style calls", async () => {
    const { sent } = installPreload((request) => ({
      ok: true,
      data: creation(request.args.folderId as number),
    }))
    const mod = await load()

    const [first, second] = await Promise.all([
      mod.createNativeDshDraftOnce("tab-a", 4),
      mod.createNativeDshDraftOnce("tab-a", 4),
    ])

    expect(first).toBe(second)
    expect(sent).toHaveLength(1)
    expect(sent[0].args).toEqual({ folderId: 4 })
  })

  it("keys separate projects apart and evicts a failed create for retry", async () => {
    let fail = true
    const { sent } = installPreload((request) => {
      if (request.command !== "native_dsh_create") return { ok: true, data: {} }
      if (fail) return { ok: false, error: { code: "network_error", message: "boom", status: 0 } }
      return { ok: true, data: creation(request.args.folderId as number) }
    })
    const mod = await load()

    await expect(mod.createNativeDshDraftOnce("tab-b", 1)).rejects.toMatchObject({ code: "network_error" })
    await Promise.resolve()
    fail = false
    await expect(mod.createNativeDshDraftOnce("tab-b", 1)).resolves.toMatchObject({ conversationId: 7 })
    await expect(mod.createNativeDshDraftOnce("tab-b", 2)).resolves.toMatchObject({ conversationId: 7 })

    expect(sent.map((item) => item.args)).toEqual([
      { folderId: 1 },
      { folderId: 1 },
      { folderId: 2 },
    ])
  })
})

describe("native helpers", () => {
  it("recognizes native DeepSeek conversations only", async () => {
    const mod = await load()
    expect(mod.isNativeDshConversation({ agent_type: "deepseek", source: "dsh-native" })).toBe(true)
    expect(mod.isNativeDshConversation({ agent_type: "deepseek", source: "dsh-native-unassigned" })).toBe(true)
    expect(mod.isNativeDshConversation({ agent_type: "deepseek", source: "codeg" })).toBe(false)
    expect(mod.isNativeDshConversation({ agent_type: "codex", source: "dsh-native" })).toBe(false)
  })

  it("accepts only plain-text prompts", async () => {
    const mod = await load()
    expect(mod.nativeDshPromptText({ displayText: "", blocks: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } as never)).toBe("a\nb")
    expect(mod.nativeDshPromptText({ displayText: "", blocks: [{ type: "image" }] } as never)).toBeNull()
  })
})
