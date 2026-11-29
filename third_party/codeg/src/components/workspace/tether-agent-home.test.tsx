import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import zhMessages from "@/i18n/messages/zh-CN.json"
import enMessages from "@/i18n/messages/en.json"

const mocks = vi.hoisted(() => ({
  project: { id: 7, kind: "project", name: "Selected", path: "D:/work/selected" },
  otherProject: { id: 8, kind: "project", name: "Other", path: "D:/work/other" },
  allFolders: [] as Array<{ id: number; kind: string; name: string; path: string }>,
  activeFolder: null as { id: number; kind: string; name: string; path: string } | null,
  requestedProjectId: null as number | null,
  requestedConfigTab: null as "agent" | "providers" | "mcp" | "skills" | null,
  agent: {
    agent_type: "codex",
    name: "Codex",
    enabled: true,
    available: true,
    env: {},
    distribution_type: "system",
  },
  openNewConversationTab: vi.fn(),
  openTerminalTab: vi.fn(),
  openSplitTerminals: vi.fn(),
  openConversations: vi.fn(),
  clearRequestedConfigTab: vi.fn(),
  listModelProviders: vi.fn(async () => []),
  createModelProvider: vi.fn(async () => ({ id: 99 })),
  acpPreflight: vi.fn(async () => ({
    agent_type: "codex",
    agent_name: "Codex",
    passed: true,
    checks: [],
    adapter: null,
  })),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}))
vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({ activeFolder: mocks.activeFolder }),
}))
vi.mock("@/contexts/tab-context", () => ({
  useTabActions: () => ({
    openNewConversationTab: mocks.openNewConversationTab,
    openTerminalTab: mocks.openTerminalTab,
    openSplitTerminals: mocks.openSplitTerminals,
  }),
  useTabStore: (selector: (state: unknown) => unknown) =>
    selector({
      tabs: [{ id: "tab-1", agentType: "codex" }],
      activeTabId: "tab-1",
    }),
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  useWorkbenchRoute: () => ({
    openConversations: mocks.openConversations,
    requestedAgentType: null,
    requestedProjectId: mocks.requestedProjectId,
    requestedTargetGroup: null,
    requestedConfigTab: mocks.requestedConfigTab,
    clearRequestedConfigTab: mocks.clearRequestedConfigTab,
  }),
}))
vi.mock("@/stores/app-workspace-store", () => ({
  useAppWorkspaceStore: (selector: (state: unknown) => unknown) =>
    selector({
      allFolders: mocks.allFolders,
    }),
}))
vi.mock("zustand/react/shallow", () => ({ useShallow: (selector: unknown) => selector }))
vi.mock("@/hooks/use-acp-agents", () => ({
  useAcpAgents: () => ({ agents: [mocks.agent], refresh: vi.fn() }),
}))
vi.mock("@/components/agent-icon", () => ({ AgentIcon: () => null }))
vi.mock("@/components/workbench/workbench-page-title", () => ({
  WorkbenchPageTitle: () => null,
}))
vi.mock("@/components/settings/deepseek-config-panel", () => ({
  DEEPSEEK_DEFAULT_BASE_URL: "https://api.deepseek.com/anthropic",
  DeepSeekConfigPanel: () => <div data-testid="inline-deepseek-config" />,
}))
vi.mock("@/components/settings/deepseek-model-list-editor", () => ({
  DeepSeekModelListEditor: () => <div data-testid="inline-deepseek-models" />,
}))
vi.mock("@/components/settings/qoder-config-panel", () => ({
  QoderConfigPanel: () => <div data-testid="inline-qoder-config" />,
}))
vi.mock("@/components/settings/antigravity-config-panel", () => ({
  AntigravityConfigPanel: () => <div data-testid="inline-antigravity-config" />,
}))
vi.mock("@/components/settings/cursor-config-panel", () => ({
  CursorConfigPanel: () => <div data-testid="inline-cursor-config" />,
}))
vi.mock("@/components/settings/model-provider-settings", () => ({
  ModelProviderSettings: ({ lockedAgentType }: { lockedAgentType?: string }) => (
    <div data-testid="inline-providers">{lockedAgentType ?? "all"}</div>
  ),
}))
vi.mock("@/components/settings/mcp-settings", () => ({
  McpSettings: () => <div data-testid="inline-mcp" />,
}))
vi.mock("@/components/settings/skills-settings", () => ({
  SkillsSettings: ({
    preferredAgentType,
  }: {
    preferredAgentType?: string | null
  }) => <div data-testid="inline-skills">{preferredAgentType ?? "all"}</div>,
}))
vi.mock("@/components/ui/dropdown-menu", async () => {
  return {
    DropdownMenu: ({ children }: { children: React.ReactNode }) => (
      <div>{children}</div>
    ),
    DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => (
      <>{children}</>
    ),
    DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
      <div>{children}</div>
    ),
    DropdownMenuItem: ({
      children,
      disabled,
      onSelect,
    }: {
      children: React.ReactNode
      disabled?: boolean
      onSelect?: () => void
    }) => (
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={() => onSelect?.()}
      >
        {children}
      </button>
    ),
    DropdownMenuSeparator: () => <hr />,
  }
})
vi.mock("@/lib/api", () => ({
  acpDetectAgentLocalVersion: vi.fn(),
  acpDownloadAgentBinary: vi.fn(),
  acpPreflight: mocks.acpPreflight,
  acpUpdateAgentConfig: vi.fn(),
  acpUpdateAgentPreferences: vi.fn(),
  acpUpdateSystemAgent: vi.fn(),
  codexPollDeviceCode: vi.fn(),
  codexRequestDeviceCode: vi.fn(),
  listModelProviders: mocks.listModelProviders,
  createModelProvider: mocks.createModelProvider,
}))

