import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import enMessages from "@/i18n/messages/en.json"
import type { AgentType } from "@/lib/types"
import { RightEdgeChrome } from "./right-edge-chrome"

const mocks = vi.hoisted(() => ({
  agentType: "deepseek" as AgentType,
  openTerminalTab: vi.fn(),
  openSplitTerminals: vi.fn(),
  openHerdrTab: vi.fn(),
}))

vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({ activeFolder: { id: 1, name: "repo", path: "/repo" } }),
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  useWorkbenchRoute: () => ({ isConversations: true }),
}))
vi.mock("@/contexts/aux-panel-context", () => ({
  useAuxPanelContext: () => ({ isOpen: false, toggle: vi.fn() }),
}))
vi.mock("@/contexts/terminal-context", () => ({
  useTerminalContext: () => ({ isOpen: false, toggle: vi.fn() }),
}))
vi.mock("@/contexts/tab-context", () => ({
  useTabActions: () => mocks,
  useTabStore: (select: (state: unknown) => unknown) =>
    select({ activeTabId: "tab", tabs: [{ id: "tab", agentType: mocks.agentType }] }),
}))
vi.mock("@/components/workbench/workbench-content", () => ({
  WorkbenchRouteChromeActions: () => null,
}))
vi.mock("@/hooks/use-is-active-chat-mode", () => ({ useIsActiveChatMode: () => false }))
vi.mock("@/hooks/use-is-mac", () => ({ useIsMac: () => false }))
vi.mock("@/hooks/use-shortcut-settings", () => ({
  useShortcutSettings: () => ({ shortcuts: { toggle_terminal: "mod+j", toggle_aux_panel: "mod+b" } }),
}))
vi.mock("@/hooks/use-appearance", () => ({ useZoomLevel: () => ({ zoomLevel: 100 }) }))
vi.mock("@/lib/tether-folder-pick", () => ({ tetherPickMode: () => "hash" }))
vi.mock("@/lib/terminal/herdr", () => ({
  useHerdrCapability: () => "ready",
  herdrCapabilityMessage: () => undefined,
}))

function chrome() {
  return (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <RightEdgeChrome />
    </NextIntlClientProvider>
  )
}

it("opens a plain shell and exposes Herdr separately for an ACP-only agent", async () => {
  const user = userEvent.setup()
  render(chrome())
  await user.click(screen.getByRole("button", { name: "Herdr" }))
  expect(mocks.openHerdrTab).toHaveBeenCalledWith(1, "/repo", "deepseek")

  await user.click(screen.getByRole("button", { name: /terminal/i }))
  expect(screen.getByRole("menuitem", { name: "Agent Terminal" })).toHaveAttribute("aria-disabled", "true")
  expect(screen.getByRole("menuitem", { name: "Split Terminals" })).toBeVisible()
  await user.click(screen.getByRole("menuitem", { name: "Native Terminal" }))
  expect(mocks.openTerminalTab).toHaveBeenCalledWith(1, "/repo", {
    agentType: "deepseek",
    title: "Native Terminal · repo",
  })
})
