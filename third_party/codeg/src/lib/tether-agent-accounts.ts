import { tetherPickMode } from "@/lib/tether-folder-pick"
import { randomUUID } from "@/lib/utils"

export type TetherAccountAgentId =
  | "codex"
  | "claude"
  | "gemini"
  | "opencode"
  | "qoder"
  | "dsh"

const CODEG_TO_TETHER_ACCOUNT_AGENT: Record<string, TetherAccountAgentId> = {
  codex: "codex",
  claude_code: "claude",
  gemini: "gemini",
  open_code: "opencode",
  qoder: "qoder",
  deepseek: "dsh",
}

export interface TetherQuotaWindow {
  usedPercent: number
  windowMins?: number
  resetsAt?: number
}

export interface TetherAccountProfile {
  id: string
  name: string
  email?: string
  plan?: string
  current?: boolean
  pendingActivation?: boolean
  active?: boolean
  created?: number
  updated?: number
  files?: number
  usage?: {
    primary?: TetherQuotaWindow
    secondary?: TetherQuotaWindow
  }
}

export interface TetherAccountsListResult {
  loginAvailable?: boolean
  agent: string
  title?: string
  profiles: TetherAccountProfile[]
  live?: string[]
  loginMode?: "device" | "command" | "snapshot"
  loginCommand?: string
  liveAccount?: { state: "verified" | "unknown"; profileId: string; email?: string }
}

export interface TetherAccountLoginStartResult {
  mode: "device" | "loopback" | "command" | "snapshot"
  loginId?: string
  status?: string
  url?: string
  code?: string
  profileId?: string
  command?: string
  argv?: string[]
  title?: string
  hint?: string
}

export interface TetherAccountLoginStatusResult {
  loginId?: string
  status: "pending" | "success" | "error" | "cancelled" | "unknown"
  url?: string
  code?: string
  profileId?: string
  email?: string
  plan?: string
  error?: string
}

export type TetherAgentAccountsOp =
  | "list"
  | "save"
  | "switch"
  | "delete"
  | "login_start"
  | "login_status"
  | "login_cancel"
  | "logout"
  | "probe"
  | "target_status"
  | "qoder_auth_probe"
  | "qoder_auth_start"
  | "qoder_auth_status"
  | "qoder_auth_cancel"

export interface TetherAgentAccountsParams {
  agent?: string
  profile?: string
  name?: string
  loginId?: string
  fresh?: boolean
  startRequestId?: string
  mode?: "loopback" | "device"
}

export interface TargetAgentAccountStatus {
  state: "logged_in" | "logged_out" | "configured" | "unknown" | "not_installed"
  installed: boolean
  login_mode: "codex" | "qoder" | "dsh" | "antigravity" | "provider_settings" | "vendor"
  codeg_agent_type: string | null
}

const RESULT_TYPE = "tether:agent-accounts-result"
const REQUEST_TIMEOUT_MS = 18_000

type PendingEntry = {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const pending = new Map<string, PendingEntry>()
let listening = false

function onMessage(event: MessageEvent) {
  const mode = tetherPickMode()
  if (mode === "iframe" ? event.source !== window.parent
    : event.source !== window || event.origin !== window.location.origin) return
  const data = event?.data
  if (!data || typeof data !== "object") return
  const msg = data as Record<string, unknown>
  if (msg.type !== RESULT_TYPE) return
  const id = String(msg.id ?? "")
  if (!id) return
  const entry = pending.get(id)
  if (!entry) return
  pending.delete(id)
  clearTimeout(entry.timer)
  if (msg.ok === false) {
    entry.reject(new Error(String(msg.error || "Account request failed")))
  } else {
    entry.resolve(msg.data)
  }
}

function listen() {
  if (listening || typeof window === "undefined") return
  listening = true
  window.addEventListener("message", onMessage)
}

export function resolveTetherAccountAgentId(
  agentType: string | undefined | null
): TetherAccountAgentId | null {
  if (!agentType) return null
  return CODEG_TO_TETHER_ACCOUNT_AGENT[agentType] ?? null
}

export function hasTetherAccountsBridge(): boolean {
  if (typeof window === "undefined") return false
  return (
    tetherPickMode() !== "" &&
    Boolean(
      (
        window as unknown as {
          __tetherHostCapabilities?: { agentAccountsBridge?: boolean }
        }
      ).__tetherHostCapabilities?.agentAccountsBridge
    )
  )
}

export function requestTetherAgentAccounts<T = unknown>(
  op: TetherAgentAccountsOp,
  params: TetherAgentAccountsParams = {}
): Promise<T> {
  const mode = tetherPickMode()
  if (!mode) {
    return Promise.reject(new Error("Tether host bridge is unavailable"))
  }
  listen()
  const starting = op === "login_start" || op === "qoder_auth_start"
  const id = starting && params.startRequestId ? params.startRequestId : randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.delete(id)) {
        reject(new Error("Tether account request timed out"))
      }
    }, starting ? 35_000 : REQUEST_TIMEOUT_MS)
    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
      timer,
    })

    if (mode === "iframe") {
      try {
        const { agent, loginId, ...rest } = params
        const args = { ...rest, ...(loginId ? { login_id: loginId } : {}) }
        window.parent.postMessage(
          {
            type: "tether:agent-accounts",
            id,
            op,
            args,
            ...(agent ? { agent } : {}),
            ...(params.profile ? { profile: params.profile } : {}),
            ...(params.name ? { name: params.name } : {}),
            ...(loginId ? { login_id: loginId } : {}),
            ...(params.fresh === true ? { fresh: true } : {}),
          },
          "*"
        )
      } catch (err) {
        pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
      return
    }

    const hashParams = new URLSearchParams({
      tether_action: "agent_accounts",
      request_id: id,
      op,
    })
    if (params.agent) hashParams.set("agent", params.agent)
    if (params.profile) hashParams.set("profile", params.profile)
    if (params.name) hashParams.set("name", params.name)
    if (params.loginId) hashParams.set("login_id", params.loginId)
    if ((op === "login_cancel" || op === "qoder_auth_cancel") && params.startRequestId) {
      hashParams.set("startRequestId", params.startRequestId)
    }
    if (params.mode) hashParams.set("mode", params.mode)
    if (params.fresh === true) hashParams.set("fresh", "1")
    window.location.hash = hashParams.toString()
  })
}
