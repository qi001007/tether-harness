import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  requestTetherAgentAccounts: vi.fn(),
}))

vi.mock("@/lib/tether-agent-accounts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/tether-agent-accounts")>()
  return {
    ...actual,
    requestTetherAgentAccounts: (...args: unknown[]) =>
      mocks.requestTetherAgentAccounts(...args),
  }
})

import enMessages from "@/i18n/messages/en.json"
import { TetherAgentAccountsPanel } from "./tether-agent-accounts-panel"

describe("TetherAgentAccountsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requestTetherAgentAccounts.mockResolvedValue({
      agent: "codex",
      title: "ChatGPT (Codex OAuth)",
      loginMode: "device",
      profiles: [
        {
          id: "prof1111",
          name: "alice@example.com",
          email: "alice@example.com",
          plan: "plus",
          current: true,
          usage: {
            primary: { usedPercent: 25, windowMins: 300 },
            secondary: { usedPercent: 60, windowMins: 10080 },
          },
        },
        {
          id: "prof2222",
          name: "bob@example.com",
          email: "bob@example.com",
          plan: "pro",
          current: false,
        },
      ],
    })
  })

  it("renders multi-account profiles with quota bars and switches accounts", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="codex" hostBridgeReady={true} />
      </NextIntlClientProvider>
    )

    expect(await screen.findByText("alice@example.com")).toBeInTheDocument()
    expect(screen.getByText("bob@example.com")).toBeInTheDocument()
    expect(screen.getByText("25%")).toBeInTheDocument()
    expect(screen.getByText("60%")).toBeInTheDocument()

    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({
      agent: "codex",
      loginMode: "device",
      profiles: [
        {
          id: "prof2222",
          name: "bob@example.com",
          email: "bob@example.com",
          plan: "pro",
          current: true,
        },
      ],
    })

    fireEvent.click(screen.getByRole("button", { name: "Switch" }))
    await waitFor(() =>
      expect(mocks.requestTetherAgentAccounts).toHaveBeenCalledWith("switch", {
        agent: "codex",
        profile: "prof2222",
      })
    )
  })

  it("requires two-step confirmation before deleting a profile", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="codex" hostBridgeReady={true} />
      </NextIntlClientProvider>
    )

    await screen.findByText("bob@example.com")
    const deleteButtons = screen.getAllByRole("button", { name: "Delete" })
    fireEvent.click(deleteButtons[1])
    expect(mocks.requestTetherAgentAccounts).not.toHaveBeenCalledWith(
      "delete",
      expect.anything()
    )

    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }))
    await waitFor(() =>
      expect(mocks.requestTetherAgentAccounts).toHaveBeenCalledWith("delete", {
        agent: "codex",
        profile: "prof2222",
      })
    )
  })
})
