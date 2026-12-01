import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}))

import { AppToaster } from "./app-toaster"
import {
  isNativeSurfaceOccluded,
  isNativeSurfaceOcclusionPassive,
  requestNativeSurfaceReclaim,
  resetNativeSurfaceOcclusionForTests,
} from "@/lib/browser/native-surface-occlusion"

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function expectRemoved(message: string) {
  // Sonner applies a programmatic dismissal on animation frames before
  // starting its exit timer. Flush React between those two phases.
  await advance(40)
  await advance(200)
  expect(screen.queryByText(message)).not.toBeInTheDocument()
}

afterEach(async () => {
  cleanup()
  toast.dismiss()
  resetNativeSurfaceOcclusionForTests()
  if (vi.isFakeTimers()) {
    await advance(250)
    vi.useRealTimers()
  }
})

/**
 * The toaster must live in the BODY, not where it is mounted. Every dialog
 * portals to the body at z-50, while the workspace shell's root is
 * `fixed inset-0` — a stacking context that would cap sonner's z-index no
 * matter how large it is. A toast raised from an open dialog (the error that
 * explains why a button did nothing) painted underneath it.
 */
describe("AppToaster", () => {
  it("mounts the toaster on the body rather than in the tree that renders it", async () => {
    const { container } = render(
      <div id="shell" className="fixed inset-0">
        <AppToaster position="bottom-right" />
      </div>
    )

    // Sonner's own container is not inside the (stacking-context-forming)
    // shell that rendered it…
    expect(container.querySelector("section[aria-live='polite']")).toBeNull()

    toast.error("project folder is on 'feature'")
    const message = await screen.findByText("project folder is on 'feature'")
    // …and neither is the toast it raises.
    expect(container.contains(message)).toBe(false)
    expect(message.closest("#shell")).toBeNull()
    expect(document.body.contains(message)).toBe(true)
  })
})

/**
 * A toast raised over a built-in browser tab is not behind the page in any
 * way a z-index could fix: a child webview is a native view painted above
 * every DOM element of the window. The toaster therefore holds a passive
 * occlusion lease for as long as a toast is on screen — see
 * `native-surface-occlusion` for what the hosts do with "passive".
 */
