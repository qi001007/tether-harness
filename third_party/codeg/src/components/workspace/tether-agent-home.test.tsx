import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { clearTasksFocus, peekTasksFocus } from "@/lib/workbench-focus"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import zhMessages from "@/i18n/messages/zh-CN.json"
import enMessages from "@/i18n/messages/en.json"
import type { ReactNode } from "react"
import type { AcpAgentInfo, PreflightResult } from "@/lib/types"

type MockAgent = Pick<AcpAgentInfo, "agent_type" | "name" | "enabled" | "available" | "env"> & {
  distribution_type: string
  installed_version?: string | null
}

const herdrProbe = vi.fn()
const herdrCapabilities = {
  herdr_installed: true, herdr_pending_panes: 1, herdr_empty_workspace: 1, herdr_native_agent_start: 1,
  herdr_work_mode_agents: ["codex", "qoder"],
}

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/transport")>(),
  getTransport: () => ({}),
}))

const mocks = vi.hoisted(() => ({
  project: { id: 7, kind: "project", name: "Selected", path: "D:/work/selected" },
  otherProject: { id: 8, kind: "project", name: "Other", path: "D:/work/other" },
  allFolders: [] as Array<{ id: number; kind: string; name: string; path: string }>,
  activeFolder: null as { id: number; kind: string; name: string; path: string } | null,
  requestedProjectId: null as number | null,
  requestedTargetGroup: null as string | null,
  requestedConfigTab: null as "agent" | "providers" | "mcp" | "skills" | null,
  agent: {
    agent_type: "codex",
    name: "Codex",
    enabled: true,
    available: true,
    env: {},
    distribution_type: "system",
  } as MockAgent,
  switchAgent: {
    agent_type: "codex",
    name: "Codex",
    enabled: true,
    available: true,
    env: {},
    distribution_type: "system",
  },
  includeSwitchAgent: false,
  extraAgents: [] as MockAgent[],
  openNewConversationTab: vi.fn(),
  openTerminalTab: vi.fn(),
  openSplitTerminals: vi.fn(),
  openHerdrTab: vi.fn(async () => true),
  openConversations: vi.fn(),
  setRoute: vi.fn(),
  clearRequestedConfigTab: vi.fn(),
  listModelProviders: vi.fn(async () => []),
  createModelProvider: vi.fn(async () => ({ id: 99 })),
  refreshAgents: vi.fn(async () => {}),
  acpListAgents: vi.fn<() => Promise<MockAgent[]>>(),
  acpUpdateSystemAgent: vi.fn(),
  acpPreflight: vi.fn<(agentType: string, forceRefresh?: boolean) => Promise<PreflightResult>>(
    async () => ({
      agent_type: "codex",
      agent_name: "Codex",
      passed: true,
      checks: [],
      adapter: null,
    })
  ),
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
    openHerdrTab: mocks.openHerdrTab,
  }),
  useTabStore: (selector: (state: unknown) => unknown) =>
    selector({
      tabs: [{ id: "tab-1", agentType: "codex" }],
      activeTabId: "tab-1",
    }),
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  useOptionalWorkbenchRoute: () => ({
    openConversations: mocks.openConversations,
  }),
  useWorkbenchRoute: () => ({
    setRoute: mocks.setRoute,
    openConversations: mocks.openConversations,
    requestedAgentType: null,
    requestedProjectId: mocks.requestedProjectId,
    requestedTargetGroup: mocks.requestedTargetGroup,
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
vi.mock("@/hooks/use-acp-agents", async () => {
  const { useMemo, useState } = await import("react")
  return {
    useAcpAgents: () => {
      const { agent, switchAgent, includeSwitchAgent, extraAgents } = mocks
      const fixture = useMemo(() => [
        agent,
        ...(includeSwitchAgent ? [switchAgent] : []),
        ...extraAgents,
      ], [agent, switchAgent, includeSwitchAgent, extraAgents])
      const [published, setPublished] = useState<{ fixture: MockAgent[]; agents: MockAgent[] }>()
      const roster = published?.fixture === fixture ? published.agents : fixture
      const agentsWithVersions = useMemo(() => roster.map((agent) => ({ installed_version: "1.0.0", ...agent })), [roster])
      return {
        agents: agentsWithVersions,
        refresh: mocks.refreshAgents,
        refreshRoster: async () => {
          const agents = await mocks.acpListAgents()
          setPublished({ fixture, agents })
          return agents
        },
      }
    },
  }
})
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
  acpListAgents: mocks.acpListAgents,
  acpPreflight: mocks.acpPreflight,
  acpUpdateAgentConfig: vi.fn(),
  acpUpdateAgentPreferences: vi.fn(),
  acpUpdateSystemAgent: mocks.acpUpdateSystemAgent,
  codexPollDeviceCode: vi.fn(),
  codexRequestDeviceCode: vi.fn(),
  listModelProviders: mocks.listModelProviders,
  createModelProvider: mocks.createModelProvider,
}))

import { TetherAgentPage, __resetPreflightRuntime } from "./tether-agent-home"

function renderHome(locale: "zh-CN" | "en" = "zh-CN") {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? enMessages : zhMessages}
    >
      {children}
    </NextIntlClientProvider>
  )
  const view = render(<TetherAgentPage />, { wrapper })
  return { ...view, rerender: () => view.rerender(<TetherAgentPage />) }
}

