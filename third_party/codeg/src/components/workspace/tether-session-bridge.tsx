"use client"

import { useEffect } from "react"
import { useTheme } from "next-themes"
import { useAppI18n } from "@/components/i18n-provider"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { useAppearance } from "@/hooks/use-appearance"
import {
  THEME_COLORS,
  ZOOM_LEVELS,
  type ThemeColor,
  type ZoomLevel,
} from "@/lib/theme-presets"
import type { AgentType } from "@/lib/types"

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

function normalizeSyncedThemeColor(raw: unknown): ThemeColor | null {
  if (typeof raw !== "string") return null
  if (raw === "default") return "neutral"
  return VALID_THEME_COLORS.has(raw) ? (raw as ThemeColor) : null
}

/**
 * Bridge for the Tether host page embedding this workspace:
 * - `{type:"tether:new-session", id, agent}` opens the shared Agent home with that agent selected.
 * - `{type:"tether:show-home"}` returns to Agents Home.
 * - `{type:"tether:sync-settings", ...}` synchronizes language, theme, accent color, zoom, chat animations, and chat content width from Tether Settings.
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