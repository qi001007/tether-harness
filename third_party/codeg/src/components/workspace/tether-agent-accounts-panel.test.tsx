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
import { TETHER_AGENT_CONFIGURATION } from "@/lib/tether-settings-routing"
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

  it("defaults Codex to the browser authorization bridge and keeps device code explicit", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="codex" hostBridgeReady />
      </NextIntlClientProvider>
    )
    await screen.findByText("alice@example.com")
    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({
      mode: "loopback", loginId: "browser-attempt",
    })
    fireEvent.click(screen.getByRole("button", { name: "Add Account" }))
    await screen.findByText("Waiting for authorization")
    expect(mocks.requestTetherAgentAccounts).toHaveBeenCalledWith("login_start", {
      agent: "codex", profile: "", mode: "loopback", startRequestId: expect.any(String),
    })
    expect(screen.getByRole("button", { name: "Device code" })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "Cancel login" }))
    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({
      mode: "device", loginId: "device-attempt", code: "TEST-1234",
    })
    fireEvent.click(screen.getByRole("button", { name: "Device code" }))
    expect(await screen.findByText("TEST-1234")).toBeInTheDocument()
    expect(mocks.requestTetherAgentAccounts).toHaveBeenCalledWith("login_start", {
      agent: "codex", profile: "", mode: "device", startRequestId: expect.any(String),
    })
  })

  it("keeps authorization after a transient status failure and offers the saved login for activation", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="codex" hostBridgeReady />
      </NextIntlClientProvider>
    )
    await screen.findByText("alice@example.com")
    mocks.requestTetherAgentAccounts
      .mockResolvedValueOnce({ mode: "loopback", loginId: "attempt" })
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ status: "success", profileId: "prof1111" })
      .mockResolvedValueOnce({
        agent: "codex", loginMode: "device",
        profiles: [{ id: "prof1111", name: "Alice", pendingActivation: true, current: false }],
      })
    fireEvent.click(screen.getByRole("button", { name: "Add Account" }))
    const useLogin = await screen.findByRole("button", { name: "Use this login" }, { timeout: 4500 })
    expect(mocks.requestTetherAgentAccounts.mock.calls.some(([op]) => op === "login_cancel")).toBe(false)
    expect(screen.queryByText("Active")).not.toBeInTheDocument()
    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({ agent: "codex", profiles: [],
      liveAccount: { state: "verified", profileId: "prof1111" } })
    fireEvent.click(useLogin)
    await waitFor(() => expect(mocks.requestTetherAgentAccounts).toHaveBeenCalledWith("switch", {
      agent: "codex", profile: "prof1111",
    }))
  })

  it("shows the selected custom provider's status and opens its own CodeG settings", async () => {
    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({
      state: "configured", installed: true, login_mode: "provider_settings", codeg_agent_type: "custom:workshop",
    })
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="custom:workshop" hostBridgeReady />
      </NextIntlClientProvider>
    )
    expect(await screen.findByText("Configured, sign-in unverified")).toBeInTheDocument()
    expect(mocks.requestTetherAgentAccounts).toHaveBeenCalledWith("target_status", { agent: "custom:workshop" })
    const configure = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener(TETHER_AGENT_CONFIGURATION, configure, { once: true })
    fireEvent.click(screen.getByRole("button", { name: "Account settings" }))
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({ detail: "custom:workshop" }))
  })

  it("only displays Antigravity as signed in after the target verifies its CLI session", async () => {
    const account = { installed: true, login_mode: "antigravity", codeg_agent_type: null }
    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({ ...account, state: "logged_out" })
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="antigravity" hostBridgeReady targetAntigravityCliReady />
      </NextIntlClientProvider>
    )
    await screen.findByText("Signed out")
    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeEnabled()
    mocks.requestTetherAgentAccounts.mockResolvedValueOnce({ ...account, state: "logged_in" })
    for (const active of [false, true]) {
      fireEvent(window, new MessageEvent("message", {
        source: window, data: { type: "tether:codeg-guest-activity", active },
      }))
    }
    expect(await screen.findByText("Signed in")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Sign in with Google" })).not.toBeInTheDocument()
  })

  it("routes a missing target Codex CLI to setup without starting login", async () => {
    mocks.requestTetherAgentAccounts.mockResolvedValue({
      agent: "codex", title: "Codex", loginMode: "device", loginAvailable: false, profiles: [],
    })
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <TetherAgentAccountsPanel agentType="codex" hostBridgeReady />
      </NextIntlClientProvider>
    )
    expect(screen.queryByRole("button", { name: "Add Account" })).not.toBeInTheDocument()
    expect(await screen.findByRole("link", { name: "Codex install guide" }))
      .toHaveAttribute("href", "https://learn.chatgpt.com/docs/codex/cli")
    expect(mocks.requestTetherAgentAccounts.mock.calls.some(([op]) => op === "login_start")).toBe(false)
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
