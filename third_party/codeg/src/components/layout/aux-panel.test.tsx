import { act, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactNode } from "react"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { AuxPanelTab } from "@/lib/aux-panel-tab-order"

// jsdom has no layout, so Motion can never decide that a dragged tab crossed
// its neighbour. The fake keeps the wiring that matters here — the order the
// group reports while a drag is live, and the release that ends it — and hands
// both to the test to drive.
const motion = vi.hoisted(() => ({
  onReorder: null as ((next: unknown[]) => void) | null,
  dragStart: new Map<string, () => void>(),
  dragEnd: new Map<string, () => void>(),
}))
vi.mock("motion/react", async () => {
  const { useLayoutEffect } = await import("react")
  const MOTION_ONLY = new Set([
    "as",
    "axis",
    "values",
    "onReorder",
    "value",
    "drag",
    "layout",
    "whileDrag",
    "onDragStart",
    "onDragEnd",
  ])
  const domProps = (props: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(props).filter(([key]) => !MOTION_ONLY.has(key))
    )
  function Group(
    props: Record<string, unknown> & {
      children?: ReactNode
      onReorder: (next: unknown[]) => void
    }
  ) {
    const { onReorder } = props
    useLayoutEffect(() => {
      motion.onReorder = onReorder
    })
    return <div {...domProps(props)}>{props.children}</div>
  }
  function Item(
    props: Record<string, unknown> & {
      children?: ReactNode
      value: string
      onDragStart: () => void
      onDragEnd: () => void
    }
  ) {
    const { value, onDragStart, onDragEnd } = props
    useLayoutEffect(() => {
      motion.dragStart.set(value, onDragStart)
      motion.dragEnd.set(value, onDragEnd)
    })
    return <div {...domProps(props)}>{props.children}</div>
  }
  return { Reorder: { Group, Item } }
})

// The tab bodies are whole subsystems of their own; only which one shows
// matters here.
vi.mock("./aux-panel-session-details-tab", () => ({
  SessionDetailsTab: () => <div data-testid="body-session_details" />,
}))
vi.mock("./aux-panel-file-tree-tab", () => ({
  FileTreeTab: () => <div data-testid="body-file_tree" />,
}))
const scene = vi.hoisted(() => ({
  toggleBrowserPane: vi.fn(),
  browserPaneVisible: false,
  isOpen: true,
  initialTab: "session_details" as AuxPanelTab,
  folderId: 1 as number | null,
  chatMode: false,
  mobile: false,
}))
vi.mock("@/contexts/workspace-context", () => ({
  useOptionalWorkspaceActions: () => ({ toggleBrowserPane: scene.toggleBrowserPane }),
  useOptionalWorkspaceView: () => ({ browserPaneVisible: scene.browserPaneVisible }),
}))
// A live selection and open state, so a press on the rail really switches the
// panel, and a click that closes it really does.
vi.mock("@/contexts/aux-panel-context", async () => {
  const { useCallback, useState } = await import("react")
  return {
    useAuxPanelContext: () => {
      const [activeTab, setTab] = useState<AuxPanelTab | null>(scene.initialTab)
      const [isOpen, setIsOpen] = useState(scene.isOpen)
      const setActiveTab = useCallback((tab: AuxPanelTab | null) => setTab(tab), [])
      const setOpen = useCallback((open: boolean) => setIsOpen(open), [])
      return { isOpen, activeTab, setActiveTab, setOpen }
    },
  }
})
vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({ activeFolderId: scene.folderId }),
}))
vi.mock("@/hooks/use-is-active-chat-mode", () => ({
  useIsActiveChatMode: () => scene.chatMode,
}))
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => scene.mobile }))
vi.mock("@/hooks/use-platform", () => ({
  usePlatform: () => ({ isMac: true, isWindows: false, isLinux: false }),
}))
vi.mock("@/hooks/use-appearance", () => ({
  useZoomLevel: () => ({ zoomLevel: 100 }),
}))

import enMessages from "@/i18n/messages/en.json"
import { resetAuxTabOrderCacheForTests } from "@/lib/aux-panel-tab-order"
import { RIGHT_CHROME_CLUSTER } from "@/lib/window-chrome"

