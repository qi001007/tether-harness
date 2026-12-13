"use client"

import { useEffect } from "react"
import { create } from "zustand"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import type { AcpAgentInfo } from "@/lib/types"
import { randomUUID } from "@/lib/utils"

export interface NodeCliAgent {
  id: string
  name: string
  available: boolean
  nativeWorkbench?: boolean
  platform?: "win32" | "darwin" | "linux"
  login_hint?: "copilot_cli" | "zcode_vendor"
  installation?: {
    cli_path: string
    ide_path: string
    adapter_path: string
    configurable: boolean
    selected: boolean
    selected_path?: string
    cli_names?: string[]
    on_path: boolean
  }
  antigravity?: {
    cli_path: string
    ide_path: string
    legacy_acp_path: string
    install_dir: string
    read_only?: boolean
  }
}

const ACP_IDENTITIES: Record<string, string> = {
  claude: "claude_code", codex: "codex", opencode: "open_code", gemini: "gemini",
  openclaw: "open_claw", cline: "cline", hermes: "hermes", codebuddy: "code_buddy",
  kimi: "kimi_code", pi: "pi", grok: "grok", cursor: "cursor", dsh: "deepseek",
  qoder: "qoder", antigravity: "antigravity", kiro: "kiro", zcode: "zcode",
  trae: "trae", "command-code": "command_code", minimax: "minimax_code",
  copilot: "custom:github-copilot-cli",
}

export function nodeCliForAgent(agentType: string, cli: NodeCliAgent[]) {
  return cli.find((entry) => ACP_IDENTITIES[entry.id] === agentType)
}

export function supplementalNodeCliAgents(agents: AcpAgentInfo[], cli: NodeCliAgent[]): NodeCliAgent[] {
  const ids = new Set(agents.map((agent) => agent.agent_type))
  return cli.filter((entry) =>
    !Object.prototype.hasOwnProperty.call(ACP_IDENTITIES, entry.id) || !ids.has(ACP_IDENTITIES[entry.id]))
}

const REQUEST = "tether:node-cli-catalog"
const REPLY = "tether:node-cli-catalog-reply"
type CliRequest = { id: string; command: "list" | "open" | "reopen" | "bind_antigravity" | "bind_cli" | "reset_cli" | "antigravity_login"; args: Record<string, string | number | boolean> }
type CliReply = { id: string; ok: boolean; data?: unknown; error?: { message?: string } }
type CliBridge = {
  send: (payload: CliRequest) => void
  onReply: (listener: (reply: CliReply) => void) => () => void
}

declare global {
  interface Window {
    __tetherNodeCliBridge?: CliBridge
  }
}

function bridge(): CliBridge | undefined {
  if (typeof window === "undefined") return undefined
  if (window.__tetherNodeCliBridge) return window.__tetherNodeCliBridge
  if (tetherPickMode() !== "iframe") return undefined
  const parent = window.parent
  const origin = window.location.ancestorOrigins?.[0]
  return {
    send: (request) => parent.postMessage({ type: REQUEST, ...request }, origin || "*"),
    onReply: (listener) => {
      const receive = (event: MessageEvent) => {
        if (event.source === parent && (!origin || event.origin === origin) && event.data?.type === REPLY) {
          listener(event.data)
        }
      }
      window.addEventListener("message", receive)
      return () => window.removeEventListener("message", receive)
    },
  }
}

function request(client: CliBridge, command: CliRequest["command"], args: CliRequest["args"]): Promise<unknown> {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined
    const cleanup = () => {
      clearTimeout(timer)
      unsubscribe?.()
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error("Target CLI request timed out"))
    }, 8_000)
    try {
      unsubscribe = client.onReply((reply) => {
        if (reply?.id !== id) return
        cleanup()
        if (reply.ok) resolve(reply.data)
        else reject(new Error(reply.error?.message || "Target CLI is unavailable"))
      })
      client.send({ id, command, args })
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

const useCliCatalog = create<{ agents: NodeCliAgent[] }>(() => ({ agents: [] }))
let pending: Promise<void> | undefined

export function refreshNodeCliCatalog(fresh = false) {
  if (pending) return pending
  const client = bridge()
  if (!client) return
  pending = request(client, "list", fresh ? { fresh: true } : {}).then((rows) => {
    if (Array.isArray(rows)) useCliCatalog.setState({ agents: rows })
  }).catch(() => {}).finally(() => { pending = undefined })
  return pending
}

export function useNodeCliCatalog() {
  useEffect(() => { void refreshNodeCliCatalog() }, [])
  return useCliCatalog((state) => state.agents)
}

export async function openNodeCliTerminal(agentId: string, cwd: string, folderId: number) {
  const client = bridge()
  if (!client) throw new Error("Target CLI is unavailable")
  await request(client, "open", { agentId, cwd, folderId })
}

export async function openNodeAntigravityLogin() {
  const client = bridge()
  if (!client) throw new Error("Target CLI is unavailable")
  await request(client, "antigravity_login", {})
}

export async function bindNodeAgentCli(agentId: string, path: string) {
  const client = bridge()
  if (!client) throw new Error("Target CLI is unavailable")
  await request(client, "bind_cli", { agentId, path })
  await refreshNodeCliCatalog(true)
}

export async function resetNodeAgentCli(agentId: string) {
  const client = bridge()
  if (!client) throw new Error("Target CLI is unavailable")
  await request(client, "reset_cli", { agentId })
  await refreshNodeCliCatalog(true)
}

export async function bindNodeAntigravityCli(path: string) {
  const client = bridge()
  if (!client) throw new Error("Target CLI is unavailable")
  await request(client, "bind_antigravity", { path })
  await refreshNodeCliCatalog()
}

export async function reopenNodeCliTerminal(terminalId: string, folderId: number) {
  const client = bridge()
  if (!client) throw new Error("Target CLI is unavailable")
  await request(client, "reopen", { terminalId, folderId })
}
