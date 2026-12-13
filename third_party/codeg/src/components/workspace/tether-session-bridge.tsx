"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { useTheme } from "next-themes"
import { useAppI18n } from "@/components/i18n-provider"
import { DelegationSettingsSection } from "@/components/settings/delegation-settings"
import { FontSettingsSection } from "@/components/settings/font-settings-section"
import { DesktopNotificationSettingsSection } from "@/components/settings/desktop-notification-settings"
import { MentionPanelSettingsSection } from "@/components/settings/mention-panel-settings"
import { NotificationSoundSettingsSection } from "@/components/settings/notification-sound-settings"
import { WorkspaceContextSettings } from "@/components/settings/workspace-context-settings"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { getBrowserPrefs, setAllDefaultLinkTargets } from "@/lib/browser/browser-prefs"
import { useAppearance } from "@/hooks/use-appearance"
import {
  getSystemCloseBehaviorSettings,
  getSystemTerminalSettings,
  updateSystemCloseBehaviorSettings,
  updateSystemTerminalSettings,
} from "@/lib/api"
import {
  loadDesktopNotificationPrefs,
  NOTIFY_WHEN_IDS,
  saveDesktopNotificationPrefs,
  type NotifyWhen,
} from "@/lib/desktop-notification-prefs"
import { isValidFontId, isValidFontSize, sanitizeFontFamily } from "@/lib/font-presets"
import { isDesktop } from "@/lib/platform"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import { requestTetherSystemSettings } from "@/lib/tether-settings-routing"
import { setHostHerdrTheme } from "@/lib/terminal/herdr"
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

function replaceSettingsHash(hash: string) {
  const action = new URLSearchParams(window.location.hash.slice(1)).get("tether_action")
  // The main process validates the exact URL until its navigation takes over.
  // The replacement document will restart the settings handshake.
  if (action === "refresh_codeg_auth" || action === "reopen_codeg_workbench") return
  window.location.replace(hash)
}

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

export type TetherSettingsKind = "delegation" | "editor" | "preferences"

export function TetherSettingsContent({ kind }: { kind: TetherSettingsKind }) {
  if (kind === "editor") return <FontSettingsSection includeInterface={false} />
  if (kind === "delegation") return <DelegationSettingsSection />
  return (
    <div className="space-y-4">
      <MentionPanelSettingsSection />
      <DesktopNotificationSettingsSection hostManaged />
      <NotificationSoundSettingsSection />
    </div>
  )
}

