"use client"

import { memo, useCallback, useEffect, useState } from "react"
import { ReceiptText } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { Tabs as TabsPrimitive } from "radix-ui"
import {
  TETHER_NAV_ICON_CLASS,
  TetherFolderOpenIcon,
} from "@/components/icons/tether-icons"
import {
  useAuxPanelContext,
  type AuxPanelTab,
} from "@/contexts/aux-panel-context"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useOptionalWorkspaceActions, useOptionalWorkspaceView } from "@/contexts/workspace-context"
import { useIsActiveChatMode } from "@/hooks/use-is-active-chat-mode"
import { useIsMobile } from "@/hooks/use-mobile"
import { usePlatform } from "@/hooks/use-platform"
import { useTabReselect } from "@/hooks/use-tab-reselect"
import { useZoomLevel } from "@/hooks/use-appearance"
import { useAuxTabOrder, type AuxTabOrder } from "@/lib/aux-panel-tab-order"
import { isDesktop } from "@/lib/platform"
import { rightChromeReserve } from "@/lib/window-chrome"
import { cn } from "@/lib/utils"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { OverlayHostHiddenProvider } from "@/components/ui/overlay-host-hidden"
import { AuxPanelTabRail } from "./aux-panel-tab-rail"
import { ChromeReserve } from "./chrome-reserve"
import { SessionDetailsTab } from "./aux-panel-session-details-tab"
import { FileTreeTab } from "./aux-panel-file-tree-tab"

const PANEL_BODIES = {
  session_details: memo(SessionDetailsTab),
  file_tree: memo(FileTreeTab),
}

const TAB_ICONS = {
  session_details: ReceiptText,
  file_tree: TetherFolderOpenIcon,
}

const FOLDER_TAB_LABEL_KEY: Record<"file_tree", "files"> = {
  file_tree: "files",
}

/** What the tab switchers list while the folder tabs are hidden. */
const SESSION_DETAILS_ONLY: AuxTabOrder = ["session_details"]

/**
 * Decide which aux-panel tabs are available and which to actually show.
 *
 * The folder-scoped tabs (files/changes/commits, and the project's automations,
 * tasks, issues and pull requests) only make sense with a real folder
 * workspace open, so chat sessions and the folderless state collapse to just
 * the Session Details tab. `effectiveTab` keeps the rendered selection
 * valid even when the stored `activeTab` is a now-hidden folder tab, avoiding a
 * one-frame flash before the reconciling effect corrects the stored value.
 */
export function resolveAuxTabView(
  activeTab: AuxPanelTab | null,
  activeFolderId: number | null,
  isChatMode: boolean
): { showFolderTabs: boolean; effectiveTab: AuxPanelTab | null } {
  const showFolderTabs = activeFolderId != null && !isChatMode
  return {
    showFolderTabs,
    effectiveTab: showFolderTabs || activeTab === null ? activeTab : "session_details",
  }
}

