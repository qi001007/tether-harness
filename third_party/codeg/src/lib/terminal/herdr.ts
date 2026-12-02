import { useEffect, useState } from "react"
import { toast } from "sonner"
import { extractAppCommandError, toErrorMessage } from "@/lib/app-error"
import { createWriteQueue } from "@/lib/terminal/write-queue"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import { getTransport } from "@/lib/transport"
import type { AgentType } from "@/lib/types"
import { randomUUID } from "@/lib/utils"

export interface HerdrPendingPane {
  pane_id: string
  tab_id: string
}

export interface HerdrPoll {
  data: string
  next: number
  total: number
  reset: boolean
  closed: boolean
  exit_code: number | null
  pending_panes?: HerdrPendingPane[]
}

export type HerdrTerminalStatus = "connecting" | "ready" | "disconnected" | "closed" | "stopping"

type HerdrThemeSession = {
  applied?: string
  pending: Promise<void>
}

type HerdrAction = "start" | "poll" | "write" | "resize" | "theme" | "stop" | "project_index"
type HerdrRequest = { id: string; action: HerdrAction; args: Record<string, unknown> }
type HerdrReply = { id: string } & (
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string; status: number } }
)
type HerdrBridge = {
  send: (request: HerdrRequest) => void
  onReply: (listener: (reply: HerdrReply) => void) => () => void
}
declare global {
  interface Window {
    __tetherHerdrBridge?: HerdrBridge
  }
}
type HerdrCapabilities = {
  herdr_installed?: boolean
  herdr_pending_panes?: number
  herdr_empty_workspace?: number
  herdr_theme_reload?: number
  herdr_native_agent_start?: number
  herdr_work_mode_agents?: string[]
}

const themeSessions = new Map<string, HerdrThemeSession>()
let hostHerdrTheme: string | undefined

function iframeHerdrBridge(): HerdrBridge | undefined {
  if (tetherPickMode() !== "iframe") return
  const parent = window.parent
  let origin = window.location.ancestorOrigins?.[0]
  if (!origin && document.referrer) {
    const referrerOrigin = new URL(document.referrer).origin
    // After token bootstrap the referrer can be the previous CodeG document.
    if (referrerOrigin !== window.location.origin && referrerOrigin !== "null") origin = referrerOrigin
  }
  return {
    send: (request) => parent.postMessage({ type: "tether:herdr-terminal", ...request }, origin || "*"),
    onReply: (listener) => {
      const receive = (event: MessageEvent) => {
        if (event.source === parent && (!origin || event.origin === origin)
          && event.data?.type === "tether:herdr-terminal-reply") listener(event.data)
      }
      window.addEventListener("message", receive)
      return () => window.removeEventListener("message", receive)
    },
  }
}

