import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AppearanceProvider } from "@/components/appearance-provider"
import { getBrowserPrefs, setAllDefaultLinkTargets } from "@/lib/browser/browser-prefs"
import { useTerminalFont } from "@/hooks/use-appearance"
import { useMonacoEditorOptions } from "@/hooks/use-monaco-editor-options"
import zhMessages from "@/i18n/messages/zh-CN.json"

const mocks = vi.hoisted(() => ({
  realAppearance: false,
  openAgentsHome: vi.fn(),
  setLanguageSettings: vi.fn(),
  setTheme: vi.fn(),
  setThemeColor: vi.fn(),
  setZoomLevel: vi.fn(),
  setChatAnimations: vi.fn(),
  setChatContentWidth: vi.fn(),
  getSystemTerminalSettings: vi.fn(),
  updateSystemTerminalSettings: vi.fn(),
  getSystemCloseBehaviorSettings: vi.fn(),
  updateSystemCloseBehaviorSettings: vi.fn(),
  getDelegationSettings: vi.fn(),
  setDelegationSettings: vi.fn(),
  isDesktop: vi.fn(() => false),
  getActiveRemoteConnectionId: vi.fn(() => null),
}))

vi.mock("next-themes", () => ({
  useTheme: () => ({ setTheme: mocks.setTheme }),
}))
vi.mock("@/components/i18n-provider", () => ({
  useAppI18n: () => ({ setLanguageSettings: mocks.setLanguageSettings }),
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  useWorkbenchRoute: () => ({ openAgentsHome: mocks.openAgentsHome }),
}))
vi.mock("@/hooks/use-appearance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-appearance")>()
  return {
    ...actual,
    useAppearance: () => mocks.realAppearance ? actual.useAppearance() : ({
      editorFont: { id: "system-mono", custom: "" },
      editorFontSize: 13,
      editorLigatures: false,
      editorWordWrap: false,
      setThemeColor: mocks.setThemeColor,
      setZoomLevel: mocks.setZoomLevel,
      setChatAnimations: mocks.setChatAnimations,
      setChatContentWidth: mocks.setChatContentWidth,
    }),
  }
})
vi.mock("@/lib/platform", () => ({
  isDesktop: () => mocks.isDesktop(),
}))
vi.mock("@/lib/transport", () => ({
  getActiveRemoteConnectionId: () => mocks.getActiveRemoteConnectionId(),
}))
vi.mock("@/lib/api", () => ({
  getSystemTerminalSettings: (...args: unknown[]) =>
    mocks.getSystemTerminalSettings(...args),
  updateSystemTerminalSettings: (...args: unknown[]) =>
    mocks.updateSystemTerminalSettings(...args),
  getSystemCloseBehaviorSettings: (...args: unknown[]) =>
    mocks.getSystemCloseBehaviorSettings(...args),
  updateSystemCloseBehaviorSettings: (...args: unknown[]) =>
    mocks.updateSystemCloseBehaviorSettings(...args),
  getDelegationSettings: (...args: unknown[]) =>
    mocks.getDelegationSettings(...args),
  setDelegationSettings: (...args: unknown[]) =>
    mocks.setDelegationSettings(...args),
}))

import {
  loadDesktopNotificationPrefs,
  resetDesktopNotificationPrefsCacheForTests,
} from "@/lib/desktop-notification-prefs"
import { TetherSessionBridge } from "./tether-session-bridge"

