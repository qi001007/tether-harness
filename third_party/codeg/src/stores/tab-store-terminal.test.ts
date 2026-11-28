import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockTerminalKill = vi.hoisted(() => vi.fn(async () => {}))

vi.mock("@/lib/api", () => ({
  listOpenedTabs: vi.fn(),
  saveOpenedTabs: vi.fn(),
  getFolderConversation: vi.fn(),
  terminalKill: mockTerminalKill,
}))

vi.mock("@/lib/platform", () => ({
  subscribe: vi.fn(),
  onTransportReconnect: vi.fn(),
}))

import { listOpenedTabs } from "@/lib/api"
import { resetClosedTabStackForTests, peekClosedTab } from "@/lib/closed-tab-stack"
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
  vi.mocked(listOpenedTabs).mockReset().mockResolvedValue({ items: [], version: 1 })
  localStorage.removeItem(groupStorageKey)
  resetAppWorkspaceStore()
  resetTabStore()
  resetClosedTabStackForTests()
  useAppWorkspaceStore.setState({ folders: [folder], allFolders: [folder] })
})

afterEach(() => {
  localStorage.removeItem(groupStorageKey)
  resetTabStore()
  resetAppWorkspaceStore()
  resetClosedTabStackForTests()
})

describe("tab-store first-class terminal tabs", () => {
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

  it("restores a terminal's tab id and launch settings with a fresh PTY id", async () => {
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
      terminalId: expect.stringMatching(/^tether-tab-/),
    })
    expect(restored.rawTabs[0].terminalId).not.toBe(term.terminalId)
    expect(mockTerminalKill).toHaveBeenCalledWith(term.terminalId)
  })

  it("restores left and right terminal groups, selection, and tile mode", async () => {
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
    const [left, right] = restored.rawTabs.map((tab) => tab.terminalId)
    expect(left).toMatch(/^tether-tab-/)
    expect(right).toMatch(/^tether-tab-/)
    expect(left).not.toBe(primary.terminalId)
    expect(right).not.toBe(secondary.terminalId)
    expect(left).not.toBe(right)
  })

  it("restores a mixed split in order and keeps the local terminal through a remote snapshot", async () => {
    vi.mocked(listOpenedTabs).mockResolvedValue({
      items: [conversation],
      version: 1,
    })
    const store = await hydrateTabs()
    const conversationId = store.rawTabs[0].id
    const term = store.openTerminalTab(1, "/repo")
    store.splitTab(term.tabId, "right", { move: true })
    const draft = store.openNewConversationTab(1, "/repo", { forceAgent: "codex" })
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
  })

  it("restores draft focus from a legacy blob with only activeDraft", async () => {
    vi.mocked(listOpenedTabs).mockResolvedValue({
      items: [conversation],
      version: 1,
    })
    const store = await hydrateTabs()
    const draft = store.openNewConversationTab(1, "/repo", { forceAgent: "codex" })
    const blob = JSON.parse(localStorage.getItem(groupStorageKey)!)
    expect(blob.activeDraft).toBe(draft.tabId)
    delete blob.activeLocalTab
    delete blob.terminals
    localStorage.setItem(groupStorageKey, JSON.stringify(blob))

    resetTabStore()
    expect((await hydrateTabs()).activeTabId).toBe(draft.tabId)
  })

  it("closes restored split terminals using their fresh PTY ids and stays empty on reload", async () => {
    const store = await hydrateTabs()
    store.openSplitTerminals(1, "/repo", { primary: {}, secondary: {} })
    const preReloadIds = useTabStore.getState().rawTabs.map((tab) => tab.terminalId)

    resetTabStore()
    const restored = await hydrateTabs()
    expect(mockTerminalKill.mock.calls).toEqual(preReloadIds.map((id) => [id]))
    mockTerminalKill.mockClear()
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

  it("restores local split focus when the conversation snapshot fails", async () => {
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