import { AuxPanel, resolveAuxTabView } from "./aux-panel"

const KEY = "workspace:right-sidebar-tab-order"

/** The rail in the built-in order, by name. */
const BUILT_IN = ["Session Details", "Files"]
const REVERSED: AuxPanelTab[] = ["file_tree", "session_details"]
const REVERSED_NAMES = [...BUILT_IN].reverse()

function renderPanel() {
  const panel = (visible: boolean) => (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <AuxPanel visible={visible} />
    </NextIntlClientProvider>
  )
  const view = render(panel(true))
  return { ...view, setVisible: (visible: boolean) => view.rerender(panel(visible)) }
}

function rail(): HTMLElement {
  const el = document.querySelector<HTMLElement>("[data-aux-tab-rail]")
  if (!el) throw new Error("no tab rail rendered")
  return el
}

/** The rail's tabs, top to bottom, by name. */
function railTabs(): string[] {
  return within(rail())
    .getAllByRole("tab", { hidden: true })
    .map((tab) => tab.getAttribute("aria-label") ?? "")
}

const storedOrder = () => JSON.parse(localStorage.getItem(KEY) ?? "null")

/** What another window writing the key looks like from this one. */
function writeFromAnotherWindow(value: unknown) {
  localStorage.setItem(KEY, JSON.stringify(value))
  window.dispatchEvent(
    new StorageEvent("storage", { key: KEY, newValue: JSON.stringify(value) })
  )
}

describe("resolveAuxTabView", () => {
  it("shows all tabs and keeps the selection in a folder workspace", () => {
    expect(resolveAuxTabView("file_tree", 1, false)).toEqual({
      showFolderTabs: true,
      effectiveTab: "file_tree",
    })
    expect(resolveAuxTabView("session_details", 1, false)).toEqual({
      showFolderTabs: true,
      effectiveTab: "session_details",
    })
  })

  it("collapses to Session Details in chat mode, even with a bound folder", () => {
    // A bound chat conversation has a (hidden) folder id but is chat mode.
    expect(resolveAuxTabView("file_tree", 1, true)).toEqual({
      showFolderTabs: false,
      effectiveTab: "session_details",
    })
  })

  it("collapses to Session Details when no folder is open", () => {
    expect(resolveAuxTabView("file_tree", null, false)).toEqual({
      showFolderTabs: false,
      effectiveTab: "session_details",
    })
  })

  it("overrides a stale folder-tab selection with a valid shown tab", () => {
    // Stored selection is a folder tab but folder tabs are hidden: the shown
    // tab must fall back so Radix never points at a triggerless value.
    expect(resolveAuxTabView("file_tree", null, false).effectiveTab).toBe(
      "session_details"
    )
  })
})

