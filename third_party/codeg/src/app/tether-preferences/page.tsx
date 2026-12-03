"use client"

import { useEffect, useState } from "react"
import { useTheme } from "next-themes"
import { useAppI18n } from "@/components/i18n-provider"
import { TetherSettingsContent, type TetherSettingsKind } from "@/components/workspace/tether-session-bridge"
import { TetherTerminalSettings } from "@/components/settings/tether-terminal-settings"
import { useAppearance } from "@/hooks/use-appearance"
import { isValidFontId, isValidFontSize, sanitizeFontFamily } from "@/lib/font-presets"
import { loadDesktopNotificationPrefs, saveDesktopNotificationPrefs } from "@/lib/desktop-notification-prefs"
import type { SystemTerminalSettings } from "@/lib/types"

export default function TetherPreferencesPage() {
  const [kind, setKind] = useState<TetherSettingsKind | "terminal" | null>(null)
  const [bound, setBound] = useState(false)
  const [previousTerminal, setPreviousTerminal] = useState<Partial<SystemTerminalSettings>>({})
  const { setTheme } = useTheme()
  const { setLanguageSettings } = useAppI18n()
  const { editorFont, editorFontSize, editorLigatures, editorWordWrap,
    setEditorFont, setEditorFontSize, setEditorLigatures, setEditorWordWrap } = useAppearance()

  useEffect(() => {
    const kind = new URLSearchParams(location.search).get("kind")
    if (kind !== "preferences" && kind !== "editor" && kind !== "delegation" && kind !== "terminal") return
    setKind(kind)
  }, [])

  useEffect(() => {
    if (!kind) return
    const onHost = (event: MessageEvent) => {
      const data = event.data
      if (data?.type !== "tether:settings-pane-host") return
      const framed = window.parent !== window
      if (framed ? event.source !== window.parent
        : event.source !== window || event.origin !== location.origin) return
      if (["system", "light", "dark"].includes(data.theme)) setTheme(data.theme)
      if (data.locale === "zh_cn" || data.locale === "en") {
        setLanguageSettings({ mode: "manual", language: data.locale })
      }
      if (kind === "preferences" && typeof data.desktopNotifications === "boolean") {
        const current = loadDesktopNotificationPrefs()
        if (current.enabled !== data.desktopNotifications) {
          saveDesktopNotificationPrefs({ ...current, enabled: data.desktopNotifications })
        }
      }
      if (kind === "terminal") {
        const previous: Partial<SystemTerminalSettings> = {}
        if (data.defaultShell === null || typeof data.defaultShell === "string") previous.default_shell = data.defaultShell
        if (typeof data.colorizeCommandOutput === "boolean") previous.colorize_command_output = data.colorizeCommandOutput
        setPreviousTerminal(previous)
      }
      const prefs = data.editorPreferences
      if (kind === "editor" && prefs && isValidFontId(prefs.fontId)
          && typeof prefs.customFont === "string" && isValidFontSize(prefs.fontSize)
          && typeof prefs.ligatures === "boolean" && typeof prefs.wordWrap === "boolean") {
        setEditorFont(prefs.fontId, sanitizeFontFamily(prefs.customFont))
        setEditorFontSize(prefs.fontSize)
        setEditorLigatures(prefs.ligatures)
        setEditorWordWrap(prefs.wordWrap)
      }
      setBound(true)
    }
    window.addEventListener("message", onHost)
    if (window.parent !== window) window.parent.postMessage({ type: "tether:settings-pane-ready" }, "*")
    else if (location.hash !== "#tether-settings-ready") location.replace("#tether-settings-ready")
    return () => window.removeEventListener("message", onHost)
  }, [kind, setTheme, setLanguageSettings, setEditorFont, setEditorFontSize, setEditorLigatures, setEditorWordWrap])

  useEffect(() => {
    if (!bound || kind !== "editor") return
    const prefs = { fontId: editorFont.id, customFont: sanitizeFontFamily(editorFont.custom),
      fontSize: editorFontSize, ligatures: editorLigatures, wordWrap: editorWordWrap }
    if (window.parent !== window) window.parent.postMessage({ type: "tether:settings-pane-editor", prefs }, "*")
    else {
      const hash = "#tether-settings-editor=" + encodeURIComponent(JSON.stringify(prefs))
      if (location.hash !== hash) location.replace(hash)
    }
  }, [bound, kind, editorFont, editorFontSize, editorLigatures, editorWordWrap])

  return kind && bound && (
    <main className="w-full max-w-4xl px-4 py-3" data-tether-settings-content={kind}>
      {kind === "terminal" ? <TetherTerminalSettings previous={previousTerminal} /> : <TetherSettingsContent kind={kind} />}
    </main>
  )
}
