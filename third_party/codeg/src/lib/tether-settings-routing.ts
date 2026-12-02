import { tetherPickMode } from "./tether-folder-pick"

export const TETHER_AGENT_CONFIGURATION = "tether:agent-configuration"
export const TETHER_OPEN_SYSTEM_SETTINGS = "tether:open-system-settings"
export const TETHER_CONTEXT_SETTINGS = "tether:context-settings"
const contextualPanels = ["experts", "science", "office-tools", "computer-use", "version-control"] as const
export type ContextSettingsPanel = typeof contextualPanels[number]

export function isContextSettingsPanel(value: unknown): value is ContextSettingsPanel {
  return typeof value === "string" && (contextualPanels as readonly string[]).includes(value)
}

export function requestContextSettings(panel: ContextSettingsPanel) {
  if (!window.dispatchEvent(new CustomEvent(TETHER_CONTEXT_SETTINGS, { detail: panel, cancelable: true }))) return
  const params = new URLSearchParams(window.location.search)
  params.set("tether_context_settings", panel)
  window.location.assign("/workspace?" + params.toString())
}

export function legacySettingsDestination(section: "agents" | "general", search: string) {
  const params = new URLSearchParams(search)
  if (section === "general") {
    params.delete("tether_config")
    params.delete("agent")
    params.set("tether_system_settings", "1")
  } else {
    params.delete("tether_system_settings")
    params.set("tether_home", "1")
    params.set("tether_config", "1")
  }
  return "/workspace?" + params.toString()
}

export function requestTetherSystemSettings() {
  const mode = tetherPickMode()
  if (mode === "iframe") {
    window.parent.postMessage({ type: TETHER_OPEN_SYSTEM_SETTINGS }, "*")
    return true
  }
  if (mode === "hash") {
    window.location.replace("#tether_action=open_system_settings")
    return true
  }
  return false
}

export function requestAgentConfiguration(agentType?: string | null) {
  const event = new CustomEvent(TETHER_AGENT_CONFIGURATION, { detail: agentType, cancelable: true })
  if (!window.dispatchEvent(event)) return
  const params = new URLSearchParams(window.location.search)
  if (agentType) params.set("agent", agentType)
  else params.delete("agent")
  window.location.assign(legacySettingsDestination("agents", params.toString()))
}