import { TetherAgentPage } from "./tether-agent-home"

function renderHome(locale: "zh-CN" | "en" = "zh-CN") {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? enMessages : zhMessages}
    >
      <TetherAgentPage />
    </NextIntlClientProvider>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete window.__tetherHostCapabilities
  window.history.replaceState({}, "", "/workspace")
  mocks.openNewConversationTab.mockReset()
  mocks.openTerminalTab.mockReset()
  mocks.openSplitTerminals.mockReset()
  mocks.openConversations.mockReset()
  mocks.clearRequestedConfigTab.mockReset()
  mocks.listModelProviders.mockReset()
  mocks.listModelProviders.mockResolvedValue([])
  mocks.createModelProvider.mockClear()
  mocks.acpPreflight.mockReset()
  mocks.acpPreflight.mockResolvedValue({
    agent_type: "codex",
    agent_name: "Codex",
    passed: true,
    checks: [],
    adapter: null,
  })
  mocks.toastError.mockReset()
  mocks.toastSuccess.mockReset()
  mocks.allFolders = [mocks.project, mocks.otherProject]
  mocks.activeFolder = mocks.project
  mocks.requestedProjectId = null
  mocks.requestedConfigTab = null
})

beforeEach(() => {
  mocks.allFolders = [mocks.project, mocks.otherProject]
  mocks.activeFolder = mocks.project
  mocks.requestedProjectId = null
  mocks.requestedConfigTab = null
})

