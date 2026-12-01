import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockTerminalKill = vi.hoisted(() => vi.fn(async () => {}))
const mockTerminalSnapshot = vi.hoisted(() =>
  vi.fn(async (terminalId: string) => ({
    terminal_id: terminalId,
    alive: false,
    exists: false,
    data: "",
    seq: 0,
    cols: 80,
    rows: 24,
    exit_code: null,
  }))
)
const mockHerdrCall = vi.hoisted(() =>
  vi.fn(async (action: string) =>
    action === "start" ? { session_id: "herdr-empty" } : {}
  )
)

vi.mock("@/lib/terminal/herdr", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/terminal/herdr")>(),
  herdrCall: mockHerdrCall,
}))

vi.mock("@/lib/api", () => ({
  listOpenedTabs: vi.fn(),
  saveOpenedTabs: vi.fn(),
  getFolderConversation: vi.fn(),
  terminalKill: mockTerminalKill,
  terminalSnapshot: mockTerminalSnapshot,
}))

vi.mock("@/lib/platform", () => ({
  subscribe: vi.fn(),
  onTransportReconnect: vi.fn(),
}))

import { listOpenedTabs } from "@/lib/api"
import { resetClosedTabStackForTests, peekClosedTab } from "@/lib/closed-tab-stack"
import {
  buildNewConversationDraftStorageKey,
  clearMessageInputDraftV2,
  saveMessageInputDraftV2,
} from "@/lib/message-input-draft"
import type { FolderDetail, OpenedTab } from "@/lib/types"
import { resetAppWorkspaceStore, useAppWorkspaceStore } from "./app-workspace-store"
import { resetTabStore, useTabStore } from "./tab-store"

const groupStorageKey = "workspace:tab-groups:v1"

const folder = {
  id: 1,
  name: "repo",
  path: "/repo",
} as unknown as FolderDetail

const conversation: OpenedTab = {
  id: 1,
  folder_id: 1,
  conversation_id: 42,
  agent_type: "codex",
  position: 0,
  is_active: true,
  is_pinned: true,
}

async function hydrateTabs() {
  const cancel = useTabStore.getState().hydrate()
  try {
    await vi.waitFor(() => expect(useTabStore.getState().tabsHydrated).toBe(true))
  } finally {
    cancel()
  }
  return useTabStore.getState()
}

beforeEach(() => {
  mockTerminalKill.mockClear()
  mockTerminalSnapshot.mockReset().mockImplementation(async (terminalId: string) => ({
    terminal_id: terminalId,
    alive: false,
    exists: false,
    data: "",
    seq: 0,
    cols: 80,
    rows: 24,
    exit_code: null,
  }))
  mockHerdrCall.mockReset().mockImplementation(async (action: string) =>
    action === "start" ? { session_id: "herdr-empty" } : {}
  )
  vi.mocked(listOpenedTabs).mockReset().mockResolvedValue({ items: [], version: 1 })
  localStorage.clear()
  resetAppWorkspaceStore()
  resetTabStore()
  resetClosedTabStackForTests()
  useAppWorkspaceStore.setState({ folders: [folder], allFolders: [folder] })
})

afterEach(() => {
  localStorage.clear()
  resetTabStore()
  resetAppWorkspaceStore()
  resetClosedTabStackForTests()
})

