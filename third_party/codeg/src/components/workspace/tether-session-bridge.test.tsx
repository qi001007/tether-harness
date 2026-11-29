import { render, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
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
vi.mock("@/hooks/use-appearance", () => ({
  useAppearance: () => ({
    setThemeColor: mocks.setThemeColor,
    setZoomLevel: mocks.setZoomLevel,
    setChatAnimations: mocks.setChatAnimations,
    setChatContentWidth: mocks.setChatContentWidth,
  }),
}))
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

  it("syncs GeneralSettings (terminal shell, notifications, close behavior) and DelegationSettings via tether:sync-settings", async () => {
    mocks.isDesktop.mockReturnValue(true)
    render(<TetherSessionBridge />)

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "tether:sync-settings",
          locale: "zh_cn",
          theme: "dark",
          themeColor: "blue",
          zoomLevel: 100,
          chatAnimations: false,
          chatContentWidth: 960,
          defaultShell: "pwsh.exe",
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
    await waitFor(() =>
      expect(mocks.setDelegationSettings).toHaveBeenCalledWith({
        enabled: true,
        depth_limit: 3,
        completed_cache_max_mb: 512,
        agent_defaults: {},
      })
    )
  })
})