describe("TetherAgentPage terminal tab & launch bridge", () => {
  it("opens a first-class Codeg Agent terminal tab on primary 终端 click", () => {
    renderHome()
    fireEvent.click(screen.getByRole("button", { name: "终端" }))

    expect(mocks.openTerminalTab).toHaveBeenCalledWith(
      mocks.project.id,
      mocks.project.path,
      {
        agentType: "codex",
        title: "Codex 终端",
        initialCommand: "codex",
      }
    )
    expect(mocks.openConversations).toHaveBeenCalledOnce()
    expect(mocks.openNewConversationTab).not.toHaveBeenCalled()
  })

  it("opens Blank terminal tab and native 分屏终端 without emitting Herdr hashes even when herdrAvailable is false", () => {
    window.__tetherHostCapabilities = { herdrAvailable: false }
    renderHome()
    fireEvent.click(screen.getByRole("menuitem", { name: /空白终端/ }))

    expect(mocks.openTerminalTab).toHaveBeenCalledWith(
      mocks.project.id,
      mocks.project.path,
      {
        agentType: "codex",
        title: "终端 · Selected",
      }
    )

    fireEvent.click(screen.getByRole("button", { name: "分屏终端" }))
    expect(mocks.openSplitTerminals).toHaveBeenCalledWith(
      mocks.project.id,
      mocks.project.path,
      {
        primary: {
          agentType: "codex",
          title: "Codex 终端",
          initialCommand: "codex",
        },
        secondary: {
          agentType: "codex",
          title: "终端 · Selected",
        },
      }
    )
    expect(window.location.hash).toBe("")
    expect(screen.queryByRole("menuitem", { name: /Herdr/ })).not.toBeInTheDocument()
  })

  it("uses the native sidebar's requested project for every launch mode including split terminals", () => {
    mocks.requestedProjectId = mocks.otherProject.id
    renderHome()

    fireEvent.click(screen.getByRole("button", { name: "终端" }))
    expect(mocks.openTerminalTab).toHaveBeenCalledWith(
      mocks.otherProject.id,
      mocks.otherProject.path,
      expect.objectContaining({ initialCommand: "codex" })
    )

    fireEvent.click(screen.getByRole("button", { name: "结构化" }))
    expect(mocks.openNewConversationTab).toHaveBeenCalledWith(
      mocks.otherProject.id,
      mocks.otherProject.path,
      { forceAgent: "codex" }
    )

    fireEvent.click(screen.getByRole("button", { name: "分屏终端" }))
    expect(mocks.openSplitTerminals).toHaveBeenCalledWith(
      mocks.otherProject.id,
      mocks.otherProject.path,
      expect.objectContaining({
        primary: expect.objectContaining({ initialCommand: "codex" }),
        secondary: expect.objectContaining({ title: "终端 · Other" }),
      })
    )
    expect(mocks.openConversations).toHaveBeenCalledTimes(3)
    expect(window.location.hash).toBe("")
  })

  it("keeps all launch modes disabled until a native project is selected", () => {
    mocks.activeFolder = null
    mocks.requestedProjectId = null
    renderHome()

    expect(screen.getByText("从左侧选择或打开一个项目。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "终端" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "分屏终端" })).toBeDisabled()
    expect(mocks.openNewConversationTab).not.toHaveBeenCalled()
    expect(mocks.openSplitTerminals).not.toHaveBeenCalled()
  })

  it("switches inline segmented tabs without mounting a nested drawer and renders read-only extensions overview", () => {
    window.__tetherHostCapabilities = {
      extensionsOverview: {
        readonly: true,
        sources: [
          {
            id: "codex",
            label: "Codex CLI",
            readonly: true,
            mcp_count: 2,
            mcp_servers: [{ name: "github", transport: "stdio" }],
            skills_count: 10,
          },
        ],
      },
    }
    renderHome()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("tab", { name: "认证与模型" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByText(/ChatGPT 账号登录/)).toBeInTheDocument()
    expect(screen.getByTestId("inline-providers")).toHaveTextContent("codex")

    fireEvent.click(screen.getByRole("tab", { name: "MCP 与 Skills" }))
    expect(screen.getByTestId("extensions-readonly-overview")).toBeInTheDocument()
    expect(screen.getByText("Codex CLI")).toBeInTheDocument()
    expect(screen.getByText("github")).toBeInTheDocument()
    expect(screen.getByTestId("inline-mcp")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Skills" }))
    expect(screen.getByTestId("inline-skills")).toBeInTheDocument()
  })

  it("wires canonical deepseek agent to inline DeepSeekConfigPanel, flags missing API key, and updates status from real acpPreflight", async () => {
    const prevAgent = mocks.agent
    mocks.agent = {
      agent_type: "deepseek",
      name: "DeepSeek Harness",
      enabled: true,
      available: true,
      env: {},
      distribution_type: "custom",
    }
    mocks.acpPreflight.mockResolvedValueOnce({
      agent_type: "deepseek",
      agent_name: "DeepSeek Harness",
      passed: false,
      checks: [{ check_id: "node", label: "Node", status: "fail", message: "Node missing", fixes: [] }],
      adapter: null,
    })
    try {
      renderHome()
      await waitFor(() => {
        expect(screen.getByText("预检未通过")).toBeInTheDocument()
      })
      expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()
      expect(screen.getByText("Node missing")).toBeInTheDocument()

      fireEvent.click(screen.getByRole("tab", { name: "认证与模型" }))
      expect(screen.getByTestId("inline-deepseek-config")).toBeInTheDocument()
      expect(screen.getByTestId("inline-deepseek-models")).toBeInTheDocument()
    } finally {
      mocks.agent = prevAgent
    }
  })

  it("allows deepseek structured launch when acpPreflight passes even for backend-configured keys", async () => {
    const prevAgent = mocks.agent
    mocks.agent = {
      agent_type: "deepseek",
      name: "DeepSeek Harness",
      enabled: true,
      available: true,
      env: {},
      distribution_type: "custom",
    }
    try {
      renderHome()
      await waitFor(() => {
        expect(mocks.acpPreflight).toHaveBeenCalledWith("deepseek", false)
      })
      expect(screen.getAllByText("需配置 API Key").length).toBeGreaterThanOrEqual(1)
      fireEvent.click(screen.getByRole("button", { name: "结构化" }))
      expect(mocks.openNewConversationTab).toHaveBeenCalledWith(
        mocks.project.id,
        mocks.project.path,
        { forceAgent: "deepseek" }
      )
    } finally {
      mocks.agent = prevAgent
    }
  })

  it("renders inline QoderConfigPanel when qoder agent is selected", async () => {
    const prevAgent = mocks.agent
    mocks.agent = {
      agent_type: "qoder",
      name: "Qoder",
      enabled: true,
      available: true,
      env: {},
      distribution_type: "system",
    }
    try {
      renderHome()
      fireEvent.click(screen.getByRole("tab", { name: "认证与模型" }))
      expect(await screen.findByTestId("inline-qoder-config")).toBeInTheDocument()
    } finally {
      mocks.agent = prevAgent
    }
  })

  it("renders English labels cleanly when locale switches to en", () => {
    renderHome("en")
    expect(screen.getByRole("button", { name: "Structured" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Terminal" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Split Terminals" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "Auth & Models" })).toBeInTheDocument()
  })

  it("surfaces verified local Magpie status read-only inside auth without one-click DSH patch writes", () => {
    window.__tetherHostCapabilities = {
      magpie: {
        installed: true,
        reachable: true,
        verified: true,
        running: true,
        url: "http://127.0.0.1:3425",
        openai_base_url: "http://127.0.0.1:3425/v1",
        models: ["gpt-6.2-sol"],
      },
    }
    renderHome()

    expect(screen.queryByRole("button", { name: "接入 Magpie" })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("tab", { name: "认证与模型" }))
    expect(screen.getByText("Magpie 本地网关已验证")).toBeInTheDocument()
    expect(screen.getByText("1 个模型可达")).toBeInTheDocument()
    expect(mocks.createModelProvider).not.toHaveBeenCalled()
  })

  it("passes selected agentType to SkillsSettings and launches Herdr from dropdown when available", () => {
    window.__tetherHostCapabilities = { herdrAvailable: true }
    ;(window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost = true
    try {
      renderHome()
      const herdrItem = screen.getByRole("menuitem", { name: /Herdr 多窗格终端/ })
      fireEvent.click(herdrItem)
      expect(window.location.hash).toContain("tether_action=open_herdr")
      expect(window.location.hash).toContain("agent_type=codex")

      fireEvent.click(screen.getByRole("tab", { name: "MCP 与 Skills" }))
      fireEvent.click(screen.getByRole("button", { name: "Skills" }))
      expect(screen.getByTestId("inline-skills")).toHaveTextContent("codex")
    } finally {
      delete (window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost
      try {
        window.sessionStorage.removeItem("tether_embedded_host")
      } catch {
        // ignore
      }
    }
  })

  it("toggles Magpie local gateway via host bridge switch inside auth tab", async () => {
    window.__tetherHostCapabilities = {
      magpie: {
        installed: true,
        reachable: false,
        gateway_detected: false,
        verified: false,
        running: false,
        url: "http://127.0.0.1:3425",
        openai_base_url: "http://127.0.0.1:3425/v1",
        models: [],
      },
    }
    ;(window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost = true
    try {
      renderHome()
      fireEvent.click(screen.getByRole("tab", { name: "认证与模型" }))
      expect(screen.getByTestId("magpie-gateway-card")).toBeInTheDocument()
      const toggle = screen.getByRole("switch", { name: "Magpie" })
      expect(toggle).not.toBeChecked()
      fireEvent.click(toggle)
      await waitFor(() => {
        expect(window.location.hash).toContain("tether_action=magpie_control")
        expect(window.location.hash).toContain("op=start")
      })
      const hashParams = new URLSearchParams(window.location.hash.slice(1))
      const reqId = hashParams.get("request_id")
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "tether:magpie-control",
            id: reqId,
            ok: true,
            status: {
              installed: true,
              reachable: true,
              gateway_detected: true,
              verified: false,
              running: false,
              url: "http://127.0.0.1:3425",
              openai_base_url: "http://127.0.0.1:3425/v1",
              models: [],
            },
          },
        })
      )
      await waitFor(() => {
        expect(screen.getByRole("switch", { name: "Magpie" })).toBeChecked()
      })
    } finally {
      delete (window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost
      try {
        window.sessionStorage.removeItem("tether_embedded_host")
      } catch {
        // ignore
      }
    }
  })
})
