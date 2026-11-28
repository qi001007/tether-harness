import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
  openConversations: vi.fn(),
  clearRequestedConfigTab: vi.fn(),
  listModelProviders: vi.fn(async () => []),
  createModelProvider: vi.fn(async () => ({ id: 99 })),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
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
vi.mock("@/components/settings/acp-agent-settings", () => ({
  AcpAgentSettings: ({ initialAgentType }: { initialAgentType?: string | null }) => (
    <div data-testid="drawer-acp">{initialAgentType}</div>
  ),
}))
vi.mock("@/components/settings/model-provider-settings", () => ({
  ModelProviderSettings: () => <div data-testid="drawer-providers" />,
}))
vi.mock("@/components/settings/mcp-settings", () => ({
  McpSettings: () => <div data-testid="drawer-mcp" />,
}))
vi.mock("@/components/settings/skills-settings", () => ({
  SkillsSettings: () => <div data-testid="drawer-skills" />,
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
  acpUpdateAgentPreferences: vi.fn(),
  listModelProviders: mocks.listModelProviders,
  createModelProvider: mocks.createModelProvider,
}))

import { TetherAgentPage } from "./tether-agent-home"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete window.__tetherHostCapabilities
  window.history.replaceState({}, "", "/workspace")
  mocks.openNewConversationTab.mockReset()
  mocks.openTerminalTab.mockReset()
  mocks.openConversations.mockReset()
  mocks.clearRequestedConfigTab.mockReset()
  mocks.listModelProviders.mockReset()
  mocks.listModelProviders.mockResolvedValue([])
  mocks.createModelProvider.mockClear()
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
    render(<TetherAgentPage />)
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

  it("opens Blank terminal tab and Herdr (with getRandomValues) from the dropdown", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(0),
    })

    expect(typeof crypto.randomUUID).toBe("undefined")
    expect(typeof crypto.getRandomValues).toBe("function")

    render(<TetherAgentPage />)
    fireEvent.click(screen.getByRole("menuitem", { name: /空白终端/ }))

    expect(mocks.openTerminalTab).toHaveBeenCalledWith(
      mocks.project.id,
      mocks.project.path,
      {
        agentType: "codex",
        title: "终端 · Selected",
      }
    )

    fireEvent.click(screen.getByRole("menuitem", { name: /Herdr/ }))

    const herdrParams = new URLSearchParams(window.location.hash.slice(1))
    expect(herdrParams.get("tether_action")).toBe("open_herdr")
    expect(herdrParams.get("agent_type")).toBe("codex")
    expect(herdrParams.get("cwd")).toBe(mocks.project.path)
    expect(herdrParams.get("request_id")).toBe("00000000-0000-4000-8000-000000000000")
  })

  it("uses the native sidebar's requested project for every launch mode", () => {
    mocks.requestedProjectId = mocks.otherProject.id
    render(<TetherAgentPage />)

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
    expect(mocks.openConversations).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole("menuitem", { name: /Herdr/ }))
    expect(new URLSearchParams(window.location.hash.slice(1)).get("cwd"))
      .toBe(mocks.otherProject.path)
  })

  it("uses the active native folder as fallback and marks Herdr unavailable when host reports false", () => {
    window.__tetherHostCapabilities = { herdrAvailable: false }
    render(<TetherAgentPage />)

    expect(screen.queryByRole("button", { name: "Other D:/work/other" }))
      .not.toBeInTheDocument()
    const herdrItem = screen.getByRole("menuitem", { name: /Herdr/ })
    expect(herdrItem).toBeDisabled()
    expect(herdrItem).toHaveTextContent("未安装")
  })

  it("keeps all launch modes disabled until a native project is selected", () => {
    mocks.activeFolder = null
    mocks.requestedProjectId = null
    render(<TetherAgentPage />)

    expect(screen.getByText("从左侧选择或打开一个项目。")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "终端" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "结构化" })).toBeDisabled()
    expect(screen.getByRole("menuitem", { name: /Herdr/ })).toBeDisabled()
    expect(mocks.openNewConversationTab).not.toHaveBeenCalled()
  })

  it("opens the Config Drawer and switches between native settings panels", () => {
    render(<TetherAgentPage />)
    fireEvent.click(screen.getByRole("button", { name: "配置" }))

    expect(screen.getByRole("dialog", { name: "Agent 配置抽屉" })).toBeInTheDocument()
    expect(screen.getByTestId("drawer-acp")).toHaveTextContent("codex")

    fireEvent.click(screen.getByRole("tab", { name: "模型供应商" }))
    expect(screen.getByTestId("drawer-providers")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("tab", { name: "MCP" }))
    expect(screen.getByTestId("drawer-mcp")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("tab", { name: "Skills" }))
    expect(screen.getByTestId("drawer-skills")).toBeInTheDocument()
  })

  it("connects local Magpie gateway once when host reports it running", async () => {
    window.__tetherHostCapabilities = {
      herdrAvailable: true,
      magpie: {
        installed: true,
        running: true,
        url: "http://127.0.0.1:3425",
        openai_base_url: "http://127.0.0.1:3425/v1",
      },
    }
    render(<TetherAgentPage />)

    const magpieBtn = screen.getByRole("button", { name: "接入 Magpie" })
    fireEvent.click(magpieBtn)

    await vi.waitFor(() => {
      expect(mocks.createModelProvider).toHaveBeenCalledWith({
        name: "Magpie (Local)",
        apiUrl: "http://127.0.0.1:3425/v1",
        apiKey: "magpie-local",
        agentType: "codex",
        model: null,
      })
    })
  })
})
