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

import { resetClosedTabStackForTests, peekClosedTab } from "@/lib/closed-tab-stack"
import type { FolderDetail } from "@/lib/types"
import { resetAppWorkspaceStore, useAppWorkspaceStore } from "./app-workspace-store"
import { resetTabStore, useTabStore } from "./tab-store"

const folder = {
  id: 1,
  name: "repo",
  path: "/repo",
} as unknown as FolderDetail

beforeEach(() => {
  mockTerminalKill.mockClear()
  resetAppWorkspaceStore()
  resetTabStore()
  resetClosedTabStackForTests()
  useAppWorkspaceStore.setState({ folders: [folder], allFolders: [folder] })
})

afterEach(() => {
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
})
