import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// Source-level guards for the top strips' corner reserves (ChromeReserve):
// what they slide with lives in CSS and in where the strips mount them, so the
// invariants are asserted on the source, as conversation-detail-panel-layout
// does for the rest of this layout.
const read = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8")
const flatCss = read("src/app/globals.css")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ")
const layout = read("src/app/workspace/layout.tsx")
const panel = read("src/components/conversations/conversation-detail-panel.tsx")

const RESERVE_SELECTOR =
  '.panel-slide-animating[data-panel-group-direction="horizontal"] .chrome-reserve'

describe("corner reserve slide", () => {
  it("uses the shared fast timing for the panels and reserves", () => {
    const timing = "var(--tether-motion-fast) var(--tether-ease)"
    expect(flatCss).toContain(`transition: flex-grow ${timing}, flex-basis ${timing}`)
    expect(flatCss).toContain(`${RESERVE_SELECTOR} { transition: width ${timing}; }`)
    expect(layout).toContain('getPropertyValue("--tether-motion-fast")')
  })

  it("cuts layout interpolation as soon as a splitter is grabbed", () => {
    expect(flatCss).toContain(
      '.panel-slide-animating:has([data-resize-handle-state="drag"]) > [data-panel]'
    )
  })

  // The nested vertical (terminal) group carries the same class while the
  // terminal slides, and no reserve follows the terminal.
  it("arms the reserve transition only from the horizontal shell group", () => {
    expect(flatCss).not.toContain(".panel-slide-animating .chrome-reserve")
  })

  // The opt-out has to repeat the full selector: a shorter one loses on
  // specificity and the reserves would keep sliding under reduced motion.
  it("snaps the reserves under reduced motion", () => {
    const reduced = flatCss.match(
      /@media \(prefers-reduced-motion: reduce\) \{ \.panel-slide-animating > \[data-panel\], ([^{]*) \{ transition: none; \} \}/
    )
    expect(reduced).not.toBeNull()
    expect(reduced![1]).toBe(RESERVE_SELECTOR)
  })

  it("routes every corner reserve in the workspace layout through ChromeReserve", () => {
    expect(layout).not.toMatch(/style=\{\{ width: (left|right)Reserve \}\}/)
    // The workbench-route band reserves the left corner too, and draws its
    // own bottom border — so no strip hairline on its reserve.
    expect(layout).toContain(
      "<ChromeReserve width={leftCornerWidth} line={false} />"
    )
  })

  // Width follows the side panel over the corner (that change slides); which
  // column holds the corner follows the workspace mode / which column is
  // maximized (that change snaps the layout), so it decides whether the
  // reserve is mounted — a reserve still animating after its column had moved
  // left a closing gap.
  it("mounts each reserve by corner ownership and sizes it by the side panel", () => {
    expect(layout).toContain(
      "const leftCornerWidth = sidebarOpen ? 0 : leftReserve"
    )
    expect(layout).toContain(
      "const rightCornerWidth = auxOpen ? 0 : rightReserve"
    )
    // The conversation column is the window's right edge with no file column
    // and while it is maximized over one.
    expect(layout).toContain(
      'const conversationFillsArea = mode === "conversation" || conversationMaximized'
    )
    expect(layout).toContain("const convHoldsRight = conversationFillsArea")
    expect(layout).toContain('const fileHoldsRight = mode === "fusion"')
    expect(layout).toContain("const fileHoldsLeft = filesMaximized")

    // Every conditionally mounted reserve, whatever its guard looks like — so a
    // reserve mounted on sidebar/aux state again shows up here.
    const guarded = [
      ...layout.matchAll(
        /\{([^{}]+?) &&\s*\(?\s*<ChromeReserve\b[^>]*?width=\{(\w+)\}/g
      ),
    ].map((m) => [m[1].trim(), m[2]])
    expect(guarded).toEqual([
      ["convHoldsRight", "rightCornerWidth"],
      ["fileHoldsLeft", "leftCornerWidth"],
      ["fileHoldsRight", "rightCornerWidth"],
    ])
    // The conversation column holds the left corner in both modes: its row
    // opens with an unconditional left reserve.
    expect(layout).toMatch(
      /\{!isConvSplit && \(\s*<div className="flex h-10 [^"]*">\s*<ChromeReserve width=\{leftCornerWidth\} \/>/
    )
  })

  it("mounts a split strip's right reserve only while the column holds the right edge", () => {
    const start = panel.indexOf("function SplitStripCornerReserve(")
    expect(start).toBeGreaterThan(-1)
    const body = panel.slice(start, panel.indexOf("\n}\n", start))
    expect(body).toContain(
      'const holdsRight = mode === "conversation" || conversationMaximized'
    )
    expect(body).toContain('if (side === "right" && !holdsRight) return null')
    expect(body).not.toContain("width <= 0")
    expect(body).toMatch(/:\s*auxOpen\s*\?\s*0\s*:\s*rightChromeReserve\(/)
    expect(body).toContain("return <ChromeReserve width={width} />")
  })
})