function TetherNativeSettings({ kind, open, onOpenChange }: {
  kind: TetherSettingsKind
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("AcpAgentSettings.multiAgent")
  const appearance = useTranslations("AppearanceSettings")
  const preferencesTitle = useLocale().toLowerCase().startsWith("zh") ? "多 Agent 提及与提醒" : "Agent mentions and notifications"

  return (
    <Dialog modal={false} open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className={kind === "delegation" ? "max-w-2xl pt-12" : "max-h-[90dvh] max-w-2xl overflow-y-auto pt-12"}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogTitle className="sr-only">
          {kind === "editor" ? appearance("fonts.sectionTitle") : kind === "preferences" ? preferencesTitle : t("title")}
        </DialogTitle>
        <TetherSettingsContent kind={kind} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * Bridge for the Tether host page embedding this workspace:
 * - `{type:"tether:new-session", id, agent}` opens the shared Agent home with that agent selected.
 * - `{type:"tether:show-home"}` returns to Agents Home.
 * - `{type:"tether:sync-settings", ...}` synchronizes appearance, GeneralSettings (defaultShell,
 *   colorizeCommandOutput, desktopNotifications, closeBehavior) from Tether Settings.
 * - The native settings requests open the corresponding section in the same dialog.
 */
export function TetherSessionBridge() {
  const [settings, setSettings] = useState<{ kind: TetherSettingsKind; open: boolean } | null>(null)
  const settingsRequests = useRef(new Set<string>())
  const editorBaseline = useRef<string | null>(null)
  const editorBinding = useRef("")
  const editorHostOrigin = useRef("")
  const { openAgentsHome } = useWorkbenchRoute()
  const { setLanguageSettings } = useAppI18n()
  const { setTheme } = useTheme()
  const {
    setThemeColor,
    setZoomLevel,
    setHostFontScale,
    setChatAnimations,
    setChatContentWidth,
    editorFont,
    editorFontSize,
    editorLigatures,
    editorWordWrap,
    setEditorFont,
    setEditorFontSize,
    setEditorLigatures,
    setEditorWordWrap,
  } = useAppearance()

  const editorPreferences = JSON.stringify({
    fontId: editorFont.id,
    customFont: sanitizeFontFamily(editorFont.custom),
    fontSize: editorFontSize,
    ligatures: editorLigatures,
    wordWrap: editorWordWrap,
  })

  const sendEditorPreferences = useEffectEvent((value: string, initial: boolean) => {
    const binding = editorBinding.current
    if (!binding) return
    const mode = tetherPickMode()
    if (mode === "iframe") {
      window.parent.postMessage(
        { type: "tether:editor-preferences", editorBinding: binding, editorPreferences: JSON.parse(value), initial },
        editorHostOrigin.current === "null" ? "*" : editorHostOrigin.current
      )
    } else if (mode === "hash") {
      replaceSettingsHash("#" + new URLSearchParams({
        tether_action: "editor_preferences",
        binding,
        value,
        initial: initial ? "1" : "0",
      }))
    }
  })

  // Null requests one seed from existing CodeG preferences. Applying a
  // concrete host snapshot must not send the same change back.
  const syncEditorPreferences = useEffectEvent((raw: unknown, origin: string, binding: string) => {
    if (editorBinding.current !== binding) {
      editorBinding.current = binding
      editorBaseline.current = null
    }
    editorHostOrigin.current = origin
    if (raw === null) {
      editorBaseline.current = editorPreferences
      sendEditorPreferences(editorPreferences, true)
      return
    }
    if (!raw || typeof raw !== "object") return
    const { fontId, customFont, fontSize, ligatures, wordWrap } = raw as Record<string, unknown>
    if (typeof fontId !== "string" || !isValidFontId(fontId) ||
        typeof customFont !== "string" || customFont.length > 64 ||
        typeof fontSize !== "number" || !isValidFontSize(fontSize) ||
        typeof ligatures !== "boolean" || typeof wordWrap !== "boolean") return
    const custom = sanitizeFontFamily(customFont)
    editorBaseline.current = JSON.stringify({ fontId, customFont: custom, fontSize, ligatures, wordWrap })
    if (editorBaseline.current === editorPreferences) return
    if (fontId !== editorFont.id || custom !== editorFont.custom) setEditorFont(fontId, custom)
    if (fontSize !== editorFontSize) setEditorFontSize(fontSize)
    if (ligatures !== editorLigatures) setEditorLigatures(ligatures)
    if (wordWrap !== editorWordWrap) setEditorWordWrap(wordWrap)
  })

  useEffect(() => {
    if (editorBaseline.current === null || editorBaseline.current === editorPreferences) return
    editorBaseline.current = editorPreferences
    sendEditorPreferences(editorPreferences, false)
  }, [editorPreferences])

  useEffect(() => {
    const seen = new Set<string>()
    const applySyncedSettings = (payload: Record<string, unknown>) => {
      if (typeof payload.herdrTheme === "string") setHostHerdrTheme(payload.herdrTheme)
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
      if (
        typeof payload.fontScale === "number" &&
        Number.isFinite(payload.fontScale) &&
        payload.fontScale >= 80
      ) {
        setHostFontScale(payload.fontScale)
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
      const linkTarget = payload.linkTarget
      if ((linkTarget === "builtin" || linkTarget === "system") &&
          Object.values(getBrowserPrefs().defaultTarget).some((value) => value !== linkTarget)) {
        setAllDefaultLinkTargets(linkTarget)
      }
      void syncTerminalSettings(payload)
      if ("closeBehavior" in payload) {
        void syncCloseBehavior(payload.closeBehavior)
      }
    }

    const onMessage = (event: MessageEvent) => {
      const data = event.data
      if (!data || typeof data !== "object") return
      const payload = data as Record<string, unknown>

      if (payload.type === "tether:open-delegation-settings" || payload.type === "tether:open-editor-settings" ||
          payload.type === "tether:open-preferences-settings") {
        const mode = tetherPickMode()
        const fromParent = mode === "iframe" && event.source === window.parent
        const fromGuestHost = mode === "hash" &&
          event.source === window && event.origin === window.location.origin
        if ((!fromParent && !fromGuestHost) || typeof payload.id !== "string" ||
            !payload.id || payload.id.length > 128) return

        if (!settingsRequests.current.has(payload.id)) {
          settingsRequests.current.add(payload.id)
          setSettings({
            kind: payload.type === "tether:open-editor-settings" ? "editor"
              : payload.type === "tether:open-preferences-settings" ? "preferences" : "delegation",
            open: true,
          })
        }
        if (fromParent) {
          window.parent.postMessage(
            {
              type: payload.type + "-ack", id: payload.id,
              targetId: payload.targetId, bootstrapRevision: payload.bootstrapRevision, openRevision: payload.openRevision,
            },
            event.origin === "null" ? "*" : event.origin
          )
        } else {
          // The Electron host dispatches a cancelable message inside this guest.
          event.preventDefault()
        }
        return
      }
      if (payload.type === "tether:show-home") {
        openAgentsHome()
        return
      }
      if (payload.type === "tether:sync-settings") {
        const fromParent = window.parent !== window && event.source === window.parent
        const fromGuestHost = event.source === window && event.origin === window.location.origin
        if (!fromParent && !fromGuestHost) return
        applySyncedSettings(payload)
        if (typeof payload.editorBinding === "string" && /^[a-f0-9]{32}$/.test(payload.editorBinding)) {
          syncEditorPreferences(payload.editorPreferences, event.origin, payload.editorBinding)
        } else if (fromGuestHost && payload.editorBindingVersion === 1 &&
                   !editorBinding.current && tetherPickMode() === "hash") {
          replaceSettingsHash("#tether_action=settings_ready&editor_binding=1")
        }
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
    setHostFontScale,
    setTheme,
    setThemeColor,
    setZoomLevel,
  ])

  useEffect(() => {
    const mode = tetherPickMode()
    if (mode === "iframe") {
      window.parent.postMessage({ type: "tether:settings-ready", editorBindingVersion: 1 }, "*")
    } else if (mode === "hash") {
      // Electron forwards same-document navigation across the guest boundary.
      // Keep the first hash compatible with hosts that only sync appearance.
      replaceSettingsHash("#tether_action=settings_ready")
    }
    const url = new URL(window.location.href)
    if (url.searchParams.get("tether_system_settings") === "1") {
      url.searchParams.delete("tether_system_settings")
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash)
      requestTetherSystemSettings()
    }
  }, [])

  return (
    <>
      <WorkspaceContextSettings />
      {settings && (
        <TetherNativeSettings
          {...settings}
          onOpenChange={(open) => {
            if (!open && settings.kind === "preferences") requestTetherSystemSettings()
            setSettings((current) => current && { ...current, open })
          }}
        />
      )}
    </>
  )
}
