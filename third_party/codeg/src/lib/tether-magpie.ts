import { tetherPickMode } from "@/lib/tether-folder-pick"
import type { AgentType } from "@/lib/types"
import { randomUUID } from "@/lib/utils"

export type MagpieHostInfo = {
  installed?: boolean
  reachable?: boolean
  gateway_detected?: boolean
  verified?: boolean
  running?: boolean
  url?: string
  openai_base_url?: string
  anthropic_base_url?: string
  models?: string[]
}

export function readHostHerdrAvailable(): boolean | null {
  if (typeof window === "undefined") return null
  const val = (
    window as unknown as {
      __tetherHostCapabilities?: { herdrAvailable?: unknown }
    }
  ).__tetherHostCapabilities?.herdrAvailable
  return typeof val === "boolean" ? val : null
}

export function launchHerdrViaHost(cwd: string, agentType: AgentType): boolean {
  const mode = tetherPickMode()
  if (!mode || !cwd) return false
  if (mode === "iframe") {
    try {
      window.parent.postMessage(
        { type: "tether:open-herdr", cwd, agent_type: agentType },
        "*"
      )
      return true
    } catch {
      return false
    }
  }
  const params = new URLSearchParams({
    tether_action: "open_herdr",
    request_id: randomUUID(),
    agent_type: agentType,
    cwd,
  })
  window.location.hash = params.toString()
  return true
}

export function requestTetherExtensionsOverviewRefresh(): boolean {
  const mode = tetherPickMode()
  if (!mode || typeof window === "undefined") return false
  try {
    if (mode === "iframe") {
      window.parent.postMessage(
        { type: "tether:refresh-extensions-overview", id: randomUUID() },
        "*"
      )
      return true
    }
    window.location.hash = new URLSearchParams({
      tether_action: "refresh_extensions_overview",
      request_id: randomUUID(),
    }).toString()
    return true
  } catch {
    return false
  }
}

const MAGPIE_RESULT_TYPE = "tether:magpie-control"

export async function requestTetherMagpieControl(
  op: "start" | "stop" | "status"
): Promise<MagpieHostInfo | null> {
  const mode = tetherPickMode()
  if (!mode || typeof window === "undefined") return null
  const id = randomUUID()
  return new Promise<MagpieHostInfo | null>((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      window.removeEventListener("message", onMessage)
      window.clearTimeout(timer)
    }
    const onMessage = (event: MessageEvent) => {
      const data = event?.data as
        | {
            type?: unknown
            id?: unknown
            ok?: unknown
            error?: unknown
            status?: MagpieHostInfo
          }
        | undefined
      if (!data || data.type !== MAGPIE_RESULT_TYPE || data.id !== id) return
      settled = true
      cleanup()
      if (data.ok === false) {
        reject(new Error(typeof data.error === "string" ? data.error : "Magpie control failed"))
        return
      }
      resolve(data.status ?? null)
    }
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error("Magpie host bridge timed out"))
    }, 8000)

    window.addEventListener("message", onMessage)
    if (mode === "iframe") {
      try {
        window.parent.postMessage(
          { type: MAGPIE_RESULT_TYPE, id, op },
          "*"
        )
      } catch (err) {
        settled = true
        cleanup()
        reject(err instanceof Error ? err : new Error(String(err)))
      }
      return
    }
    const params = new URLSearchParams({
      tether_action: "magpie_control",
      request_id: id,
      op,
    })
    window.location.hash = params.toString()
  })
}