describe("AppToaster occlusion", () => {
  it("holds the browser surfaces down while a toast is on screen", async () => {
    render(<AppToaster position="bottom-right" />)
    expect(isNativeSurfaceOccluded()).toBe(false)

    const id = toast.error("the folder moved")
    await screen.findByText("the folder moved")
    await waitFor(() => expect(isNativeSurfaceOccluded()).toBe(true))
    // Passive: nobody opened this, so the page keeps the keyboard and gets a
    // say in how long it lasts.
    expect(isNativeSurfaceOcclusionPassive()).toBe(true)

    await act(async () => {
      toast.dismiss(id)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await waitFor(() => expect(isNativeSurfaceOccluded()).toBe(false))
  })

  it("takes the toasts away when a page is reached for", async () => {
    render(<AppToaster position="bottom-right" />)
    toast.message("a background task finished")
    await screen.findByText("a background task finished")
    await waitFor(() => expect(isNativeSurfaceOccluded()).toBe(true))

    await act(async () => {
      requestNativeSurfaceReclaim()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await waitFor(() => expect(isNativeSurfaceOccluded()).toBe(false))
  })
})

describe("AppToaster feedback lifetimes", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it.each([
    ["success", 2500],
    ["info", 3000],
    ["warning", 6000],
    ["error", 12000],
  ] as const)(
    "closes a %s toast at the default %i ms, not before",
    async (type, duration) => {
      const onAutoClose = vi.fn()
      render(<AppToaster />)
      toast[type]("saved", { onAutoClose })
      // Sonner publishes to its React subscribers on a zero-delay timer.
      await advance(0)
      expect(screen.getByText("saved")).toBeInTheDocument()

      await advance(duration - 1)
      expect(screen.getByText("saved")).toBeInTheDocument()
      expect(onAutoClose).not.toHaveBeenCalled()
      await advance(1)
      expect(onAutoClose).toHaveBeenCalledTimes(1)
      await expectRemoved("saved")
      expect(onAutoClose).toHaveBeenCalledTimes(1)
    }
  )

  it("honours an explicit duration and never auto-closes Infinity", async () => {
    const onAutoClose = vi.fn()
    render(<AppToaster />)
    toast.info("quick", { duration: 1000, onAutoClose })
    toast.info("forever", { duration: Infinity })
    await advance(0)

    await advance(999)
    expect(screen.getByText("quick")).toBeInTheDocument()
    expect(onAutoClose).not.toHaveBeenCalled()
    await advance(1)
    expect(onAutoClose).toHaveBeenCalledTimes(1)
    await expectRemoved("quick")
    expect(screen.getByText("forever")).toBeInTheDocument()

    // Past every shared feedback timing (~12 s) it is still there.
    await advance(60_000)
    expect(screen.getByText("forever")).toBeInTheDocument()
  })

  it("never auto-closes a loading toast", async () => {
    render(<AppToaster />)
    const id = toast.loading("working")
    toast.loading("still working", { duration: 1000 })
    await advance(0)
    await advance(60_000)
    expect(screen.getByText("working")).toBeInTheDocument()
    expect(screen.getByText("still working")).toBeInTheDocument()

    const onAutoClose = vi.fn()
    toast.success("finished", { id, onAutoClose })
    await advance(0)
    await advance(2499)
    expect(onAutoClose).not.toHaveBeenCalled()
    await advance(1)
    expect(onAutoClose).toHaveBeenCalledTimes(1)
  })

  it("pauses the countdown while hovered and resumes on leave", async () => {
    const onAutoClose = vi.fn()
    render(<AppToaster />)
    toast.success("hover me", { onAutoClose })
    await advance(0)
    const message = screen.getByText("hover me")

    await advance(1000)
    fireEvent.mouseOver(message)
    await advance(10_000)
    expect(message).toBeInTheDocument()
    expect(onAutoClose).not.toHaveBeenCalled()

    fireEvent.mouseOut(message, { relatedTarget: document.body })
    await advance(1499)
    expect(message).toBeInTheDocument()
    expect(onAutoClose).not.toHaveBeenCalled()
    await advance(1)
    expect(onAutoClose).toHaveBeenCalledTimes(1)
    await expectRemoved("hover me")
  })

  it("pauses the countdown while the document is hidden and resumes when it returns", async () => {
    const onAutoClose = vi.fn()
    const visibility = vi
      .spyOn(document, "hidden", "get")
      .mockReturnValue(false)
    try {
      render(<AppToaster />)
      toast.success("backgrounded", { onAutoClose })
      await advance(0)
      const message = screen.getByText("backgrounded")

      await advance(1000)
      // A backgrounded page must not burn the lifetime nobody can see.
      visibility.mockReturnValue(true)
      fireEvent(document, new Event("visibilitychange"))
      await advance(10_000)
      expect(message).toBeInTheDocument()
      expect(onAutoClose).not.toHaveBeenCalled()

      // Back in view: the remaining 1500 ms runs out as usual.
      visibility.mockReturnValue(false)
      fireEvent(document, new Event("visibilitychange"))
      await advance(1499)
      expect(message).toBeInTheDocument()
      expect(onAutoClose).not.toHaveBeenCalled()
      await advance(1)
      expect(onAutoClose).toHaveBeenCalledTimes(1)
      await expectRemoved("backgrounded")
    } finally {
      visibility.mockRestore()
    }
  })

  it.each([undefined, 2500])(
    "waits until hover and keyboard focus have both left (duration %s)",
    async (duration) => {
      const onAutoClose = vi.fn()
      render(<AppToaster closeButton />)
      toast.success("keep reading", { duration, onAutoClose })
      await advance(0)
      const close = screen.getByRole("button", { name: "Close toast" })
      await advance(1000)

      await act(async () => close.focus())
      await advance(3000)
      expect(close).toHaveFocus()
      expect(onAutoClose).not.toHaveBeenCalled()

      fireEvent.mouseOver(close)
      fireEvent.mouseOut(close, { relatedTarget: document.body })
      await advance(3000)
      expect(onAutoClose).not.toHaveBeenCalled()

      await act(async () => close.blur())
      await advance(1499)
      expect(onAutoClose).not.toHaveBeenCalled()
      await advance(1)
      expect(onAutoClose).toHaveBeenCalledTimes(1)
      await expectRemoved("keep reading")
    }
  )

  it("fires onAutoClose exactly once when the lifetime ends", async () => {
    const onAutoClose = vi.fn()
    render(<AppToaster />)
    toast.success("track me", { duration: 1000, onAutoClose })
    await advance(0)

    await advance(999)
    expect(onAutoClose).not.toHaveBeenCalled()
    await advance(1)
    expect(onAutoClose).toHaveBeenCalledTimes(1)
    expect(onAutoClose).toHaveBeenCalledWith(
      expect.objectContaining({ title: "track me" })
    )
    await advance(250)
    expect(onAutoClose).toHaveBeenCalledTimes(1)
  })

  it("preserves onDismiss and cancels pending feedback on dismissal or unmount", async () => {
    const onDismiss = vi.fn()
    const onAutoClose = vi.fn()
    const { unmount } = render(<AppToaster closeButton />)
    toast.success("close manually", { onDismiss, onAutoClose })
    await advance(0)
    fireEvent.click(screen.getByRole("button", { name: "Close toast" }))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    await advance(250)
    expect(screen.queryByText("close manually")).not.toBeInTheDocument()
    toast.success("unmount before expiry", { onAutoClose })
    await advance(0)
    expect(screen.getByText("unmount before expiry")).toBeInTheDocument()
    unmount()
    await advance(5000)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onAutoClose).not.toHaveBeenCalled()
  })

  it.each([undefined, 2500])(
    "resumes other feedback after the focused toast is dismissed (duration %s)",
    async (duration) => {
      const onAutoClose = vi.fn()
      const onDismiss = vi.fn()
      render(<AppToaster />)
      const id = toast.info("dismiss while focused", {
        duration: Infinity,
        closeButton: true,
        onDismiss,
      })
      toast.success("waiting for focus", { duration, onAutoClose })
      await advance(0)
      const close = screen.getByRole("button", { name: "Close toast" })
      await act(async () => close.focus())

      toast.dismiss(id)
      await expectRemoved("dismiss while focused")
      expect(onDismiss).toHaveBeenCalledTimes(1)
      await advance(2500)
      expect(onAutoClose).toHaveBeenCalledTimes(1)
      await expectRemoved("waiting for focus")
    }
  )

  it("starts a new explicit timer after the last focused toast closes", async () => {
    const onAutoClose = vi.fn()
    render(<AppToaster closeButton />)
    toast.info("last focused toast", { duration: Infinity })
    await advance(0)
    const close = screen.getByRole("button", { name: "Close toast" })
    await act(async () => close.focus())
    fireEvent.click(close)
    await expectRemoved("last focused toast")

    toast.info("new toast", { duration: 1000, onAutoClose })
    await advance(0)
    await advance(999)
    expect(onAutoClose).not.toHaveBeenCalled()
    await advance(1)
    expect(onAutoClose).toHaveBeenCalledTimes(1)
    await expectRemoved("new toast")
  })
})
