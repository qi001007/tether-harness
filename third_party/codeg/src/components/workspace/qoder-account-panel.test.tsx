// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { QoderAccountPanel } from "./qoder-account-panel"
import { requestTetherAgentAccounts } from "@/lib/tether-agent-accounts"

vi.mock("@/lib/tether-agent-accounts", () => ({
  requestTetherAgentAccounts: vi.fn(),
}))

const request = vi.mocked(requestTetherAgentAccounts)
const signedOut = { installed: true, logged_in: false, region: "cn" }

function mount() {
  return render(
    <NextIntlClientProvider locale="en" messages={{}}>
      <QoderAccountPanel />
    </NextIntlClientProvider>
  )
}

describe("Qoder target account", () => {
  beforeEach(() => request.mockReset())

  it("asks the host to authorize and refreshes after the target confirms it", async () => {
    let verified = false
    request.mockImplementation(async (action) => {
      if (action === "qoder_auth_probe") return { ...signedOut, logged_in: verified }
      if (action === "qoder_auth_start") return { loginId: "target-attempt", status: "pending" }
      if (action === "qoder_auth_status") {
        verified = true
        return { loginId: "target-attempt", status: "success" }
      }
      return {}
    })
    mount()
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }))
    expect(await screen.findByText("Awaiting authorization")).toBeTruthy()
    expect(screen.queryByRole("link")).toBeNull()
    await waitFor(() => expect(screen.getByText("Signed in")).toBeTruthy(), { timeout: 3500 })
    expect(request).toHaveBeenCalledWith("qoder_auth_status", { loginId: "target-attempt" })
    expect(request.mock.calls.filter(([op]) => op === "qoder_auth_probe")).toHaveLength(2)
  })

  it("cancels an in-flight host start and ignores its delayed reply", async () => {
    let complete!: (receipt: unknown) => void
    request.mockImplementation(async (action) => {
      if (action === "qoder_auth_probe") return signedOut
      if (action === "qoder_auth_start") return new Promise((resolve) => { complete = resolve })
      return { status: "cancelled" }
    })
    mount()
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }))
    const started = request.mock.calls.find(([op]) => op === "qoder_auth_start")
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))
    complete({ loginId: "late-id", status: "pending" })
    await screen.findByRole("button", { name: "Sign in" })
    expect(request).toHaveBeenCalledWith("qoder_auth_cancel", {
      startRequestId: started?.[1]?.startRequestId,
      loginId: "",
    })
    expect(screen.queryByText("Awaiting authorization")).toBeNull()
  })
})
