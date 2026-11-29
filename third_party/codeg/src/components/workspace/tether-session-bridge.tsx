"use client"

import { useEffect } from "react"
import { useTheme } from "next-themes"
import { useAppI18n } from "@/components/i18n-provider"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { useAppearance } from "@/hooks/use-appearance"
import {
  getDelegationSettings,
  getSystemCloseBehaviorSettings,
  getSystemTerminalSettings,
  setDelegationSettings,
  updateSystemCloseBehaviorSettings,
  updateSystemTerminalSettings,
} from "@/lib/api"
import {
  loadDesktopNotificationPrefs,
  NOTIFY_WHEN_IDS,
  saveDesktopNotificationPrefs,
  type NotifyWhen,
} from "@/lib/desktop-notification-prefs"
import { isDesktop } from "@/lib/platform"
import {
  THEME_COLORS,
  ZOOM_LEVELS,
  type ThemeColor,
  type ZoomLevel,
} from "@/lib/theme-presets"
import { getActiveRemoteConnectionId } from "@/lib/transport"
import type { AgentType, CloseWindowBehavior } from "@/lib/types"

/** Tether home agent ids → Codeg built-in agent types. */
const AGENT_ALIASES: Record<string, string> = {
  claude: "claude_code",
  opencode: "open_code",
  openclaw: "open_claw",
  codebuddy: "code_buddy",
  kimi: "kimi_code",
  minimax: "minimax_code",
  "command-code": "command_code",
}

const VALID_THEME_COLORS = new Set<string>(THEME_COLORS)
const VALID_ZOOM_LEVELS = new Set<number>(ZOOM_LEVELS)
const VALID_CLOSE_BEHAVIORS = new Set<string>(["ask", "minimize", "exit"])
const VALID_NOTIFY_WHEN = new Set<string>(NOTIFY_WHEN_IDS)

function normalizeSyncedThemeColor(raw: unknown): ThemeColor | null {
  if (typeof raw !== "string") return null
  if (raw === "default") return "neutral"
  return VALID_THEME_COLORS.has(raw) ? (raw as ThemeColor) : null
}

function normalizeDefaultShell(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "system") return null
  return trimmed
}

async function syncTerminalSettings(payload: Record<string, unknown>) {
  const nextShell = normalizeDefaultShell(payload.defaultShell)
  const hasShell = nextShell !== undefined
  const hasColor = typeof payload.colorizeCommandOutput === "boolean"
  if (!hasShell && !hasColor) return
  try {
    const current = await getSystemTerminalSettings()
    const targetShell = hasShell ? nextShell : current.default_shell
    const targetColor = hasColor
      ? (payload.colorizeCommandOutput as boolean)
      : current.colorize_command_output
    if (
      targetShell === current.default_shell &&
      targetColor === current.colorize_command_output
    ) {
      return
    }
    await updateSystemTerminalSettings({
      default_shell: targetShell,
      colorize_command_output: targetColor,
    })
  } catch {
    // Ignore when backend endpoint is unavailable in test/legacy environments.
  }
}

function syncDesktopNotifications(raw: unknown) {
  if (typeof raw === "boolean") {
    const current = loadDesktopNotificationPrefs()
    if (current.enabled !== raw) {
      saveDesktopNotificationPrefs({ ...current, enabled: raw })
    }
    return
  }
  if (!raw || typeof raw !== "object") return
  const patch = raw as Record<string, unknown>
  const current = loadDesktopNotificationPrefs()
  const next = { ...current, events: { ...current.events } }
  let changed = false
  if (typeof patch.enabled === "boolean" && patch.enabled !== next.enabled) {
    next.enabled = patch.enabled
    changed = true
  }
  if (
    typeof patch.when === "string" &&
    VALID_NOTIFY_WHEN.has(patch.when) &&
    patch.when !== next.when
  ) {
    next.when = patch.when as NotifyWhen
    changed = true
  }
  if (typeof patch.hideBody === "boolean" && patch.hideBody !== next.hideBody) {
    next.hideBody = patch.hideBody
    changed = true
  }
  if (changed) {
    saveDesktopNotificationPrefs(next)
  }
}

async function syncCloseBehavior(raw: unknown) {
  if (typeof raw !== "string" || !VALID_CLOSE_BEHAVIORS.has(raw)) return
  if (!isDesktop() || getActiveRemoteConnectionId() !== null) return
  const nextBehavior = raw as CloseWindowBehavior
  try {
    const current = await getSystemCloseBehaviorSettings()
    if (current.behavior === nextBehavior) return
    await updateSystemCloseBehaviorSettings(nextBehavior)
  } catch {
    // Ignore when running outside local desktop Tauri runtime.
  }
}

