"use client"

import { useCallback } from "react"
import { createPortal } from "react-dom"
import { useTabStore } from "@/contexts/tab-context"

let ghostElement: HTMLDivElement | null = null
let ghostTransform = ""

export function moveTabDragGhost(x: number, y: number) {
  ghostTransform = `translate3d(${x + 10}px, ${y + 12}px, 0)`
  if (ghostElement) ghostElement.style.transform = ghostTransform
}

/**
 * Floating chip that follows the pointer while a conversation tab is dragged
 * over ANOTHER split group. The dragged tab itself is axis-locked inside its
 * own strip (Reorder `drag="x"` + overflow clipping), so this ghost is the
 * only visual that crosses group boundaries — it appears exactly while a
 * foreign drop target is live, alongside that target's highlight.
 *
 * Portal to <body>: ancestors animate with transforms, which would re-anchor
 * `position: fixed` to themselves instead of the viewport.
 *
 * Text-selection suppression during a drag is NOT here: it belongs to every tab
 * drag (within-group sorting, the unsplit strip), not just the cross-group ones
 * that produce a ghost, so `TabItem` holds it via `drag-selection-guard`.
 */
export function TabDragGhost() {
  const drag = useTabStore((s) => s.tabDrag)
  const attachGhost = useCallback((element: HTMLDivElement | null) => {
    ghostElement = element
    if (element) element.style.transform = ghostTransform
  }, [])
  if (!drag || drag.overGroupId == null) return null
  return createPortal(
    <div
      ref={attachGhost}
      aria-hidden
      className="pointer-events-none fixed left-0 top-0 z-[100] flex max-w-56 items-center rounded-md border border-border bg-background/95 px-2.5 py-1 text-xs text-foreground shadow-md"
    >
      <span className="truncate">{drag.title}</span>
    </div>,
    document.body
  )
}
