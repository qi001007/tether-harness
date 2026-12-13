"use client"

import { memo, useState } from "react"
import { OverlayHostHiddenProvider } from "@/components/ui/overlay-host-hidden"
import {
  useWorkspaceFileTabs,
  type BrowserWorkspaceTab,
  type FileWorkspaceTab,
} from "@/contexts/workspace-context"
import { isDesktop } from "@/lib/transport"
import { BrowserTabView } from "./browser-tab-view"

/** Retain visited iframes (including their bridge grants) in mount order. A
 * move in the tab strip must not reinsert an iframe and reload its document. */
export function KeptBrowserTabs() {
  const { activeFileTab, fileTabs, allFileTabs } = useWorkspaceFileTabs()
  const active = activeFileTab?.kind === "browser" ? activeFileTab : null

  // The Tauri surfaces already outlive their host and keep their own native
  // visibility and suspension lifecycle. Its inactive hosts need no DOM.
  if (isDesktop()) {
    return active ? <KeptBrowserTab key={active.id} tab={active} shown /> : null
  }
  return <BrowserFrames active={active} tabs={allFileTabs ?? fileTabs} />
}

function BrowserFrames({ active, tabs }: {
  active: BrowserWorkspaceTab | null
  tabs: FileWorkspaceTab[]
}) {
  const browserTabs = new Map(
    tabs.filter((tab) => tab.kind === "browser").map((tab) => [tab.id, tab])
  )
  const [visited, setVisited] = useState<string[]>([])
  const kept = visited.filter((id) => browserTabs.has(id))
  if (active && !kept.includes(active.id)) kept.push(active.id)
  if (kept.length !== visited.length || kept.some((id, i) => id !== visited[i])) {
    setVisited(kept)
  }

  return kept.map((id) => {
    const tab = browserTabs.get(id)
    return tab ? <KeptBrowserTab key={id} tab={tab} shown={id === active?.id} /> : null
  })
}

const KeptBrowserTab = memo(function KeptBrowserTab({ tab, shown }: {
  tab: BrowserWorkspaceTab
  shown: boolean
}) {
  return (
    <div
      className="workspace-view-motion workspace-browser-view absolute inset-0"
      data-visible={shown}
      inert={!shown || undefined}
      aria-hidden={!shown || undefined}
    >
      <OverlayHostHiddenProvider hidden={!shown}>
        <BrowserTabView tab={tab} />
      </OverlayHostHiddenProvider>
    </div>
  )
})