async function syncDelegationSettings(raw: unknown) {
  if (!raw || typeof raw !== "object") return
  const patch = raw as Record<string, unknown>
  const hasEnabled = typeof patch.enabled === "boolean"
  const hasDepth =
    typeof patch.depth_limit === "number" &&
    Number.isFinite(patch.depth_limit) &&
    patch.depth_limit >= 1 &&
    patch.depth_limit <= 8
  const hasCache =
    typeof patch.completed_cache_max_mb === "number" &&
    Number.isFinite(patch.completed_cache_max_mb) &&
    patch.completed_cache_max_mb >= 0
  if (!hasEnabled && !hasDepth && !hasCache) return
  try {
    const current = await getDelegationSettings()
    const nextEnabled = hasEnabled ? (patch.enabled as boolean) : current.enabled
    const nextDepth = hasDepth
      ? Math.trunc(patch.depth_limit as number)
      : current.depth_limit
    const nextCache = hasCache
      ? Math.trunc(patch.completed_cache_max_mb as number)
      : current.completed_cache_max_mb
    if (
      nextEnabled === current.enabled &&
      nextDepth === current.depth_limit &&
      nextCache === current.completed_cache_max_mb
    ) {
      return
    }
    await setDelegationSettings({
      ...current,
      enabled: nextEnabled,
      depth_limit: nextDepth,
      completed_cache_max_mb: nextCache,
    })
  } catch {
    // Ignore transient backend failures during background sync.
  }
}

/**
 * Bridge for the Tether host page embedding this workspace:
 * - `{type:"tether:new-session", id, agent}` opens the shared Agent home with that agent selected.
 * - `{type:"tether:show-home"}` returns to Agents Home.
 * - `{type:"tether:sync-settings", ...}` synchronizes appearance, GeneralSettings (defaultShell,
 *   colorizeCommandOutput, desktopNotifications, closeBehavior), and DelegationSettingsSection
 *   from Tether Settings.
 */
export function TetherSessionBridge() {
  const { openAgentsHome } = useWorkbenchRoute()
  const { setLanguageSettings } = useAppI18n()
  const { setTheme } = useTheme()
  const {
    setThemeColor,
    setZoomLevel,
    setChatAnimations,
    setChatContentWidth,
  } = useAppearance()

  useEffect(() => {
    const seen = new Set<string>()
    const applySyncedSettings = (payload: Record<string, unknown>) => {
      if (payload.locale === "zh_cn" || payload.locale === "en") {
        try {
          window.localStorage.setItem("tether.locale", payload.locale)
        } catch {
          // ignore
        }
        setLanguageSettings({ mode: "manual", language: payload.locale })
      }
      if (
        payload.theme === "system" ||
        payload.theme === "light" ||
        payload.theme === "dark"
      ) {
        setTheme(payload.theme)
      }
      const color = normalizeSyncedThemeColor(payload.themeColor)
      if (color) {
        setThemeColor(color)
      }
      if (
        typeof payload.zoomLevel === "number" &&
        VALID_ZOOM_LEVELS.has(payload.zoomLevel)
      ) {
        setZoomLevel(payload.zoomLevel as ZoomLevel)
      }
      if (typeof payload.chatAnimations === "boolean") {
        setChatAnimations(payload.chatAnimations)
      }
      if (
        typeof payload.chatContentWidth === "number" &&
        Number.isFinite(payload.chatContentWidth) &&
        payload.chatContentWidth >= 480
      ) {
        setChatContentWidth(Math.round(payload.chatContentWidth))
      }
      if ("desktopNotifications" in payload) {
        syncDesktopNotifications(payload.desktopNotifications)
      }
      void syncTerminalSettings(payload)
      if ("closeBehavior" in payload) {
        void syncCloseBehavior(payload.closeBehavior)
      }
      if ("delegation" in payload) {
        void syncDelegationSettings(payload.delegation)
      }
    }

    const onMessage = (event: MessageEvent) => {
      const data = event.data
      if (!data || typeof data !== "object") return
      const payload = data as Record<string, unknown>

      if (payload.type === "tether:show-home") {
        openAgentsHome()
        return
      }
      if (payload.type === "tether:sync-settings") {
        applySyncedSettings(payload)
        return
      }
      if (payload.type !== "tether:new-session") {
        return
      }
      const id = String(payload.id ?? "")
      if (id) {
        if (seen.has(id)) return
        seen.add(id)
      }
      const raw = String(payload.agent ?? "")
      const agent = AGENT_ALIASES[raw] ?? raw
      openAgentsHome(agent ? { agentType: agent as AgentType } : undefined)
      ;(event.source as WindowProxy | null)?.postMessage(
        { type: "tether:new-session-ack", id },
        "*"
      )
    }

    window.addEventListener("message", onMessage)
    return () => {
      window.removeEventListener("message", onMessage)
    }
  }, [
    openAgentsHome,
    setChatAnimations,
    setChatContentWidth,
    setLanguageSettings,
    setTheme,
    setThemeColor,
    setZoomLevel,
  ])

  return null
}