async function requestHerdr<T>(action: HerdrAction, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  const bridge = typeof window === "undefined" ? undefined : window.__tetherHerdrBridge ?? iframeHerdrBridge()
  if (!bridge) throw { code: "network_error", message: "Herdr connection unavailable", status: 0 }
  const id = randomUUID()
  return new Promise<T>((resolve, reject) => {
    let unsubscribe: (() => void) | undefined
    const cleanup = () => {
      clearTimeout(timeout)
      unsubscribe?.()
      signal?.removeEventListener("abort", cancel)
    }
    const cancel = () => {
      cleanup()
      reject(signal?.reason)
    }
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error("Request timed out"))
    }, 30_000)
    try {
      signal?.addEventListener("abort", cancel, { once: true })
      unsubscribe = bridge.onReply((reply) => {
        if (reply?.id !== id) return
        cleanup()
        if (reply.ok) resolve(reply.data as T)
        else reject(reply.error)
      })
      bridge.send({ id, action, args })
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

export interface ProjectTerminalReference {
  terminal_id: string
  folder_id: number
  title: string
  kind: "pty" | "herdr" | "node-pty"
}

export function canSyncProjectTerminals(): boolean {
  return typeof window !== "undefined" &&
    (window.__tetherHerdrBridge != null || tetherPickMode() === "iframe")
}

let projectTerminalIndexSupported: Promise<boolean> | undefined

export async function callProjectTerminalIndex(args:
  | { action: "list" }
  | ({ action: "put" } & ProjectTerminalReference)
  | { action: "remove" | "stop"; terminal_id: string }
) {
  projectTerminalIndexSupported ??= requestHerdr<{ project_terminal_index_bridge?: number }>(
    "poll", { capabilities: true, project_terminal_index: true }
  ).then((capability) => capability.project_terminal_index_bridge === 1).catch((error: unknown) => {
    projectTerminalIndexSupported = undefined
    throw error
  })
  if (!await projectTerminalIndexSupported) {
    throw { code: "upgrade_required", message: "Update Tether to share project terminals." }
  }
  return requestHerdr<{ terminals?: ProjectTerminalReference[] }>("project_index", { ...args })
}

function getHerdrCapabilities() {
  return requestHerdr<HerdrCapabilities>("poll", { capabilities: true })
}

function nodeSupportsHerdrTheme() {
  return getHerdrCapabilities().then((result) => result?.herdr_theme_reload === 1, (error: unknown) => {
    // Older Node consoles treated the capability probe as a session poll.
    if (extractAppCommandError(error)?.message === "Herdr session not found") return false
    throw error
  })
}

function applyHostHerdrTheme(sessionId: string, session: HerdrThemeSession) {
  session.pending = session.pending.then(async () => {
    const theme = hostHerdrTheme
    if (!theme || themeSessions.get(sessionId) !== session) return
    const id = `herdr-theme-${sessionId}`
    if (session.applied === theme) {
      toast.dismiss(id)
      return
    }
    try {
      const supported = await nodeSupportsHerdrTheme()
      if (hostHerdrTheme !== theme || themeSessions.get(sessionId) !== session) return
      if (supported) {
        const result = await requestHerdr<{ herdr_theme?: string; session_id?: string }>(
          "theme", { session_id: sessionId, herdr_theme: theme }
        )
        if (result?.herdr_theme !== theme || result?.session_id !== sessionId) {
          throw new Error("Herdr 未确认已应用主题。")
        }
        session.applied = theme
      }
      if (hostHerdrTheme !== theme || themeSessions.get(sessionId) !== session) return
      if (supported) toast.dismiss(id)
      else toast.error("目标 Node 暂不支持 Herdr 主题设置，请更新目标 Node。", { id })
    } catch (error) {
      if (hostHerdrTheme !== theme || themeSessions.get(sessionId) !== session) return
      const appError = extractAppCommandError(error)
      const unsupported = isMissingHerdrRoute(appError?.message) ||
        /unknown variant .?theme/i.test(toErrorMessage(error)) ||
        ["not_found", "bad_op", "upgrade_required", "not_implemented"].includes(appError?.code ?? "")
      toast.error(unsupported ? "请更新目标 Node 和 CodeG 运行时以使用 Herdr 主题。" : `Herdr 主题应用失败：${herdrError(error)}`,
        { id })
    }
  })
}

export function setHostHerdrTheme(theme: string) {
  // The target Node validates against the native preset list.
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(theme) || theme.length > 32 || hostHerdrTheme === theme) return
  hostHerdrTheme = theme
  themeSessions.forEach((session, id) => applyHostHerdrTheme(id, session))
}

export function trackHerdrThemeSession(sessionId: string, applied?: string) {
  if (themeSessions.has(sessionId)) return
  const session = { applied, pending: Promise.resolve() }
  themeSessions.set(sessionId, session)
  applyHostHerdrTheme(sessionId, session)
}