export function AuxPanel({ visible = true }: { visible?: boolean }) {
  const t = useTranslations("Folder.auxPanel.tabs")
  const tDetails = useTranslations("Folder.sessionDetails")
  const locale = useLocale()
  const toggleBrowserPane = useOptionalWorkspaceActions()?.toggleBrowserPane
  const browserVisible = useOptionalWorkspaceView()?.browserPaneVisible ?? false
  const { isOpen, activeTab, setActiveTab, setOpen } = useAuxPanelContext()
  const { activeFolderId } = useActiveFolder()
  const isChatMode = useIsActiveChatMode()
  const isMobile = useIsMobile()
  const { isWindows, isLinux } = usePlatform()
  const { zoomLevel } = useZoomLevel()
  const tabOrder = useAuxTabOrder()
  const [mountedTabs, setMountedTabs] = useState(() => new Set<AuxPanelTab>())

  const { showFolderTabs, effectiveTab } = resolveAuxTabView(
    isMobile ? activeTab ?? "session_details" : activeTab,
    activeFolderId,
    isChatMode
  )
  const showing = isOpen && visible
  const [hasOpened, setHasOpened] = useState(showing)
  if (showing && !hasOpened) setHasOpened(true)
  if (showing && effectiveTab && !mountedTabs.has(effectiveTab)) {
    setMountedTabs((prev) => new Set(prev).add(effectiveTab))
  }

  // Reconcile the stored selection when folder tabs disappear (e.g. entering a
  // chat session), so other consumers of `activeTab` stay in sync with what's
  // shown. Done in an effect — never a render-time setState on the provider.
  useEffect(() => {
    if (!showFolderTabs && activeTab === "file_tree") {
      setActiveTab("session_details")
    }
  }, [showFolderTabs, activeTab, setActiveTab])

  const handleTabValueChange = useCallback(
    (value: string) => {
      setActiveTab(value as AuxPanelTab)
    },
    [setActiveTab]
  )

  const closeTool = useCallback(() => {
    if (isMobile) setOpen(false)
    else setActiveTab(null)
  }, [isMobile, setActiveTab, setOpen])

  // The window-chrome overlay (terminal / aux / settings, plus the native
  // caption buttons on desktop Windows/Linux) floats over the top strip's
  // RIGHT end. The strip keeps exactly that much blank, so the title truncates
  // before it can run underneath.
  const winLinuxControls = isDesktop() && (isWindows || isLinux)
  const rightReserve = rightChromeReserve(winLinuxControls, zoomLevel)

  const tabLabel = useCallback(
    (tab: AuxPanelTab) => {
      if (tab === "session_details") return tDetails("menuLabel")
      return t(FOLDER_TAB_LABEL_KEY[tab])
    },
    [t, tDetails]
  )

  const shownTabs = showFolderTabs ? tabOrder : SESSION_DETAILS_ONLY

  if (!hasOpened) return null

  const panels = (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {[...mountedTabs].map((tab) => {
        const Body = PANEL_BODIES[tab]
        const selected = effectiveTab === tab
        const hidden = !showing || !selected
        return (
          <TabsPrimitive.Content
            key={tab}
            value={tab}
            forceMount
            className="workspace-view-motion absolute inset-0 overflow-hidden text-sm outline-none"
            data-visible={selected}
            inert={hidden || undefined}
            aria-hidden={hidden || undefined}
          >
            <OverlayHostHiddenProvider hidden={hidden}>
              <Body />
            </OverlayHostHiddenProvider>
          </TabsPrimitive.Content>
        )
      })}
    </div>
  )

  return (
    // Desktop: background matches the middle workspace (bg-background), not the
    // darker sidebar shade, so the right column reads as one surface with it.
    // Mobile (Drawer) is unchanged — keep the sidebar shade.
    <aside
      inert={!showing || undefined}
      aria-hidden={!showing || undefined}
      className={cn(
        "group/aux-panel flex h-full min-h-0 flex-col overflow-hidden text-sidebar-foreground select-none",
        // 桌面态背景交给 workspace 的 ws-surface wrapper，让背景图透出（未启用时
        // wrapper 等价 bg-background，零回归）；移动态是抽屉，保持不透明。
        isMobile ? "bg-sidebar" : ""
      )}
    >
      <Tabs
        value={effectiveTab ?? ""}
        onValueChange={handleTabValueChange}
        // The desktop switcher is a vertical rail, so ↑/↓ walk it; the mobile
        // row stays horizontal.
        orientation={isMobile ? "horizontal" : "vertical"}
        className="flex h-full min-h-0 flex-col gap-0"
      >
        {isMobile ? (
          <>
            {/* Mobile (Drawer): full-width underline tabs + a divider, in the
                stored order. Not draggable — a sideways drag in the row would
                fight the drawer's own swipe-to-close. */}
            <TabsList
              variant="line"
              className="h-10 w-full shrink-0 justify-start px-3 group-data-horizontal/tabs:h-10"
            >
              {shownTabs.map((tab) => (
                <MobileAuxTabTrigger
                  key={tab}
                  tab={tab}
                  label={tabLabel(tab)}
                  selected={tab === effectiveTab}
                  onReselect={closeTool}
                />
              ))}
              {/* Trailing drag region lets the empty part of the tab row move
                  the window. */}
              <div data-tauri-drag-region className="h-full min-w-0 flex-1" />
            </TabsList>
            {panels}
          </>
        ) : (
          <>
            {/* Desktop top strip: the selected tab's title where the tabs used
                to be (they moved to the rail below). It shares this h-10 row
                with the fixed top-right window-chrome overlay, which floats
                over the reserved slot at its end; the title and the empty
                remainder are window-drag regions, the row being the window's
                top edge.
                Off-image `bg-muted` matches the conversation/file strips +
                bottom StatusBar. With a workspace background image on, the
                composition-family pair `ws-transparent-bg ws-strip-line` makes
                this top strip go transparent (revealing the real background
                like the column body / conversation + file tab strips do) and
                draws a hairline bottom border to separate it from the tab
                content — both are `[data-workspace-bg="on"]`-gated, so
                off-image is unchanged. */}
            <div className="flex h-10 shrink-0 items-center bg-sidebar ws-surface-sidebar ws-transparent-bg ws-strip-line pl-3">
              <h2
                data-tauri-drag-region
                className="min-w-0 truncate text-[0.8125rem] leading-5 font-semibold"
              >
                {effectiveTab && tabLabel(effectiveTab)}
              </h2>
              <div data-tauri-drag-region className="h-full min-w-0 flex-1" />
              <ChromeReserve width={rightReserve} line={false} />
            </div>
            <div className="flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col">{panels}</div>
              <AuxPanelTabRail
                tabs={shownTabs}
                reorderable={showFolderTabs}
                icons={TAB_ICONS}
                labelOf={tabLabel}
                activeTab={effectiveTab}
                onReselect={closeTool}
                browserLabel={locale.startsWith("zh") ? "浏览器" : "Browser"}
                browserVisible={browserVisible}
                onToggleBrowser={toggleBrowserPane}
              />
            </div>
          </>
        )}
      </Tabs>
    </aside>
  )
}

/** One tab of the mobile drawer's row. A second tap dismisses the drawer. */
function MobileAuxTabTrigger({
  tab,
  label,
  selected,
  onReselect,
}: {
  tab: AuxPanelTab
  label: string
  selected: boolean
  onReselect: () => void
}) {
  const { triggerProps } = useTabReselect(selected, onReselect)
  const Icon = TAB_ICONS[tab]
  return (
    <TabsTrigger value={tab} title={label} aria-label={label} {...triggerProps}>
      <Icon className={TETHER_NAV_ICON_CLASS} />
    </TabsTrigger>
  )
}