describe("tab-store first-class terminal tabs", () => {
  it("opens an empty Herdr workspace even with an ACP-only agent active", async () => {
    const store = useTabStore.getState()
    store.openNewConversationTab(1, "/repo", { forceAgent: "deepseek" })

    await expect(store.openHerdrTab(1, "/repo")).resolves.toBe(true)
    expect(mockHerdrCall).toHaveBeenCalledWith("start", {
      cwd: "/repo",
      cols: 100,
      rows: 30,
    })
    const { activeTabId, rawTabs } = useTabStore.getState()
    expect(rawTabs.find((tab) => tab.id === activeTabId)).toMatchObject({
      title: "Herdr",
      terminalId: "herdr-empty",
      terminalHerdr: true,
    })
  })

  it("opens a pinned terminal tab without colliding with conversation drafts and kills PTY on close", () => {
    const store = useTabStore.getState()

    const draft = store.openNewConversationTab(1, "/repo", { forceAgent: "codex" })
    const term = store.openTerminalTab(1, "/repo", {
      agentType: "codex",
      title: "Codex 终端",
      initialCommand: "codex",
    })

    const state = useTabStore.getState()
    expect(state.activeTabId).toBe(term.tabId)
    expect(state.rawTabs).toHaveLength(2)

    const termTab = state.rawTabs.find((t) => t.id === term.tabId)
    expect(termTab).toMatchObject({
      kind: "terminal",
      folderId: 1,
      conversationId: null,
      agentType: "codex",
      title: "Codex 终端",
      terminalId: term.terminalId,
      terminalInitialCommand: "codex",
      isPinned: true,
    })

    // Opening another conversation draft reuses the existing conversation draft, NOT the terminal tab.
    const draft2 = useTabStore.getState().openNewConversationTab(1, "/repo")
    expect(draft2.tabId).toBe(draft.tabId)
    expect(useTabStore.getState().rawTabs).toHaveLength(2)

    // Closing the terminal tab kills the PTY and does not push to closed-conversation reopen stack.
    useTabStore.getState().closeTab(term.tabId)
    expect(mockTerminalKill).toHaveBeenCalledWith(term.terminalId)
    expect(peekClosedTab()).toBeNull()
    expect(useTabStore.getState().rawTabs.map((t) => t.id)).toEqual([draft.tabId])
  })

  it("opens native split terminals left/right in the active group, keeps left focus, and closes right PTY independently", () => {
    const store = useTabStore.getState()
    const split = store.openSplitTerminals(1, "/repo", {
      primary: {
        agentType: "codex",
        title: "Codex 终端",
        initialCommand: "codex",
      },
      secondary: {
        agentType: "codex",
        title: "终端 · repo",
      },
    })

    const state = useTabStore.getState()
    expect(state.groupLayout.type).toBe("split")
    expect(state.activeTabId).toBe(split.primary.tabId)
    expect(state.rawTabs.map((t) => t.id)).toEqual([
      split.primary.tabId,
      split.secondary.tabId,
    ])
    expect(state.groupOf[split.primary.tabId]).not.toBe(
      state.groupOf[split.secondary.tabId]
    )

    // Moving another terminal tab between groups works (terminal tabs are not drafts).
    const third = useTabStore.getState().openTerminalTab(1, "/repo", {
      agentType: "codex",
      title: "Shell 3",
    })
    const rightGroup = useTabStore.getState().groupOf[split.secondary.tabId]
    useTabStore.getState().moveTabToGroup(third.tabId, rightGroup)
    expect(useTabStore.getState().groupOf[third.tabId]).toBe(rightGroup)

    // Closing the right pane kills only the right PTYs and keeps the left Agent CLI alive.
    useTabStore.getState().closeTab(split.secondary.tabId)
    expect(mockTerminalKill).toHaveBeenCalledWith(split.secondary.terminalId)
    expect(mockTerminalKill).not.toHaveBeenCalledWith(split.primary.terminalId)
    expect(useTabStore.getState().rawTabs.some((t) => t.id === split.primary.tabId)).toBe(
      true
    )
  })

  it("drops dead terminals on cold start instead of spawning stale terminal tabs", async () => {
    vi.mocked(listOpenedTabs).mockResolvedValue({
      items: [conversation],
      version: 1,
    })
    const store = await hydrateTabs()
    store.openTerminalTab(1, "/repo", {
      agentType: "codex",
      title: "Codex shell",
      shell: "pwsh",
      initialCommand: "codex",
    })
    const draft = store.openNewConversationTab(1, "/repo", { forceAgent: "codex" })
    expect(useTabStore.getState().rawTabs).toHaveLength(3)

    // Cold start: backend PTY is gone and draft is blank.
    resetTabStore()
    const restored = await hydrateTabs()
    expect(restored.rawTabs.map((tab) => tab.id)).toEqual(["conv-1-codex-42"])
    expect(restored.activeTabId).toBe("conv-1-codex-42")
    expect(mockTerminalKill).not.toHaveBeenCalled()
    const blob = JSON.parse(localStorage.getItem(groupStorageKey)!)
    expect(blob.terminals).toEqual([])
    expect(blob.drafts).toEqual([])
    expect(draft.tabId).not.toBe("conv-1-codex-42")
  })

  it("drops dead Herdr zombie tabs on hydrate and starts a fresh Herdr session when clicked", async () => {
    vi.mocked(listOpenedTabs).mockResolvedValue({
      items: [conversation],
      version: 1,
    })
    const store = await hydrateTabs()
    await expect(store.openHerdrTab(1, "/repo", "codex")).resolves.toBe(true)
    expect(useTabStore.getState().rawTabs.some((tab) => tab.terminalHerdr)).toBe(true)

    // Restart after Herdr daemon/session expired: poll returns "Herdr session not found".
    resetTabStore()
    mockHerdrCall.mockImplementation(async (action: string) => {
      if (action === "poll") throw new Error("Herdr session not found")
      if (action === "start") return { session_id: "herdr-fresh" }
      return {}
    })

    const restored = await hydrateTabs()
    expect(restored.rawTabs.map((tab) => tab.id)).toEqual(["conv-1-codex-42"])
    expect(restored.rawTabs.some((tab) => tab.terminalHerdr)).toBe(false)

    // Clicking Herdr button starts a genuine fresh Herdr workspace rather than switching to a zombie tab.
    await expect(restored.openHerdrTab(1, "/repo", "codex")).resolves.toBe(true)
    expect(mockHerdrCall).toHaveBeenCalledWith("start", {
      cwd: "/repo",
      cols: 100,
      rows: 30,
    })
    const active = useTabStore
      .getState()
      .rawTabs.find((tab) => tab.id === useTabStore.getState().activeTabId)
    expect(active).toMatchObject({
      kind: "terminal",
      terminalHerdr: true,
      terminalId: "herdr-fresh",
      title: "Herdr",
    })
  })

  it("restores a still-live Herdr tab on hydrate and replaces it on openHerdrTab if it later closes", async () => {
    const store = await hydrateTabs()
    mockHerdrCall.mockImplementation(async (action: string) => {
      if (action === "start") return { session_id: "herdr-live-1" }
      if (action === "poll") {
        return { data: "", next: 0, total: 0, reset: false, closed: false }
      }
      return {}
    })
    await expect(store.openHerdrTab(1, "/repo", "codex")).resolves.toBe(true)

    resetTabStore()
    const restored = await hydrateTabs()
    expect(restored.rawTabs).toHaveLength(1)
    expect(restored.rawTabs[0]).toMatchObject({
      kind: "terminal",
      terminalHerdr: true,
      terminalId: "herdr-live-1",
    })

    // Simulate the Herdr session closing on the backend while the tab is still open.
    mockHerdrCall.mockClear()
    mockHerdrCall.mockImplementation(async (action: string) => {
      if (action === "poll") {
        return { data: "", next: 0, total: 0, reset: false, closed: true }
      }
      if (action === "start") return { session_id: "herdr-live-2" }
      return {}
    })

    await expect(restored.openHerdrTab(1, "/repo", "codex")).resolves.toBe(true)
    expect(mockHerdrCall).not.toHaveBeenCalledWith("stop", expect.anything())
    expect(useTabStore.getState().rawTabs).toHaveLength(1)
    expect(useTabStore.getState().rawTabs[0]).toMatchObject({
      terminalHerdr: true,
      terminalId: "herdr-live-2",
    })
  })

  it.each([
    { code: "network_error", message: "mesh offline", status: 503 },
    new Error("Request timed out"),
  ])("keeps the persisted Herdr tab during a transient connection failure (%s)", async (failure) => {
    const store = await hydrateTabs()
    await expect(store.openHerdrTab(1, "/repo", "codex")).resolves.toBe(true)
    const original = useTabStore.getState().rawTabs.find((tab) => tab.terminalHerdr)
    expect(original?.terminalId).toBe("herdr-empty")

    resetTabStore()
    mockHerdrCall.mockClear()
    mockHerdrCall.mockImplementation(async () => { throw failure })
    const restored = await hydrateTabs()
    expect(restored.rawTabs).toEqual([expect.objectContaining({ id: original!.id, terminalId: original!.terminalId })])
    await expect(restored.openHerdrTab(1, "/repo", "codex")).resolves.toBe(true)
    expect(mockHerdrCall).not.toHaveBeenCalledWith("start", expect.anything())
  })

  it("restores a still-live terminal's tab id and launch settings attached to its live PTY", async () => {
    mockTerminalSnapshot.mockImplementation(async (terminalId: string) => ({
      terminal_id: terminalId,
      alive: true,
      exists: true,
      data: "",
      seq: 0,
      cols: 80,
      rows: 24,
      exit_code: null,
    }))
    const store = await hydrateTabs()
    const term = store.openTerminalTab(1, "/repo", {
      agentType: "codex",
      title: "Codex shell",
      shell: "pwsh",
      initialCommand: "codex",
    })

    resetTabStore()
    const restored = await hydrateTabs()
    expect(restored.activeTabId).toBe(term.tabId)
    expect(restored.rawTabs).toHaveLength(1)
    expect(restored.rawTabs[0]).toMatchObject({
      id: term.tabId,
      kind: "terminal",
      folderId: 1,
      conversationId: null,
      workingDir: "/repo",
      agentType: "codex",
      title: "Codex shell",
      isPinned: true,
      terminalShell: "pwsh",
      terminalInitialCommand: "codex",
      terminalId: term.terminalId,
    })
    expect(mockTerminalKill).not.toHaveBeenCalled()
  })

  it("restores left and right live terminal groups, selection, and tile mode", async () => {
    mockTerminalSnapshot.mockImplementation(async (terminalId: string) => ({
      terminal_id: terminalId,
      alive: true,
      exists: true,
      data: "",
      seq: 0,
      cols: 80,
      rows: 24,
      exit_code: null,
    }))
    const store = await hydrateTabs()
    const { primary, secondary } = store.openSplitTerminals(1, "/repo", {
      primary: { title: "Left" },
      secondary: { title: "Right" },
    })
    store.switchTab(secondary.tabId)
    store.toggleGroupTile(useTabStore.getState().groupOf[primary.tabId])
    const before = useTabStore.getState()

    resetTabStore()
    const restored = await hydrateTabs()
    expect(restored.groupLayout.type).toBe("split")
    expect(restored.groupLayout).toEqual(before.groupLayout)
    expect(restored.groupOf).toEqual(before.groupOf)
    expect(restored.groupOf[primary.tabId]).not.toBe(
      restored.groupOf[secondary.tabId]
    )
    expect(restored.groupSelection).toEqual(before.groupSelection)
    expect(restored.tileByGroup).toEqual(before.tileByGroup)
    expect(restored.activeTabId).toBe(secondary.tabId)
    expect(restored.rawTabs.map((tab) => tab.id)).toEqual([
      primary.tabId,
      secondary.tabId,
    ])
    expect(restored.rawTabs.map((tab) => tab.terminalId)).toEqual([
      primary.terminalId,
      secondary.terminalId,
    ])
  })

  it("restores a mixed split with live terminal and non-blank draft and keeps it through a remote snapshot", async () => {
    mockTerminalSnapshot.mockImplementation(async (terminalId: string) => ({
      terminal_id: terminalId,
      alive: true,
      exists: true,
      data: "",
      seq: 0,
      cols: 80,
      rows: 24,
      exit_code: null,
    }))
    vi.mocked(listOpenedTabs).mockResolvedValue({
      items: [conversation],
      version: 1,
    })
    const store = await hydrateTabs()
    const conversationId = store.rawTabs[0].id
    const term = store.openTerminalTab(1, "/repo")
    store.splitTab(term.tabId, "right", { move: true })
    const draft = store.openNewConversationTab(1, "/repo", { forceAgent: "codex" })
    saveMessageInputDraftV2(buildNewConversationDraftStorageKey(draft.tabId), {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "wip" }] }],
    })
    store.switchTab(term.tabId)
    const before = useTabStore.getState()

    resetTabStore()
    const restored = await hydrateTabs()
    expect(restored.groupLayout.type).toBe("split")
    expect(restored.groupOf[term.tabId]).not.toBe(restored.groupOf[conversationId])
    expect(restored.groupLayout).toEqual(before.groupLayout)
    expect(restored.groupSelection).toEqual(before.groupSelection)
    const tabIds = [conversationId, term.tabId, draft.tabId]
    expect(restored.rawTabs.map((tab) => tab.id)).toEqual(tabIds)
    expect(restored.activeTabId).toBe(term.tabId)

    restored.handleTabsChanged({
      origin: "another-client",
      version: 2,
      tabs: [conversation],
    })
    const reconciled = useTabStore.getState()
    expect(reconciled.rawTabs.map((tab) => tab.id)).toEqual(tabIds)
    expect(reconciled.rawTabs[1]).toBe(restored.rawTabs[1])
    expect(reconciled.groupLayout).toEqual(restored.groupLayout)
    expect(reconciled.activeTabId).toBe(term.tabId)
    clearMessageInputDraftV2(buildNewConversationDraftStorageKey(draft.tabId))
  })

  it("restores draft focus from a legacy blob with only activeDraft", async () => {
    vi.mocked(listOpenedTabs).mockResolvedValue({
      items: [conversation],
      version: 1,
    })
    const store = await hydrateTabs()
    const draft = store.openNewConversationTab(1, "/repo", { forceAgent: "codex" })
    saveMessageInputDraftV2(buildNewConversationDraftStorageKey(draft.tabId), {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "keep" }] }],
    })
    const blob = JSON.parse(localStorage.getItem(groupStorageKey)!)
    expect(blob.activeDraft).toBe(draft.tabId)
    delete blob.activeLocalTab
    delete blob.terminals
    localStorage.setItem(groupStorageKey, JSON.stringify(blob))

    resetTabStore()
    expect((await hydrateTabs()).activeTabId).toBe(draft.tabId)
    clearMessageInputDraftV2(buildNewConversationDraftStorageKey(draft.tabId))
  })

  it("closes restored live split terminals using their PTY ids and stays empty on reload", async () => {
    mockTerminalSnapshot.mockImplementation(async (terminalId: string) => ({
      terminal_id: terminalId,
      alive: true,
      exists: true,
      data: "",
      seq: 0,
      cols: 80,
      rows: 24,
      exit_code: null,
    }))
    const store = await hydrateTabs()
    store.openSplitTerminals(1, "/repo", { primary: {}, secondary: {} })

    resetTabStore()
    const restored = await hydrateTabs()
    expect(mockTerminalKill).not.toHaveBeenCalled()
    expect(restored.rawTabs).toHaveLength(2)
    const terminalIds = restored.rawTabs.map((tab) => tab.terminalId)
    restored.closeAllTabs()
    expect(mockTerminalKill.mock.calls).toEqual(terminalIds.map((id) => [id]))
    expect(useTabStore.getState()).toMatchObject({
      rawTabs: [],
      activeTabId: null,
    })

    resetTabStore()
    expect(await hydrateTabs()).toMatchObject({ rawTabs: [], activeTabId: null })
  })

  it("restores local live split focus when the conversation snapshot fails", async () => {
    mockTerminalSnapshot.mockImplementation(async (terminalId: string) => ({
      terminal_id: terminalId,
      alive: true,
      exists: true,
      data: "",
      seq: 0,
      cols: 80,
      rows: 24,
      exit_code: null,
    }))
    const store = await hydrateTabs()
    const { secondary } = store.openSplitTerminals(1, "/repo", {
      primary: {},
      secondary: {},
    })
    store.switchTab(secondary.tabId)
    const before = useTabStore.getState()

    resetTabStore()
    const failure = new Error("conversation snapshot unavailable")
    vi.mocked(listOpenedTabs).mockRejectedValueOnce(failure)
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const restored = await hydrateTabs()
      expect(error).toHaveBeenCalledWith("[TabStore] listOpenedTabs failed:", failure)
      expect(restored.groupLayout).toEqual(before.groupLayout)
      expect(restored.groupSelection).toEqual(before.groupSelection)
      expect(restored.rawTabs.map((tab) => tab.id)).toEqual(
        before.rawTabs.map((tab) => tab.id)
      )
      expect(restored.activeTabId).toBe(secondary.tabId)
    } finally {
      error.mockRestore()
    }
  })
})