export async function herdrCall<T>(
  action: "start" | "poll" | "write" | "resize" | "stop",
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T> {
  const newWorkspace = action === "start" && !args.herdr_session_id
  const theme = hostHerdrTheme
  const typedStart = action === "start" && Object.prototype.hasOwnProperty.call(args, "herdr_agent_type")
  let includeTheme = false
  if (typedStart) {
    const capabilities = await getHerdrCapabilities()
    if (capabilities?.herdr_native_agent_start !== 1) {
      throw { code: "upgrade_required", message: "Update the target Node to use Herdr.", status: 0 }
    }
    if (typeof args.herdr_work_mode === "string") {
      if (!Array.isArray(capabilities.herdr_work_mode_agents)) {
        throw { code: "upgrade_required", message: "Update the target Node to use Herdr work modes.", status: 0 }
      }
      if (!capabilities.herdr_work_mode_agents.includes(String(args.herdr_agent_type))) {
        throw new Error("所选 Agent 暂不支持 Herdr 工作模式。")
      }
    }
    includeTheme = newWorkspace && capabilities.herdr_theme_reload === 1
  } else if (newWorkspace && theme) {
    includeTheme = await nodeSupportsHerdrTheme().catch(() => false)
  }
  const result = await requestHerdr<T>(action, includeTheme && theme ? { ...args, herdr_theme: theme } : args, signal)
  if (newWorkspace) {
    const receipt = result as { session_id?: string; herdr_theme?: string }
    if (receipt?.session_id) {
      trackHerdrThemeSession(receipt.session_id, receipt.herdr_theme === theme ? theme : undefined)
    }
  } else if (typeof args.session_id === "string" && (
    (action === "stop" && !args.pane_id) || (action === "poll" && (result as HerdrPoll)?.closed)
  )) {
    if (themeSessions.delete(args.session_id)) toast.dismiss(`herdr-theme-${args.session_id}`)
  }
  return result
}

type HerdrCapability = "checking" | "ready" | "upgrade" | "missing" | "unavailable"
type HerdrAvailability = { status: HerdrCapability; workModeAgents?: string[] }
let capabilityRequest: Promise<HerdrAvailability> | undefined

function probeHerdr(): Promise<HerdrAvailability> {
  if (capabilityRequest) return capabilityRequest
  capabilityRequest = getHerdrCapabilities().then<HerdrAvailability>((result) => {
    if (result?.herdr_installed === false) return { status: "missing" }
    if (result?.herdr_pending_panes !== 1 || result.herdr_empty_workspace !== 1
      || result.herdr_native_agent_start !== 1) {
      return { status: "upgrade" }
    }
    const workModeAgents = Array.isArray(result.herdr_work_mode_agents) ? result.herdr_work_mode_agents : undefined
    return { status: "ready", workModeAgents }
  }).catch((error): HerdrAvailability => {
    const appError = extractAppCommandError(error)
    const needsUpgrade = appError?.code === "not_found" || appError?.code === "upgrade_required" ||
      appError?.code === "not_implemented" || appError?.code === "bad_op" || isMissingHerdrRoute(appError?.message)
    return { status: needsUpgrade ? "upgrade" : "unavailable" }
  }).finally(() => { capabilityRequest = undefined })
  return capabilityRequest
}

export function useHerdrCapability(embedded: boolean): HerdrAvailability {
  const [capability, setCapability] = useState<HerdrAvailability>({ status: "checking" })
  useEffect(() => {
    if (!embedded) return
    let mounted = true
    const transport = getTransport()
    const check = () => {
      void probeHerdr().then((value) => {
        if (mounted) setCapability(value)
      })
    }
    check()
    const unsubscribe = transport.onReady?.(check)
    return () => {
      mounted = false
      unsubscribe?.()
    }
  }, [embedded])
  return capability
}

export function herdrCapabilityMessage(capability: HerdrCapability, zh: boolean): string | undefined {
  if (capability === "upgrade") {
    return zh ? "请更新目标 Node 和 CodeG 运行时" : "Update the target Node and CodeG runtime"
  }
  if (capability === "missing") return zh ? "目标节点未安装 Herdr" : "Herdr is missing on the target Node"
  if (capability === "unavailable") return zh ? "Herdr 通道暂不可用" : "Herdr connection unavailable"
}

// The interactive CLI types accepted by CodeG's existing Herdr prepare route.
const INTERACTIVE_AGENTS = new Set<AgentType>([
  "codex", "claude_code", "gemini", "kimi_code", "open_code", "cursor", "qoder",
])

export function supportsHerdrAgent(agentType: AgentType): boolean {
  return INTERACTIVE_AGENTS.has(agentType)
}

export function herdrError(error: unknown): string {
  const appError = extractAppCommandError(error)
  if (appError?.code === "upgrade_required" || appError?.code === "not_implemented" ||
      isMissingHerdrRoute(appError?.message)) {
    return "请更新目标 Node 和 CodeG 运行时以使用 Herdr。"
  }
  return appError?.message ?? toErrorMessage(error)
}

function isMissingHerdrRoute(message?: string) {
  return /^HTTP (404|405|501)$/.test(message ?? "")
}

export function isHerdrConnectionError(error: unknown): boolean {
  const appError = extractAppCommandError(error)
  const status = (error as { status?: number } | null)?.status
  return (
    (appError?.code === "network_error" && !isMissingHerdrRoute(appError.message)) ||
    status === 502 || status === 503 || status === 504 ||
    error instanceof TypeError ||
    (error instanceof Error && error.message === "Request timed out")
  )
}

export function createHerdrWriteQueue(
  sessionId: string,
  onError: (error: unknown) => void
) {
  const encoder = new TextEncoder()
  const queue = createWriteQueue(async (data) => {
    try {
      await herdrCall("write", { session_id: sessionId, data: btoa(data) })
    } catch (error) {
      onError(error)
    }
  })
  return {
    ...queue,
    enqueue(data: string) {
      let binary = ""
      for (const byte of encoder.encode(data)) binary += String.fromCharCode(byte)
      queue.enqueue(binary)
    },
    // xterm emits legacy mouse reports as a binary string.
    enqueueBinary: queue.enqueue,
  }
}