describe("TetherSessionBridge", () => {
  beforeEach(() => {
    localStorage.clear()
    resetDesktopNotificationPrefsCacheForTests()
    vi.clearAllMocks()
    mocks.isDesktop.mockReturnValue(false)
    mocks.getActiveRemoteConnectionId.mockReturnValue(null)
    mocks.getSystemTerminalSettings.mockResolvedValue({
      default_shell: null,
      colorize_command_output: false,
    })
    mocks.updateSystemTerminalSettings.mockResolvedValue({
      default_shell: "pwsh.exe",
      colorize_command_output: true,
    })
    mocks.getSystemCloseBehaviorSettings.mockResolvedValue({
      behavior: "ask",
      tray_available: true,
    })
    mocks.updateSystemCloseBehaviorSettings.mockResolvedValue({
      behavior: "minimize",
      tray_available: true,
    })
    mocks.getDelegationSettings.mockResolvedValue({
      enabled: false,
      depth_limit: 1,
      completed_cache_max_mb: 512,
      agent_defaults: {},
    })
    mocks.setDelegationSettings.mockResolvedValue({
      enabled: true,
      depth_limit: 3,
      completed_cache_max_mb: 512,
      agent_defaults: {},
    })
  })

  afterEach(() => {
    mocks.realAppearance = false
    vi.unstubAllGlobals()
  })

  it("leaves target shell, ANSI and notifications alone when the host has never set them", () => {
    const beforeNotifications = loadDesktopNotificationPrefs()
    render(<TetherSessionBridge />)
    window.dispatchEvent(new MessageEvent("message", {
      source: window,
      origin: window.location.origin,
      data: { type: "tether:sync-settings", theme: "dark" },
    }))
    expect(mocks.setTheme).toHaveBeenCalledWith("dark")
    expect(mocks.getSystemTerminalSettings).not.toHaveBeenCalled()
    expect(mocks.updateSystemTerminalSettings).not.toHaveBeenCalled()
    expect(loadDesktopNotificationPrefs()).toEqual(beforeNotifications)
  })

  it("syncs general preferences without reading or overwriting target delegation settings", async () => {
    mocks.isDesktop.mockReturnValue(true)
    render(<TetherSessionBridge />)

    window.dispatchEvent(new MessageEvent("message", {
      origin: "https://unrelated.example",
      data: { type: "tether:sync-settings", theme: "light" },
    }))
    expect(mocks.setTheme).not.toHaveBeenCalled()

    window.dispatchEvent(
      new MessageEvent("message", {
        source: window,
        origin: window.location.origin,
        data: {
          type: "tether:sync-settings",
          locale: "zh_cn",
          theme: "dark",
          themeColor: "blue",
          zoomLevel: 100,
          chatAnimations: false,
          chatContentWidth: 960,
          defaultShell: "pwsh.exe",
          linkTarget: "system",
          colorizeCommandOutput: true,
          desktopNotifications: false,
          closeBehavior: "minimize",
          delegation: { enabled: true, depth_limit: 3 },
        },
      })
    )

    expect(mocks.setLanguageSettings).toHaveBeenCalledWith({
      mode: "manual",
      language: "zh_cn",
    })
    expect(mocks.setTheme).toHaveBeenCalledWith("dark")
    expect(mocks.setThemeColor).toHaveBeenCalledWith("blue")
    expect(mocks.setZoomLevel).toHaveBeenCalledWith(100)
    expect(mocks.setChatAnimations).toHaveBeenCalledWith(false)
    expect(mocks.setChatContentWidth).toHaveBeenCalledWith(960)
    expect(Object.values(getBrowserPrefs().defaultTarget).every((target) => target === "system")).toBe(true)
    setAllDefaultLinkTargets("builtin")
    expect(loadDesktopNotificationPrefs().enabled).toBe(false)

    await waitFor(() =>
      expect(mocks.updateSystemTerminalSettings).toHaveBeenCalledWith({
        default_shell: "pwsh.exe",
        colorize_command_output: true,
      })
    )
    await waitFor(() =>
      expect(mocks.updateSystemCloseBehaviorSettings).toHaveBeenCalledWith(
        "minimize"
      )
    )
    expect(mocks.getDelegationSettings).not.toHaveBeenCalled()
    expect(mocks.setDelegationSettings).not.toHaveBeenCalled()
  })

  it("opens the native font controls and round-trips editor preferences without an echo", async () => {
    mocks.realAppearance = true
    const parent = { postMessage: vi.fn() } as unknown as Window
    vi.stubGlobal("parent", parent)
    const origin = "https://tether.example"
    const fromHost = (data: Record<string, unknown>) => act(() => {
      window.dispatchEvent(new MessageEvent("message", { source: window.parent, origin, data }))
    })
    function MonacoProbe() {
      const { baseOptions } = useMonacoEditorOptions()
      const { terminalFontStack, terminalFontSize } = useTerminalFont()
      return (
        <>
          <output data-testid="monaco-options">{JSON.stringify(baseOptions)}</output>
          <output data-testid="terminal-font">{terminalFontStack}/{terminalFontSize}</output>
        </>
      )
    }
    const mount = () => render(
      <NextIntlClientProvider locale="zh-CN" messages={zhMessages}>
        <AppearanceProvider>
          <TetherSessionBridge />
          <MonacoProbe />
        </AppearanceProvider>
      </NextIntlClientProvider>
    )
    const first = mount()
    const binding = "a".repeat(32)
    fromHost({ type: "tether:sync-settings", editorPreferences: null })
    expect(parent.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "tether:editor-preferences" }), origin)
    fromHost({ type: "tether:sync-settings", editorBinding: binding, editorPreferences: null })
    expect(parent.postMessage).toHaveBeenCalledWith({
      type: "tether:editor-preferences",
      editorBinding: binding,
      editorPreferences: { fontId: "system-mono", customFont: "", fontSize: 13, ligatures: false, wordWrap: false },
      initial: true,
    }, origin)
    vi.mocked(parent.postMessage).mockClear()

    const preference = { fontId: "fira-code", customFont: "", fontSize: 18, ligatures: true, wordWrap: false }
    fromHost({ type: "tether:sync-settings", editorBinding: binding, editorPreferences: preference })
    expect(parent.postMessage).not.toHaveBeenCalled()
    const request = { id: "fonts-1", targetId: "target-b", bootstrapRevision: 7, openRevision: 3 }
    fromHost({ type: "tether:open-editor-settings", ...request })
    expect(parent.postMessage).toHaveBeenCalledWith({ type: "tether:open-editor-settings-ack", ...request }, origin)
    const dialog = within(screen.getByRole("dialog"))
    const terminalFont = dialog.getByRole("combobox", { name: zhMessages.AppearanceSettings.fonts.terminal })
    fireEvent.keyDown(terminalFont, { key: "Enter" })
    fireEvent.click(screen.getByRole("option", { name: "JetBrains Mono" }))
    expect(screen.getByTestId("terminal-font")).toHaveTextContent("JetBrains Mono Variable")
    expect(dialog.queryByRole("combobox", { name: zhMessages.AppearanceSettings.fonts.interface })).not.toBeInTheDocument()
    fireEvent.click(dialog.getByRole("switch", { name: zhMessages.AppearanceSettings.fonts.wordWrap }))
    expect(parent.postMessage).toHaveBeenCalledWith({
      type: "tether:editor-preferences",
      editorBinding: binding,
      editorPreferences: { ...preference, wordWrap: true },
      initial: false,
    }, origin)
    const options = () => JSON.parse(screen.getByTestId("monaco-options").textContent!)
    expect(options()).toMatchObject({
      fontFamily: expect.stringContaining("Fira Code Variable"),
      fontSize: 18, fontLigatures: true, wordWrap: "on", mouseWheelZoom: true,
    })
    first.unmount()
    mount()
    expect(options()).toMatchObject({ fontSize: 18, wordWrap: "on", mouseWheelZoom: true })
    expect(screen.getByTestId("terminal-font")).toHaveTextContent("JetBrains Mono Variable")
  })

  it.each(["refresh_codeg_auth", "reopen_codeg_workbench"])(
    "preserves the full %s URL until the next document starts the font handshake",
    (action) => {
      mocks.realAppearance = true
      const previousUrl = window.location.href
      const binding = "b".repeat(32)
      const preference = { fontId: "fira-code", customFont: "", fontSize: 18, ligatures: true, wordWrap: true }
      const workspace = "/workspace?tether_home=1&tether_auth_recovery=1"
      const fromHost = (data: Record<string, unknown>) => act(() => {
        window.dispatchEvent(new MessageEvent("message", {
          source: window, origin: window.location.origin, data: { type: "tether:sync-settings", ...data },
        }))
      })
      function Probe() {
        return <output data-testid="restored-font">{JSON.stringify(useMonacoEditorOptions().baseOptions)}</output>
      }
      const mount = () => render(<AppearanceProvider><TetherSessionBridge /><Probe /></AppearanceProvider>)
      try {
        sessionStorage.setItem("tether_embedded_host", "1")
        window.history.replaceState(null, "", workspace)
        const first = mount()
        expect(window.location.hash).toBe("#tether_action=settings_ready")
        window.history.replaceState(null, "", workspace + "#tether_action=" + action)
        const recoveryUrl = window.location.href
        fromHost({ editorBindingVersion: 1 })
        expect(window.location.href).toBe(recoveryUrl)
        fromHost({ editorBinding: binding, editorPreferences: null })
        expect(window.location.href).toBe(recoveryUrl)
        first.unmount()

        const waiting = mount()
        expect(window.location.href).toBe(recoveryUrl)
        waiting.unmount()
        window.history.replaceState(null, "", workspace)
        const fresh = mount()
        expect(window.location.hash).toBe("#tether_action=settings_ready")
        fromHost({ editorBindingVersion: 1 })
        expect(window.location.hash).toBe("#tether_action=settings_ready&editor_binding=1")
        fromHost({ editorBinding: binding, editorPreferences: preference })
        expect(JSON.parse(screen.getByTestId("restored-font").textContent!)).toMatchObject({
          fontFamily: expect.stringContaining("Fira Code Variable"), fontSize: 18, wordWrap: "on",
        })
        fresh.unmount()
      } finally {
        sessionStorage.removeItem("tether_embedded_host")
        window.history.replaceState(null, "", previousUrl)
      }
    }
  )
})