afterEach(() => {
  cleanup()
  __resetPreflightRuntime()
  vi.unstubAllGlobals()
  delete window.__tetherHostCapabilities
  window.history.replaceState({}, "", "/workspace")
  mocks.openNewConversationTab.mockReset().mockReturnValue({ tabId: "draft-1" })
  mocks.openTerminalTab.mockReset()
  mocks.openSplitTerminals.mockReset()
  mocks.openHerdrTab.mockReset()
  mocks.openHerdrTab.mockResolvedValue(true)
  mocks.openConversations.mockReset()
  mocks.clearRequestedConfigTab.mockReset()
  mocks.listModelProviders.mockReset()
  mocks.listModelProviders.mockResolvedValue([])
  mocks.createModelProvider.mockClear()
  mocks.refreshAgents.mockReset()
  mocks.acpListAgents.mockReset()
  mocks.acpUpdateSystemAgent.mockReset()
  mocks.extraAgents = []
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
  mocks.requestedProjectId = mocks.project.id
  mocks.requestedTargetGroup = null
  mocks.requestedConfigTab = null
})

beforeEach(() => {
  herdrProbe.mockReset().mockReturnValue(herdrCapabilities)
  const listeners = new Set<(reply: unknown) => void>()
  vi.stubGlobal("__tetherHerdrBridge", {
    send(request: { id: string }) {
      const data = herdrProbe(request)
      for (const listener of listeners) listener({ id: request.id, ok: true, data })
    },
    onReply(listener: (reply: unknown) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  mocks.acpListAgents.mockImplementation(async () => [
    mocks.agent,
    ...(mocks.includeSwitchAgent ? [mocks.switchAgent] : []),
    ...mocks.extraAgents,
  ])
  mocks.allFolders = [mocks.project, mocks.otherProject]
  mocks.activeFolder = mocks.project
  mocks.requestedProjectId = mocks.project.id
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

    fireEvent.click(screen.getByRole("menuitem", { name: /分屏终端/ }))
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
    expect(screen.queryByRole("button", { name: /Herdr/ })).not.toBeInTheDocument()
  })

  it("uses the native sidebar's requested project for every launch mode including split terminals", async () => {
    mocks.requestedProjectId = mocks.otherProject.id
    mocks.requestedTargetGroup = "split-b"
    renderHome()

    fireEvent.click(screen.getByRole("button", { name: "终端" }))
    expect(mocks.openTerminalTab).toHaveBeenCalledWith(
      mocks.otherProject.id,
      mocks.otherProject.path,
      expect.objectContaining({ initialCommand: "codex" })
    )

    // Structured launch only unlocks once the real preflight reports passed.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole("button", { name: "结构化" }))
    expect(mocks.openNewConversationTab).toHaveBeenCalledWith(
      mocks.otherProject.id,
      mocks.otherProject.path,
      { forceAgent: "codex", targetGroup: "split-b" }
    )

    fireEvent.click(screen.getByRole("menuitem", { name: /分屏终端/ }))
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

  it("opens the native task board on the selected Super Agent project", () => {
    mocks.requestedProjectId = mocks.otherProject.id
    renderHome()
    fireEvent.click(screen.getByRole("radio", { name: "Super Agent" }))
    fireEvent.click(screen.getByRole("button", { name: "项目任务看板" }))
    expect(mocks.setRoute).toHaveBeenCalledWith("tasks")
    expect(peekTasksFocus()?.folderId).toBe(mocks.otherProject.id)
    clearTasksFocus(peekTasksFocus())
  })

  it("keeps all launch modes disabled until a native project is selected", () => {
    mocks.activeFolder = mocks.project
    mocks.requestedProjectId = null
    renderHome()

    expect(screen.getByText("从左侧选择或打开一个项目。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "终端" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "更多终端选项" })).toBeDisabled()
    expect(mocks.openNewConversationTab).not.toHaveBeenCalled()
    expect(mocks.openSplitTerminals).not.toHaveBeenCalled()
  })

  it("opens the configuration file overview inline and distinguishes scan results", async () => {
    const scope = "当前设备的配置文件，不包含会话动态注入的工具"
    window.__tetherHostCapabilities = {
      extensionsOverview: {
        readonly: true,
        sources: [
          {
            id: "codex",
            label: "Codex CLI",
            readonly: true,
            mcp_count: 2,
            mcp_servers: [{ name: "github" }, { name: "node_repl" }],
            skills_count: 10,
          },
          { id: "dsh", label: "DSH", config_present: false, mcp_count: 0, skills_count: 0 },
          { id: "qoder", label: "Qoder CLI", config_present: true, mcp_scan_error: true, mcp_count: 0, skills_count: 3 },
          { id: "claude_code", label: "Claude CLI", config_present: true, mcp_count: 8, skills_scan_error: true, skills_count: 0,
            mcp_servers: Array.from({ length: 8 }, (_, i) => ({ name: `server-${i + 1}` })) },
          { id: "antigravity", label: "Antigravity", config_present: false, skills_scan_error: true, mcp_count: 0, skills_count: 0 },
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
    const overview = within(screen.getByTestId("extensions-readonly-overview"))
    const toggle = overview.getByRole("button", { name: "配置文件总览" })
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(overview.queryByText("Codex CLI")).not.toBeInTheDocument()
    fireEvent.focus(overview.getByRole("button", { name: scope }))
    expect(await screen.findByRole("tooltip")).toHaveTextContent(scope)
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    const scrollArea = overview.getByRole("region", { name: "配置文件总览" })
    expect(scrollArea).toHaveClass("max-h-64", "overflow-y-auto")
    const fold = scrollArea.closest<HTMLElement>("[data-slot=collapsible-content]")!
    expect(fold).toHaveClass("reply-fold-body", "reply-fold-enter")

    const card = (label: string) => within(overview.getByText(label).parentElement!)
    expect(card("Codex CLI").getByText("2 条 MCP 配置")).toBeInTheDocument()
    expect(card("Codex CLI").getByText("github")).toBeInTheDocument()
    expect(card("DSH").getByText("未检测到")).toBeInTheDocument()
    expect(card("Qoder CLI").getByText("MCP · 未完整读取")).toBeInTheDocument()
    expect(card("Qoder CLI").getByText("3 条 Skills 配置")).toBeInTheDocument()
    const claude = card("Claude CLI")
    expect(claude.getByText("Skills · 未完整读取")).toBeInTheDocument()
    expect(claude.getByText("8 条 MCP 配置")).toBeInTheDocument()
    expect(claude.getByText("server-6")).toBeInTheDocument()
    expect(claude.queryByText("server-7")).not.toBeInTheDocument()
    expect(claude.getByText("+2")).toBeInTheDocument()
    expect(card("Antigravity").getByText("Skills · 未完整读取")).toBeInTheDocument()
    expect(overview.queryByText(/^0 条/)).not.toBeInTheDocument()

    // Give jsdom the shared stylesheet's exit animation so the real presence
    // control retains the scroll area until animationend.
    fold.style.animationName = "reply-fold-close"
    fold.style.animationDuration = "160ms"
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(fold).toHaveAttribute("data-state", "closed")
    expect(scrollArea).toBeInTheDocument()
    fireEvent.animationEnd(fold)
    expect(scrollArea).not.toBeInTheDocument()
    expect(screen.getByTestId("inline-mcp")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Skills" }))
    expect(screen.getByTestId("inline-skills")).toBeInTheDocument()
  })

  it("runs ACP preflight for DeepSeek and opens its inline configuration", async () => {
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
        expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
      })
      expect(mocks.acpPreflight).toHaveBeenCalledWith("deepseek", false)
      expect(screen.queryByText("预检未通过")).not.toBeInTheDocument()
      expect(screen.getByRole("button", { name: "前往认证与模型" })).toBeInTheDocument()

      fireEvent.click(screen.getByRole("tab", { name: "认证与模型" }))
      expect(screen.getByTestId("inline-deepseek-config")).toBeInTheDocument()
      expect(screen.getByTestId("inline-deepseek-models")).toBeInTheDocument()
      expect(
        screen.getByText("填写 DEEPSEEK_API_KEY 并保存即可启用 DeepSeek Harness 对话与模型切换。")
      ).toBeInTheDocument()
    } finally {
      mocks.agent = prevAgent
    }
  })

  it("opens a structured DeepSeek conversation after ACP preflight passes", async () => {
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
        expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
      })
      expect(mocks.acpPreflight).toHaveBeenCalledWith("deepseek", false)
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

  it.each([
    { available: false, key: "", status: "目标平台不支持" },
    { available: true, key: "", status: "需配置 API Key" },
    { available: true, key: "test-key", status: "可用" },
  ])("shows DeepSeek status $status before selection", async ({ available, key, status }) => {
    mocks.extraAgents = [{
      ...mocks.agent,
      agent_type: "deepseek",
      name: "DeepSeek Harness",
      available,
      env: { DEEPSEEK_API_KEY: key },
    }]
    renderHome()

    const codex = screen.getByRole("button", { name: "Codex" })
    const deepseek = screen.getByRole("button", { name: /^DeepSeek Harness/ })
    await waitFor(() => expect(within(codex).getByTitle("可用")).toBeInTheDocument())
    expect(codex).toHaveAttribute("data-active", "true")
    if (available) {
      expect(await within(deepseek).findByTitle(status)).toBeInTheDocument()
      expect(mocks.acpPreflight).toHaveBeenCalledWith("deepseek", false)
    } else {
      expect(within(deepseek).getByText(status)).toBeInTheDocument()
      expect(mocks.acpPreflight.mock.calls).toEqual([["codex", false]])
    }

    fireEvent.click(deepseek)
    expect(screen.getAllByText(status).length).toBeGreaterThan(0)
  })

  it("keeps disabled user-defined agents in the launch directory without enabling launch", async () => {
    mocks.extraAgents = [{
      ...mocks.agent, agent_type: "custom:team-review", name: "Team Review", enabled: false,
    }]
    renderHome("en")
    const custom = screen.getByRole("button", { name: /Team Review.*Disabled/ })
    fireEvent.click(custom)
    expect(screen.getByRole("button", { name: "Structured" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Terminal" })).toBeDisabled()
    await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalled())
    expect(mocks.acpPreflight).not.toHaveBeenCalledWith("custom:team-review", expect.anything())
  })
  it("does not show a passed preflight as ready when no structured runtime was found", async () => {
    const previous = mocks.agent
    mocks.agent = { ...previous, installed_version: null }
    try {
      renderHome("en")
      await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalledWith("codex", false))
      expect(screen.getByRole("button", { name: "Structured" })).toBeDisabled()
      expect(screen.queryByText("Ready", { exact: true })).not.toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Terminal" })).toBeEnabled()
    } finally {
      mocks.agent = previous
    }
  })

  it("keeps structured launch closed and launches nothing while preflight is pending or fails", async () => {
    let resolvePreflight: ((value: PreflightResult) => void) | null = null
    mocks.acpPreflight.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreflight = resolve
        })
    )
    renderHome()

    // Pending: the probe has started but has not answered yet.
    await waitFor(() => {
      expect(mocks.acpPreflight).toHaveBeenCalledWith("codex", false)
    })
    const structured = screen.getByRole("button", { name: "结构化" })
    expect(structured).toBeDisabled()
    expect(screen.queryByText("预检未通过")).not.toBeInTheDocument()
    expect(screen.queryByTitle("预检未通过")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Codex" }).querySelector(
      '[class~="bg-muted-foreground/35"]'
    )).toBeInTheDocument()
    fireEvent.click(structured)
    expect(mocks.openNewConversationTab).not.toHaveBeenCalled()

    // Failed: a real answer that is not a pass keeps the entry closed.
    resolvePreflight!({
      agent_type: "codex",
      agent_name: "Codex",
      passed: false,
      checks: [],
      adapter: null,
    })
    await waitFor(() => {
      expect(screen.getByText("预检未通过")).toBeInTheDocument()
    })
    expect(structured).toBeDisabled()
    fireEvent.click(structured)
    expect(mocks.openNewConversationTab).not.toHaveBeenCalled()
  })

  it("probes all installed agents on entry and keeps another agent's probe alive during selection changes", async () => {
    const prevSwitchAgent = mocks.switchAgent
    const prevIncludeSwitchAgent = mocks.includeSwitchAgent
    mocks.switchAgent = {
      agent_type: "open_code",
      name: "OpenCode",
      enabled: true,
      available: true,
      env: {},
      distribution_type: "system",
    }
    mocks.includeSwitchAgent = true
    let resolveOpenCode: ((value: PreflightResult) => void) | null = null
    mocks.acpPreflight.mockImplementation((agentType: string) => {
      if (agentType !== "open_code") {
        return Promise.resolve({
          agent_type: agentType,
          agent_name: agentType,
          passed: true,
          checks: [],
          adapter: null,
        })
      }
      return new Promise((resolve) => {
        resolveOpenCode = resolve
      })
    })
    try {
      renderHome()
      await waitFor(() => {
        expect(mocks.acpPreflight.mock.calls).toEqual([
          ["codex", false],
          ["open_code", false],
        ])
      })
      const codex = screen.getByRole("button", { name: "Codex" })
      const openCode = screen.getByRole("button", { name: "OpenCode" })
      expect(within(codex).getByTitle("可用")).toBeInTheDocument()
      expect(within(openCode).queryByTitle("可用")).not.toBeInTheDocument()
      fireEvent.click(openCode)
      expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()
      fireEvent.click(codex)

      resolveOpenCode!({
        agent_type: "open_code",
        agent_name: "OpenCode",
        passed: true,
        checks: [],
        adapter: null,
      })
      await waitFor(() => {
        expect(within(openCode).getByTitle("可用")).toBeInTheDocument()
      })
      fireEvent.click(openCode)
      expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(2)
    } finally {
      mocks.switchAgent = prevSwitchAgent
      mocks.includeSwitchAgent = prevIncludeSwitchAgent
    }
  })

  it.each([
    { enabled: false, available: true },
    { enabled: true, available: false },
  ])("skips agents with eligibility $enabled/$available on entry and refresh", async (status) => {
    const previousAgent = mocks.switchAgent
    mocks.switchAgent = { ...previousAgent, agent_type: "open_code", name: "OpenCode", ...status }
    mocks.includeSwitchAgent = true
    try {
      renderHome()
      await waitFor(() => expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled())
      fireEvent.click(screen.getByRole("button", { name: "刷新" }))
      await waitFor(() => {
        expect(mocks.acpPreflight.mock.calls).toEqual([["codex", false], ["codex", true]])
      })
    } finally {
      mocks.switchAgent = previousAgent
      mocks.includeSwitchAgent = false
    }
  })

  it("refreshes the roster and force-probes it without accepting superseded results", async () => {
    const previousAgent = mocks.switchAgent
    let resolveInitialProbe: ((value: PreflightResult) => void) | null = null
    let resolveRegistry: ((agents: MockAgent[]) => void) | null = null
    mocks.acpPreflight.mockImplementationOnce(
      () => new Promise((resolve) => { resolveInitialProbe = resolve })
    )
    mocks.acpListAgents.mockImplementationOnce(
      () => new Promise((resolve) => { resolveRegistry = resolve })
    )
    try {
      const view = renderHome()
      await waitFor(() => {
        expect(mocks.acpPreflight).toHaveBeenCalledWith("codex", false)
      })
      const refreshButton = screen.getByRole("button", { name: "刷新" })
      fireEvent.click(refreshButton)
      expect(refreshButton).toBeDisabled()
      expect(refreshButton).toHaveAttribute("aria-busy", "true")
      expect(refreshButton.querySelector("svg")).toHaveClass("motion-safe:animate-spin")
      expect(mocks.acpListAgents).toHaveBeenCalledOnce()
      expect(mocks.refreshAgents).toHaveBeenCalledOnce()
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(1)
      resolveRegistry!([
        mocks.agent,
        { ...previousAgent, agent_type: "open_code", name: "OpenCode" },
      ])

      await waitFor(() => {
        const openCode = screen.getByRole("button", { name: "OpenCode" })
        expect(within(openCode).getByTitle("可用")).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
      })
      expect(mocks.acpPreflight.mock.calls).toEqual([
        ["codex", false],
        ["codex", true],
        ["open_code", true],
      ])
      await act(async () => {
        resolveInitialProbe!({
          agent_type: "codex",
          agent_name: "Codex",
          passed: false,
          checks: [],
          adapter: null,
        })
      })
      expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
      expect(screen.queryByTitle("预检未通过")).not.toBeInTheDocument()
      expect(refreshButton).toBeEnabled()
      expect(screen.queryByRole("button", { name: "Qoder" })).not.toBeInTheDocument()
      mocks.switchAgent = { ...previousAgent, agent_type: "qoder", name: "Qoder" }
      mocks.includeSwitchAgent = true
      view.rerender()
      expect(screen.getByRole("button", { name: "Qoder" })).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "OpenCode" })).not.toBeInTheDocument()
    } finally {
      mocks.switchAgent = previousAgent
      mocks.includeSwitchAgent = false
    }
  })

  it("bounds initial and refresh preflight concurrency and keeps refresh disabled until the last check", async () => {
    mocks.extraAgents = ["Alpha", "Beta", "Gamma"].map((name) => ({
      ...mocks.agent,
      agent_type: name.toLowerCase(),
      name,
    }))
    const finishProbes: Array<() => void> = []
    mocks.acpPreflight.mockImplementation((agentType) => new Promise((resolve) => {
      finishProbes.push(() => resolve({
        agent_type: agentType,
        agent_name: agentType,
        passed: true,
        checks: [],
        adapter: null,
      }))
    }))
    renderHome()
    await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalledTimes(3))
    await act(async () => finishProbes.shift()!())
    expect(mocks.acpPreflight).toHaveBeenCalledTimes(4)
    await act(async () => finishProbes.splice(0).forEach((finish) => finish()))

    const refreshButton = screen.getByRole("button", { name: "刷新" })
    fireEvent.click(refreshButton)
    await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalledTimes(7))
    expect(refreshButton).toBeDisabled()
    fireEvent.click(refreshButton)
    expect(mocks.acpListAgents).toHaveBeenCalledOnce()
    await act(async () => finishProbes.shift()!())
    expect(mocks.acpPreflight).toHaveBeenCalledTimes(8)
    await act(async () => finishProbes.splice(0, 2).forEach((finish) => finish()))
    expect(refreshButton).toBeDisabled()
    await act(async () => finishProbes.shift()!())
    expect(refreshButton).toBeEnabled()
    expect(mocks.acpPreflight.mock.calls.slice(4).every(([, force]) => force)).toBe(true)
  })

  it("keeps the previous roster and verdict when refresh fails and shows one error", async () => {
    mocks.acpListAgents.mockRejectedValueOnce(new Error("Service unavailable"))
    renderHome()
    await waitFor(() => expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled())

    const refreshButton = screen.getByRole("button", { name: "刷新" })
    fireEvent.click(refreshButton)
    await waitFor(() => expect(refreshButton).toBeEnabled())
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("加载失败：Service unavailable")
    expect(mocks.acpPreflight.mock.calls).toEqual([["codex", false]])
    expect(within(screen.getByRole("button", { name: "Codex" })).getByTitle("可用")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
  })

  it("keeps a transport failure neutral and leaves structured launch disabled", async () => {
    let rejectProbe: ((reason: unknown) => void) | null = null
    mocks.acpPreflight.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectProbe = reject
        })
    )
    renderHome()
    await waitFor(() => {
      expect(mocks.acpPreflight).toHaveBeenCalledWith("codex", false)
    })
    expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()

    await act(async () => {
      rejectProbe!(new Error("probe could not start"))
    })
    expect(screen.queryByText("预检未通过")).not.toBeInTheDocument()
    expect(screen.queryByTitle("预检未通过")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()
  })

  it("keeps the previous verdict when a refresh preflight fails or times out", async () => {
    renderHome()
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
    })
    expect(mocks.acpPreflight).toHaveBeenLastCalledWith("codex", false)

    mocks.acpPreflight.mockRejectedValueOnce(new Error("probe timed out"))
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled()
    })

    expect(mocks.acpPreflight).toHaveBeenLastCalledWith("codex", true)
    // A transport failure must not erase the earlier pass.
    expect(screen.getByRole("button", { name: "结构化" })).toBeEnabled()
    expect(screen.queryByText("预检未通过")).not.toBeInTheDocument()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it("reuses one preflight queue across mounts instead of doubling concurrency", async () => {
    const prevExtra = mocks.extraAgents
    mocks.extraAgents = ["Alpha", "Beta"].map((name) => ({
      ...mocks.agent,
      agent_type: name.toLowerCase(),
      name,
    }))
    const finishProbes: Array<() => void> = []
    mocks.acpPreflight.mockImplementation(
      (agentType: string) =>
        new Promise((resolve) => {
          finishProbes.push(() =>
            resolve({
              agent_type: agentType,
              agent_name: agentType,
              passed: true,
              checks: [],
              adapter: null,
            })
          )
        })
    )
    try {
      const first = renderHome()
      await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalledTimes(3))
      first.unmount()

      renderHome()
      await act(async () => {})
      // Re-entry reuses the three in-flight probes instead of starting three more.
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(3)

      await act(async () =>
        finishProbes.splice(0).forEach((finish) => finish())
      )
    } finally {
      mocks.extraAgents = prevExtra
    }
  })

  it("does not dispatch probes that were still queued when the page unmounted", async () => {
    const prevExtra = mocks.extraAgents
    mocks.extraAgents = ["Alpha", "Beta", "Gamma"].map((name) => ({
      ...mocks.agent,
      agent_type: name.toLowerCase(),
      name,
    }))
    const finishProbes: Array<() => void> = []
    mocks.acpPreflight.mockImplementation(
      (agentType: string) =>
        new Promise((resolve) => {
          finishProbes.push(() =>
            resolve({
              agent_type: agentType,
              agent_name: agentType,
              passed: true,
              checks: [],
              adapter: null,
            })
          )
        })
    )
    try {
      const view = renderHome()
      await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalledTimes(3))
      view.unmount()

      // Free one slot; the probe that was still queued must not start now.
      await act(async () => finishProbes.shift()!())
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(3)

      await act(async () =>
        finishProbes.splice(0).forEach((finish) => finish())
      )
    } finally {
      mocks.extraAgents = prevExtra
    }
  })

  it("does not enqueue preflights when the roster arrives after unmount", async () => {
    let resolveList: ((agents: MockAgent[]) => void) | null = null
    mocks.acpListAgents.mockImplementationOnce(
      () => new Promise<MockAgent[]>((resolve) => { resolveList = resolve })
    )
    const view = renderHome()
    await waitFor(() =>
      expect(mocks.acpPreflight).toHaveBeenCalledWith("codex", false)
    )

    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(mocks.acpListAgents).toHaveBeenCalledOnce()
    view.unmount()

    await act(async () => resolveList!([mocks.agent]))
    // Only the initial probe ran; the dead instance must not start a refresh probe.
    expect(mocks.acpPreflight).toHaveBeenCalledTimes(1)
  })

  it("does not enqueue a new preflight when an update finishes after unmount", async () => {
    let finishInstall!: () => void
    mocks.acpUpdateSystemAgent.mockReturnValueOnce(
      new Promise<void>((resolve) => { finishInstall = resolve })
    )
    mocks.acpPreflight.mockResolvedValueOnce({
      agent_type: "codex",
      agent_name: "Codex",
      passed: false,
      checks: [],
      adapter: null,
    })
    const view = renderHome()
    fireEvent.click(await screen.findByRole("button", { name: "更新" }))
    expect(mocks.acpUpdateSystemAgent).toHaveBeenCalledOnce()
    view.unmount()

    await act(async () => finishInstall())
    expect(mocks.acpPreflight.mock.calls).toEqual([["codex", false]])
  })

  it("only cancels queued probes when the last subscribed instance unmounts", async () => {
    const prevExtra = mocks.extraAgents
    mocks.extraAgents = ["Alpha", "Beta", "Gamma"].map((name) => ({
      ...mocks.agent,
      agent_type: name.toLowerCase(),
      name,
    }))
    const finishProbes: Array<() => void> = []
    mocks.acpPreflight.mockImplementation(
      (agentType: string) =>
        new Promise((resolve) => {
          finishProbes.push(() =>
            resolve({
              agent_type: agentType,
              agent_name: agentType,
              passed: true,
              checks: [],
              adapter: null,
            })
          )
        })
    )
    try {
      const first = renderHome()
      const second = renderHome()
      await waitFor(() => expect(mocks.acpPreflight).toHaveBeenCalledTimes(3))

      // Queue a forced Codex probe on the first instance. The second instance
      // subscribed to Codex before the forced probe replaced the pending one.
      const firstPage = within(first.container)
      await act(async () => fireEvent.click(firstPage.getByRole("button", { name: "检测" })))
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(3)
      first.unmount()
      // The queued fourth probe is still subscribed by the second instance, so
      // freeing a slot must still dispatch it instead of cancelling it.
      await act(async () => finishProbes.shift()!())
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(4)
      expect(mocks.acpPreflight).toHaveBeenLastCalledWith("gamma", false)
      await act(async () => finishProbes.shift()!())
      expect(mocks.acpPreflight).toHaveBeenCalledTimes(5)
      expect(mocks.acpPreflight).toHaveBeenLastCalledWith("codex", true)

      await act(async () =>
        finishProbes.splice(0).forEach((finish) => finish())
      )
      const secondPage = within(second.container)
      expect(secondPage.getByRole("button", { name: "结构化" })).toBeEnabled()
      fireEvent.click(secondPage.getByRole("button", { name: "Gamma" }))
      expect(secondPage.getByRole("button", { name: "结构化" })).toBeEnabled()
    } finally {
      mocks.extraAgents = prevExtra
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
    expect(screen.getByRole("menuitem", { name: "Split Terminals" })).toBeInTheDocument()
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

  it("explains unavailable work modes and ACP-only agents before Herdr launch", async () => {
    const previousAgent = mocks.agent
    mocks.agent = { ...previousAgent, agent_type: "claude_code", name: "Claude Code" }
    mocks.extraAgents = [
      { ...previousAgent, agent_type: "deepseek", name: "DeepSeek Harness" },
    ]
    mocks.acpPreflight.mockResolvedValue({
      agent_type: "claude_code",
      agent_name: "Claude Code",
      passed: false,
      checks: [],
      adapter: {
        adapter_package: "@agentclientprotocol/claude-agent-acp",
        adapter_cmd: "claude-agent-acp",
        adapter_installed: false,
        native_cmd: "claude",
        native_label: "Claude Code CLI",
        native_path: null,
        shared_config_dir: "~/.claude",
        docs_url: "",
      },
    })
    ;(window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost = true
    try {
      renderHome()
      await screen.findByText("预检未通过")
      const claude = await screen.findByRole("button", { name: "Herdr" })
      await waitFor(() => expect(claude).toHaveAttribute("title", "此 Agent 暂不支持 Herdr 工作模式"))
      expect(claude).toBeDisabled()
      fireEvent.click(claude)

      fireEvent.click(screen.getByRole("button", { name: /DeepSeek Harness/ }))
      const deepseek = await screen.findByRole("button", { name: "Herdr" })
      expect(deepseek).toBeDisabled()
      expect(deepseek).toHaveAttribute("title", "此 Agent 不支持 Herdr 交互终端")
      expect(mocks.openHerdrTab).not.toHaveBeenCalled()
    } finally {
      mocks.agent = previousAgent
      delete (window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost
    }
  })

  it("passes selected agentType to SkillsSettings and opens a native Herdr tab from the home button when available", async () => {
    window.__tetherHostCapabilities = { herdrAvailable: true }
    ;(window as unknown as { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost = true
    try {
      renderHome()
      const herdrButton = await screen.findByRole("button", { name: "Herdr" })
      expect(herdrButton).toBeEnabled()
      expect(herdrProbe).toHaveBeenCalledWith({
        id: expect.any(String),
        action: "poll",
        args: { capabilities: true },
      })
      fireEvent.click(herdrButton)
      expect(mocks.openHerdrTab).toHaveBeenCalledWith(
        mocks.project.id,
        mocks.project.path,
        "codex",
        undefined,
        expect.objectContaining({ id: "default" })
      )
      expect(window.location.hash).toBe("")
      await waitFor(() => expect(mocks.openConversations).toHaveBeenCalledOnce())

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

  it("opens the installed Antigravity CLI through the target without installing a second ACP server", async () => {
    const previousAgent = mocks.agent
    mocks.agent = { ...previousAgent, agent_type: "antigravity", name: "Google Antigravity",
      available: false, distribution_type: "binary" }
    vi.stubGlobal("__tetherEmbeddedHost", true)
    const path = "C:/Tools/Antigravity/agy.exe"
    const calls = vi.fn()
    const listeners = new Set<(reply: unknown) => void>()
    vi.stubGlobal("__tetherNodeCliBridge", {
      send(request: { id: string; command: string; args: unknown }) {
        calls(request.command, request.args)
        for (const listener of listeners) listener({
          id: request.id, ok: true, data: request.command === "list" ? [{
            id: "antigravity", name: "Google Antigravity", available: true,
            antigravity: { cli_path: path, ide_path: "", legacy_acp_path: "", install_dir: "" },
          }] : { terminalId: "0123456789abcdef01234567" },
        })
      },
      onReply(listener: (reply: unknown) => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
    try {
      renderHome("en")
      expect(await screen.findByText(path)).toBeInTheDocument()
      expect(screen.getByText("CLI installed")).toBeInTheDocument()
      expect(screen.getByTitle("Terminal available · Structured sessions unavailable")).toBeInTheDocument()
      expect(screen.queryByText("CLI only")).not.toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Select agy executable" })).toBeEnabled()
      expect(screen.queryByRole("button", { name: /^Install$/ })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole("button", { name: /^Terminal$/ }))
      expect(calls).toHaveBeenCalledWith("open", {
        agentId: "antigravity", cwd: mocks.project.path, folderId: mocks.project.id,
      })
      expect(mocks.openTerminalTab).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole("tab", { name: "Auth & Models" }))
      expect(screen.queryByTestId("inline-antigravity-config")).not.toBeInTheDocument()
      expect(screen.getByText("Sign-in unverified")).toBeInTheDocument()
      fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }))
      expect(calls).toHaveBeenCalledWith("antigravity_login", {})
      await waitFor(() => expect(mocks.openTerminalTab).toHaveBeenCalledWith(0, "", {
        agentType: "antigravity",
        title: "Antigravity sign-in",
        antigravityLoginSession: "0123456789abcdef01234567",
      }))
      expect(mocks.openConversations).toHaveBeenCalledTimes(1)
    } finally {
      mocks.agent = previousAgent
      window.sessionStorage.removeItem("tether_embedded_host")
    }
  })

  it("shows the Herdr upgrade state when the Node capability explicitly disables native start", async () => {
    herdrProbe.mockReturnValue({ ...herdrCapabilities, herdr_native_agent_start: 0 })
    vi.stubGlobal("__tetherEmbeddedHost", true)
    try {
      renderHome("en")
      expect(await screen.findByRole("button", { name: /Herdr.*Update the target Node/ })).toBeDisabled()
      expect(mocks.openHerdrTab).not.toHaveBeenCalled()
    } finally {
      window.sessionStorage.removeItem("tether_embedded_host")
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

  it("keeps Copilot in one CLI row while recovering its selected path and opening the sign-in terminal", async () => {
    let platform: "win32" | "darwin" = "win32"
    let selectedPath = "C:/old/copilot.exe"
    let installed = false
    const requests: Array<{ fresh?: boolean }> = []
    const send = vi.fn()
    const listeners = new Set<(reply: unknown) => void>()
    window.__tetherNodeCliBridge = {
      send: ({ id, command, args }) => {
        send(command, args)
        if (command === "reset_cli" || command === "open") {
          if (command === "reset_cli") {
            selectedPath = ""
            installed = true
          }
          queueMicrotask(() => listeners.forEach((listener) => listener({ id, ok: true })))
          return
        }
        if (command !== "list") throw new Error("opening the catalog must not start an agent")
        requests.push({ fresh: args.fresh === true })
        queueMicrotask(() => listeners.forEach((listener) => listener({ id, ok: true, data: [{
          id: "copilot", name: "GitHub Copilot CLI", available: installed, platform, login_hint: "copilot_cli",
          installation: { cli_path: installed ? "/bin/copilot" : "", ide_path: "", adapter_path: "", configurable: true,
            selected: !!selectedPath, selected_path: selectedPath, on_path: installed,
            cli_names: platform === "win32" ? ["copilot.cmd", "copilot.exe"] : ["copilot"] },
        }, ...(platform === "win32" ? [{
          id: "codex", name: "Codex", available: true, platform,
          installation: { cli_path: "D:/tools/codex.cmd", ide_path: "", adapter_path: "", configurable: true, selected: false, on_path: true },
        }] : [])] })))
      },
      onReply: (listener) => {
        const receive = listener as (reply: unknown) => void
        listeners.add(receive)
        return () => { listeners.delete(receive) }
      },
    }
    try {
      renderHome("en")
      const [entry] = await screen.findAllByRole("button", { name: /^GitHub Copilot CLI$/ })
      expect(screen.getAllByRole("button", { name: /GitHub Copilot CLI/ })).toHaveLength(1)
      expect(within(entry).getByTitle("Executable not found on target")).toBeInTheDocument()
      expect(screen.getByText("D:/tools/codex.cmd")).toHaveAttribute("title", "D:/tools/codex.cmd")
      fireEvent.click(entry)
      expect(screen.getByRole("button", { name: "Project CLI terminal" })).toBeDisabled()
      expect(screen.getByRole("button", { name: "Select CLI executable" })).toBeEnabled()
      expect(screen.getByText("Selected CLI unavailable. Choose it again.")).toBeInTheDocument()
      expect(screen.getByText("C:/old/copilot.exe")).toBeInTheDocument()
      expect(screen.getByRole("link", { name: "Install guide" })).toHaveAttribute("href", expect.stringContaining("docs.github.com/"))
      expect(screen.queryByRole("button", { name: "Structured" })).not.toBeInTheDocument()
      const help = screen.getByText("Find the CLI").closest("details")
      expect(help).not.toHaveAttribute("open")
      expect(help).toHaveTextContent("where.exe copilot.cmd copilot.exe")
      expect(help).not.toHaveTextContent("command -v")
      platform = "darwin"
      mocks.requestedProjectId = null
      fireEvent.click(screen.getByRole("button", { name: "Detect again" }))
      await waitFor(() => expect(requests[requests.length - 1]).toEqual({ fresh: true }))
      await waitFor(() => expect(help).toHaveTextContent("command -v copilot"))
      expect(help).not.toHaveTextContent("where.exe")
      const embedded = window as Window & { __tetherEmbeddedHost?: boolean }
      embedded.__tetherEmbeddedHost = true
      const chooseCli = screen.getByRole("button", { name: "Select CLI executable" })
      const pickerRequest = () => new URLSearchParams(window.location.hash.slice(1))
      const cancelPicker = () => window.dispatchEvent(new MessageEvent("message", {
        data: { type: "tether:pick-folder-result", id: pickerRequest().get("request_id"), cancelled: true },
      }))
      fireEvent.click(chooseCli)
      expect(pickerRequest().get("pick_kind")).toBe("file")
      expect(pickerRequest().has("pick_purpose")).toBe(false)
      cancelPicker()
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "tether:host-capabilities", agentCliPathPicker: true, agentCliPickerNames: true },
      }))
      fireEvent.click(chooseCli)
      expect(pickerRequest().get("pick_purpose")).toBe("agent-cli")
      expect(pickerRequest().get("pick_cli_names")).toBe("copilot")
      cancelPicker()
      mocks.requestedProjectId = mocks.project.id
      fireEvent.click(screen.getByRole("button", { name: "Use automatic detection" }))
      expect(send).toHaveBeenCalledWith("reset_cli", { agentId: "copilot" })
      expect(await screen.findByText("/bin/copilot")).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Use automatic detection" })).not.toBeInTheDocument()
      expect(screen.getByText("/login")).toBeInTheDocument()
      expect(screen.getByRole("link", { name: "Sign-in guide" })).toHaveAttribute("href", expect.stringContaining("authenticate-copilot-cli"))
      const terminal = screen.getByRole("button", { name: "Project CLI terminal" })
      expect(terminal).toBeEnabled()
      fireEvent.click(terminal)
      expect(send).toHaveBeenCalledWith("open", { agentId: "copilot", cwd: mocks.project.path, folderId: mocks.project.id })
    } finally {
      delete window.__tetherNodeCliBridge
      delete window.__tetherHostCapabilities
      delete (window as Window & { __tetherEmbeddedHost?: boolean }).__tetherEmbeddedHost
      window.sessionStorage.removeItem("tether_embedded_host")
      window.history.replaceState(null, "", window.location.pathname + window.location.search)
    }
  })

  it("routes ZCode credentials and runtime configuration to the existing upstream settings", async () => {
    const previousAgent = mocks.agent
    mocks.agent = { ...previousAgent, agent_type: "zcode", name: "ZCode" }
    let receive: ((reply: unknown) => void) | undefined
    vi.stubGlobal("__tetherNodeCliBridge", {
      send({ id }: { id: string }) {
        receive?.({ id, ok: true, data: [{
          id: "zcode", name: "ZCode", available: false, login_hint: "zcode_vendor",
        }] })
      },
      onReply(listener: (reply: unknown) => void) {
        receive = listener
        return () => { receive = undefined }
      },
    })
    const configure = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener("tether:agent-configuration", configure)
    try {
      renderHome("en")
      fireEvent.click(screen.getByRole("tab", { name: "Auth & Models" }))
      expect(await screen.findByText("Sign-in unverified")).toBeInTheDocument()
      expect(screen.getByRole("link", { name: "Sign-in guide" })).toHaveAttribute("href", "https://docs.codeg.app/guide/agent-setup#zcode")
      fireEvent.click(screen.getByRole("button", { name: "Runtime settings" }))
      expect(configure).toHaveBeenCalledWith(expect.objectContaining({ detail: "zcode" }))
    } finally {
      window.removeEventListener("tether:agent-configuration", configure)
      mocks.agent = previousAgent
    }
  })

  it("switches directly to the latest detail panel and replaces the extension content in place", async () => {
    renderHome("en")
    const switchPanel = (name: string) => fireEvent.click(screen.getByRole("tab", { name }))
    switchPanel("Auth & Models")
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-agent-panel", "auth")
    expect(screen.getByTestId("inline-providers")).toBeInTheDocument()
    switchPanel("MCP & Skills")
    expect(screen.queryByTestId("inline-providers")).not.toBeInTheDocument()
    expect(screen.getByRole("tabpanel")).toHaveClass("tether-agent-detail-enter")
    const initial = screen.getByTestId("inline-mcp").closest("[data-agent-extension]")
    const frame = initial?.parentElement
    fireEvent.click(screen.getByRole("button", { name: "Skills" }))
    expect(screen.queryByTestId("inline-mcp")).not.toBeInTheDocument()
    expect(screen.getByTestId("inline-skills").closest("[data-agent-extension]")?.parentElement).toBe(frame)
    fireEvent.click(screen.getByRole("button", { name: "MCP Servers" }))
    expect(screen.queryByTestId("inline-skills")).not.toBeInTheDocument()
    expect(screen.getByTestId("inline-mcp").closest("[data-agent-extension]")?.parentElement).toBe(frame)
    switchPanel("Launch")
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-agent-panel", "launch")
    expect(screen.queryByTestId("inline-mcp")).not.toBeInTheDocument()
  })

})
