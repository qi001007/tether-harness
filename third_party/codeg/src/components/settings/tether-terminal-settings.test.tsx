import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TetherTerminalSettings } from "./tether-terminal-settings"
import type { SystemTerminalSettings } from "@/lib/types"

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }))
vi.mock("@/lib/api", () => ({
  getSystemTerminalSettings: api.get, updateSystemTerminalSettings: api.update,
}))

describe("Tether target terminal settings", () => {
  let actual: SystemTerminalSettings
  beforeEach(() => {
    vi.resetAllMocks()
    actual = { default_shell: "pwsh", colorize_command_output: false }
    api.get.mockImplementation(async () => actual)
    api.update.mockImplementation(async (next: SystemTerminalSettings) => { actual = next })
  })

  it("keeps the target's existing values until the user changes one, then rereads the target", async () => {
    const view = render(<TetherTerminalSettings previous={{ default_shell: "bash" }} />)
    const output = await screen.findByRole("switch", { name: "命令输出着色" })
    expect(output).toHaveAttribute("aria-checked", "false")
    expect(api.update).not.toHaveBeenCalled()
    fireEvent.click(output)
    await waitFor(() => expect(output).toHaveAttribute("aria-checked", "true"))
    expect(api.update).toHaveBeenCalledWith({ default_shell: "pwsh", colorize_command_output: true })
    expect(api.get).toHaveBeenCalledTimes(2)
    view.unmount()
    render(<TetherTerminalSettings previous={{}} />)
    expect(await screen.findByRole("switch", { name: "命令输出着色" })).toHaveAttribute("aria-checked", "true")
  })

  it("reports a mismatch and shows the read-back value instead of claiming success", async () => {
    api.update.mockResolvedValue(undefined)
    render(<TetherTerminalSettings previous={{}} />)
    const output = await screen.findByRole("switch", { name: "命令输出着色" })
    fireEvent.click(output)
    expect(await screen.findByRole("alert")).toHaveTextContent("目标的设置与保存值不同")
    expect(output).toHaveAttribute("aria-checked", "false")
  })
})