describe("AuxPanel", () => {
  beforeEach(() => {
    localStorage.clear()
    resetAuxTabOrderCacheForTests()
    Object.assign(scene, {
      isOpen: true,
      initialTab: "session_details",
      folderId: 1,
      chatMode: false,
      mobile: false,
      browserPaneVisible: false,
    })
    motion.onReorder = null
    motion.dragStart.clear()
    motion.dragEnd.clear()
  })

  it("renders nothing while closed", () => {
    scene.isOpen = false
    const { container } = renderPanel()
    expect(container).toBeEmptyDOMElement()
  })

  it("lists every tab on the vertical rail, in the built-in order by default", () => {
    renderPanel()
    expect(railTabs()).toEqual(BUILT_IN)
    expect(rail()).toHaveAttribute("role", "tablist")
    expect(rail()).toHaveAttribute("aria-orientation", "vertical")
    expect(rail()).toBeVisible()
  })

  it("titles the strip with the selected tab where the tabs used to be", () => {
    scene.initialTab = "file_tree"
    renderPanel()
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Files"
    )
    // The strip no longer hosts a tab switcher of its own.
    expect(screen.getAllByRole("tablist")).toHaveLength(1)
  })

  it("keeps the title clear of the window-chrome overlay", () => {
    renderPanel()
    const strip = screen.getByRole("heading", { level: 2 }).parentElement
    const reserve = strip?.querySelector<HTMLElement>(".chrome-reserve")
    expect(reserve?.style.width).toBe(`${RIGHT_CHROME_CLUSTER}px`)
    expect(screen.getByRole("heading", { level: 2 })).toHaveClass(
      "min-w-0",
      "truncate"
    )
  })

  it("switches the panel from the rail and retitles it", () => {
    renderPanel()
    expect(screen.getByTestId("body-session_details")).toBeVisible()

    // Radix tabs activate on mousedown, not click.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Files" }), {
      button: 0,
    })
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Files")
    expect(screen.getByTestId("body-file_tree")).toBeVisible()
    expect(screen.getByRole("tab", { name: "Files" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
  })

  it("closes only the selected tool and restores its mounted body and rail", async () => {
    const user = userEvent.setup()
    renderPanel()

    const details = screen.getByTestId("body-session_details")
    const files = screen.getByRole("tab", { name: "Files" })
    await user.click(files)
    const tree = screen.getByTestId("body-file_tree")
    expect(files).toHaveAttribute("aria-selected", "true")

    await user.click(files)
    expect(files).toHaveAttribute("aria-selected", "false")
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Browser" })).toBeVisible()

    await user.click(files)
    expect(screen.getByTestId("body-file_tree")).toBe(tree)
    expect(screen.getByTestId("body-session_details")).toBe(details)
  })

  it("keeps tool bodies mounted while the entire panel is hidden", () => {
    const { setVisible } = renderPanel()
    const details = screen.getByTestId("body-session_details")
    const files = screen.getByRole("tab", { name: "Files" })
    fireEvent.mouseDown(files, { button: 0 })
    const tree = screen.getByTestId("body-file_tree")

    setVisible(false)
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument()
    setVisible(true)
    expect(screen.getByTestId("body-file_tree")).toBe(tree)
    expect(screen.getByTestId("body-session_details")).toBe(details)
    expect(screen.getByRole("tabpanel", { name: "Files" })).toBeInTheDocument()
  })

  it("toggles the browser independently of the visible tool", () => {
    scene.toggleBrowserPane.mockClear()
    scene.browserPaneVisible = true
    renderPanel()
    const browser = screen.getByRole("button", { name: "Browser" })
    expect(browser).toHaveAttribute("aria-pressed", "true")
    fireEvent.click(browser)
    expect(scene.toggleBrowserPane).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("tabpanel", { name: "Session Details" })).toBeInTheDocument()
  })

  it("keeps the panel when a press on the tab showing turns into a drag", async () => {
    const user = userEvent.setup()
    renderPanel()
    const details = screen.getByRole("tab", { name: "Session Details" })

    await user.pointer({ keys: "[MouseLeft>]", target: details })
    act(() => motion.dragStart.get("session_details")?.())
    await user.pointer({ keys: "[/MouseLeft]", target: details })
    act(() => motion.dragEnd.get("session_details")?.())

    expect(rail()).toBeVisible()
    expect(details).toHaveAttribute("aria-selected", "true")
  })

  it("leaves Enter and Space on the tab showing to the tabs", async () => {
    const user = userEvent.setup()
    renderPanel()
    const details = screen.getByRole("tab", { name: "Session Details" })

    // A press that ends off the tab sends its click elsewhere, so nothing
    // consumes the press it started. The keyboard's clicks after it must not.
    await user.pointer([
      { keys: "[MouseLeft>]", target: details },
      { target: screen.getByRole("heading", { level: 2 }) },
      { keys: "[/MouseLeft]" },
    ])
    act(() => details.focus())
    await user.keyboard("{Enter}")
    await user.keyboard(" ")

    expect(rail()).toBeVisible()
    expect(details).toHaveAttribute("aria-selected", "true")
  })

  it("follows the stored order, and a reorder made in another window", () => {
    localStorage.setItem(KEY, JSON.stringify(REVERSED))
    renderPanel()
    expect(railTabs()).toEqual(REVERSED_NAMES)

    act(() => writeFromAnotherWindow(["session_details", "file_tree"]))
    expect(railTabs()).toEqual(BUILT_IN)
  })

  it("ignores removed tabs in a previously saved rail order", () => {
    localStorage.setItem(KEY, JSON.stringify(["git_log", ...REVERSED]))
    renderPanel()
    expect(railTabs()).toEqual(REVERSED_NAMES)
  })

  it("saves a dragged order once, on release", () => {
    renderPanel()
    act(() => motion.dragStart.get("file_tree")?.())
    act(() => motion.onReorder?.(REVERSED))
    expect(railTabs()).toEqual(REVERSED_NAMES)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(document.body).toHaveClass("select-none")
    act(() => motion.dragEnd.get("file_tree")?.())
    expect(storedOrder()).toEqual(REVERSED)
    expect(document.body).not.toHaveClass("select-none")
  })

  it("writes nothing when a drag ends where it started", () => {
    localStorage.setItem(KEY, JSON.stringify(REVERSED))
    renderPanel()
    const setItem = vi.spyOn(Storage.prototype, "setItem")

    const swapped = [...REVERSED]
    ;[swapped[0], swapped[1]] = [swapped[1], swapped[0]]
    act(() => motion.onReorder?.(swapped))
    act(() => motion.onReorder?.([...REVERSED]))
    act(() => motion.dragEnd.get("file_tree")?.())

    expect(setItem).not.toHaveBeenCalledWith(KEY, expect.anything())
    setItem.mockRestore()
  })

  it("moves the focused tab with Alt+↑/↓ and keeps it focused", () => {
    renderPanel()
    const files = screen.getByRole("tab", { name: "Files" })
    expect(files).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown")
    act(() => files.focus())

    fireEvent.keyDown(files, { key: "ArrowUp", altKey: true })
    expect(railTabs()).toEqual(REVERSED_NAMES)
    expect(storedOrder()).toEqual(REVERSED)
    expect(files).toHaveFocus()

    fireEvent.keyDown(files, { key: "ArrowDown", altKey: true })
    expect(railTabs()).toEqual(BUILT_IN)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it("leaves plain and other-modifier arrows to the tabs' own navigation", () => {
    renderPanel()
    const files = screen.getByRole("tab", { name: "Files" })
    act(() => files.focus())
    fireEvent.keyDown(files, { key: "ArrowUp" })
    fireEvent.keyDown(files, { key: "ArrowUp", altKey: true, metaKey: true })
    fireEvent.keyDown(files, { key: "ArrowUp", altKey: true, shiftKey: true })
    expect(railTabs()).toEqual(BUILT_IN)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it("leaves the details and browser controls available in chat mode", () => {
    scene.chatMode = true
    scene.initialTab = "file_tree"
    renderPanel()

    expect(railTabs()).toEqual(["Session Details"])
    expect(screen.getByRole("button", { name: "Browser" })).toBeVisible()
    expect(screen.getByRole("tabpanel", { name: "Session Details" })).toBeInTheDocument()
  })

  it("lists the tabs in the stored order on mobile, without the title strip or the rail", () => {
    localStorage.setItem(KEY, JSON.stringify(REVERSED))
    scene.mobile = true
    renderPanel()

    expect(document.querySelector("[data-aux-tab-rail]")).toBeNull()
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull()
    const list = screen.getByRole("tablist")
    expect(list).toHaveAttribute("aria-orientation", "horizontal")
    expect(
      within(list)
        .getAllByRole("tab")
        .map((tab) => tab.getAttribute("aria-label"))
    ).toEqual(REVERSED_NAMES)
  })

  it("closes the mobile tool drawer content on reselect", async () => {
    scene.mobile = true
    const user = userEvent.setup()
    renderPanel()

    const files = screen.getByRole("tab", { name: "Files" })
    await user.click(files)
    expect(screen.getByRole("tabpanel", { name: "Files" })).toBeInTheDocument()
    await user.click(files)
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument()
  })

  it("falls back to Session Details when a work tab's folder tabs go away", () => {
    scene.initialTab = "file_tree"
    scene.folderId = null
    renderPanel()
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Session Details"
    )
    expect(
      screen.getByRole("tabpanel", { name: "Session Details" })
    ).toHaveAttribute("data-state", "active")
  })
})
