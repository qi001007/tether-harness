// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import en from "@/i18n/messages/en.json"
import { GeminiAccountKey } from "./gemini-account-key"

it("submits only over the native key bridge and clears the field before accepting its receipt", () => {
  const send = vi.fn()
  let reply!: (value: { id: string; status: string }) => void
  vi.stubGlobal("__tetherGeminiAccountBridge", {
    send,
    onReply(listener: typeof reply) {
      reply = listener
      return () => {}
    },
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <GeminiAccountKey />
      </NextIntlClientProvider>
    )
    const field = screen.getByLabelText<HTMLInputElement>("GEMINI_API_KEY")
    const key = "fictional_fixture_key_1234"
    fireEvent.change(field, { target: { value: key } })
    fireEvent.click(screen.getByRole("button", { name: "Verify and save" }))
    expect(send).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), key })
    expect(field.value).toBe("")
    expect(window.location.hash).toBe("")
    act(() => reply({ id: "other-request", status: "configured" }))
    expect(screen.queryByRole("status")).toBeNull()
    act(() => reply({ id: send.mock.calls[0][0].id, status: "configured" }))
    expect(screen.getByRole("status").textContent).toMatch(/saved on the target/)
    expect(field.value).toBe("")
  } finally {
    vi.unstubAllGlobals()
  }
})
