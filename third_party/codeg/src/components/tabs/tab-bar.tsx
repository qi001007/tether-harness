"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Reorder } from "motion/react"
import type { PanInfo } from "motion/react"
import { Maximize2, Minimize2, SquarePen } from "lucide-react"
import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import type { TabItem as TabItemData } from "@/contexts/tab-context"
import {
  useWorkspaceActions,
  useWorkspaceView,
} from "@/contexts/workspace-context"
import { useIsMobile } from "@/hooks/use-mobile"
import { useFolderTabsStore } from "@/stores/folder-tabs-store"
import {
  groupOfTab,
  useVisibleConversationLayout,
  useVisibleConversationTabs,
} from "@/stores/tab-store"
import {
  firstLeafId,
  leafIds,
  type SplitDirection,
} from "@/lib/tab-group-layout"
import {
  clientPointFromDrag,
  dropIndexFromMidpoints,
} from "@/lib/tab-drag-drop"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { useIsCoarsePointer } from "@/hooks/use-is-coarse-pointer"
import { moveTabDragGhost } from "./tab-drag-ghost"
import { STRIP_ICON_BTN } from "./strip-icon-button"
import { TabItem, type TabMoveTarget } from "./tab-item"

interface TabBarProps {
  /** Split-group strip: render only this group's tabs, highlight the GROUP's
   *  selected tab, and target new tabs/reorders at the group. Omitted = the
   *  single title-bar strip shown while unsplit. */
  groupId?: string
  /** Carry the conversation column's maximize/restore button. The column has
   *  one, so exactly one strip does: the unsplit strip, or while split the
   *  top-right group's — the strip in the unsplit one's place. */
  maximizeControl?: boolean
}

// Rendered inside the desktop conversation-column title strip while unsplit,
// or once per group shell (with `groupId`) while split. The old standalone
// mobile variant is gone — mobile shows the conversation detail header instead
// and navigates tabs from the sidebar.
export function TabBar({ groupId, maximizeControl = false }: TabBarProps) {
  const t = useTranslations("Folder.conversationCard")
  const { mode, conversationMaximized } = useWorkspaceView()
  const { toggleConversationMaximized } = useWorkspaceActions()
  const isMobile = useIsMobile()
  // Maximizing means covering the file column, so it is offered only while
  // there is one (fusion) — the file strip's own button follows the same rule.
  // Mobile shows one pane at a time and has nothing to cover.
  const showMaximize = maximizeControl && mode === "fusion" && !isMobile
  const tabsFollowFolder = useFolderTabsStore((s) => s.enabled)
  const tabs = useVisibleConversationTabs()
  const activeTabId = useTabStore((s) => s.activeTabId)
  const groupOf = useTabStore((s) => s.groupOf)
  const groupLayout = useTabStore((s) => s.groupLayout)
  const groupSelection = useTabStore((s) => s.groupSelection)
  const tileByGroup = useTabStore((s) => s.tileByGroup)
  const {
    switchTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    pinTab,
    toggleGroupTile,
    splitTab,
    moveTabToGroup,
    toggleGroupOrientation,
    dissolveGroup,
    unsplitAll,
    reorderTabs,
    reorderGroupTabs,
    updateTabDrag,
    endTabDrag,
  } = useTabActions()
  const allFolders = useAppWorkspaceStore((s) => s.allFolders)
  const branches = useAppWorkspaceStore((s) => s.branches)
  const { activeFolder } = useActiveFolder()
  const { openAgentsHome } = useWorkbenchRoute()

  // The group this strip represents (unsplit strip = the single first leaf),
  // its tabs, and its displayed "active" tab: the GROUP's selected tab — for
  // the focused group (and the unsplit strip) that IS the global active tab.
  const stripGroupId =
    groupId ??
    (tabs[0]
      ? groupOfTab(groupOf, groupLayout, tabs[0].id)
      : firstLeafId(groupLayout))
  const groupTabs = useMemo(
    () =>
      groupId == null
        ? tabs
        : tabs.filter(
            (tab) => groupOfTab(groupOf, groupLayout, tab.id) === groupId
          ),
    [tabs, groupId, groupOf, groupLayout]
  )
  const displayActiveId =
    groupId == null ? activeTabId : (groupSelection[groupId] ?? null)
  const isTileMode = !!tileByGroup[stripGroupId]
  const handleToggleTile = useCallback(
    () => toggleGroupTile(stripGroupId),
    [toggleGroupTile, stripGroupId]
  )

  // Split-group context-menu wiring, shared by every tab in this strip: the
  // groups on screen are the split targets. While tabs follow the folder that
  // is the folder's own layout, which the visible one narrows to its tabs
  // before the tab set is known.
  const visibleLayout = useVisibleConversationLayout()
  const orderedLeaves = useMemo(() => leafIds(visibleLayout), [visibleLayout])
  const isSplit = orderedLeaves.length > 1
  const canSplitMove = groupTabs.length >= 2
  const moveTargets = useMemo<TabMoveTarget[]>(() => {
    if (!isSplit) return []
    return orderedLeaves
      .map((leafId, index) => ({
        groupId: leafId,
        index: index + 1,
        title:
          tabs.find((tab) => tab.id === groupSelection[leafId])?.title ?? null,
      }))
      .filter((target) => target.groupId !== stripGroupId)
  }, [isSplit, orderedLeaves, tabs, groupSelection, stripGroupId])
  const handleSplit = useCallback(
    (tabId: string, direction: SplitDirection, move: boolean) =>
      splitTab(tabId, direction, { move }),
    [splitTab]
  )
  const handleToggleSplitOrientation = useCallback(
    () => toggleGroupOrientation(stripGroupId),
    [toggleGroupOrientation, stripGroupId]
  )
  const handleUnsplit = useCallback(
    () => dissolveGroup(stripGroupId),
    [dissolveGroup, stripGroupId]
  )

  // ── Cross-group drag & drop (split-group strips only) ────────────────────
  // The dragged tab itself is axis-locked to its own strip (Reorder drag="x" +
  // overflow clipping), so crossing groups is pointer-based: hit-test the
  // element under the cursor for another group's strip or shell, highlight it,
  // and commit the move on release. Same-group hits resolve to null — a drop
  // there is just the ordinary within-strip reorder.
  const isDropTarget = useTabStore(
    (s) => groupId != null && s.tabDrag?.overGroupId === groupId
  )
  const resolveDropTarget = useCallback(
    (
      clientX: number,
      clientY: number
    ): { gid: string; el: Element; strip: boolean } | null => {
      if (groupId == null) return null
      const el = document.elementFromPoint(clientX, clientY)
      if (!el) return null
      const strip = el.closest("[data-conv-group-strip]")
      if (strip) {
        const gid = strip.getAttribute("data-conv-group-strip")
        return gid && gid !== groupId ? { gid, el: strip, strip: true } : null
      }
      const shell = el.closest("[data-conv-group-shell]")
      if (shell) {
        const gid = shell.getAttribute("data-conv-group-shell")
        return gid && gid !== groupId ? { gid, el: shell, strip: false } : null
      }
      return null
    },
    [groupId]
  )
  const dragFrame = useRef<number | null>(null)
  const latestDrag = useRef<{ tab: TabItemData; x: number; y: number } | null>(null)
  const clearTabDrag = useCallback(() => {
    if (dragFrame.current != null) {
      cancelAnimationFrame(dragFrame.current)
      dragFrame.current = null
    }
    if (latestDrag.current) {
      latestDrag.current = null
      endTabDrag()
    }
  }, [endTabDrag])
  const crossDragEnabled = groupId != null && isSplit
  useEffect(() => clearTabDrag, [clearTabDrag, crossDragEnabled])

  const handleTabDrag = useCallback(
    (
      tab: TabItemData,
      event: MouseEvent | TouchEvent | PointerEvent,
      info: PanInfo
    ) => {
      const { x, y } = clientPointFromDrag(event, info)
      latestDrag.current = { tab, x, y }
      if (dragFrame.current != null) return

      dragFrame.current = requestAnimationFrame(() => {
        dragFrame.current = null
        const drag = latestDrag.current
        if (!drag) return
        const target = resolveDropTarget(drag.x, drag.y)
        moveTabDragGhost(drag.x, drag.y)
        updateTabDrag({
          tabId: drag.tab.id,
          title: drag.tab.title,
          overGroupId: target?.gid ?? null,
        })
      })
    },
    [resolveDropTarget, updateTabDrag]
  )
  const handleTabDragEnd = useCallback(
    (
      tab: TabItemData,
      event: MouseEvent | TouchEvent | PointerEvent,
      info: PanInfo
    ) => {
      const { x, y } = clientPointFromDrag(event, info)
      const target = resolveDropTarget(x, y)
      clearTabDrag()
      if (!target) return
      // Strip drop: land at the cursor position (midpoint count). Shell-body
      // drop: append (the store clamps the oversized index to the tail).
      const index = target.strip
        ? dropIndexFromMidpoints(
            x,
            Array.from(target.el.querySelectorAll("[data-tab-id]")).map(
              (tabEl) => {
                const rect = tabEl.getBoundingClientRect()
                return rect.left + rect.width / 2
              }
            )
          )
        : Number.MAX_SAFE_INTEGER
      moveTabToGroup(tab.id, target.gid, { index })
    },
    [resolveDropTarget, clearTabDrag, moveTabToGroup]
  )

  // New-conversation affordance enters the shared Agent home. A split group
  // carries its folder and target group so the later mode action stays scoped.
  const handleNewConversation = useCallback(() => {
    const groupOptions = groupId != null ? { targetGroup: groupId } : undefined
    if (groupId != null) {
      const selTab =
        groupTabs.find((tab) => tab.id === displayActiveId) ?? groupTabs[0]
      const selFolder = selTab
        ? allFolders.find((f) => f.id === selTab.folderId)
        : undefined
      if (selTab?.isChat === true || selFolder?.kind === "chat") {
        openAgentsHome(groupOptions)
        return
      }
      if (selTab && selFolder) {
        openAgentsHome({ projectId: selFolder.id, targetGroup: groupId })
        return
      }
      // Group context unresolvable (folder deleted) — fall through to the
      // active-folder default.
    }
    openAgentsHome({
      ...(activeFolder && activeFolder.kind !== "chat"
        ? { projectId: activeFolder.id }
        : {}),
      ...(groupId != null ? { targetGroup: groupId } : {}),
    })
  }, [
    activeFolder,
    allFolders,
    displayActiveId,
    groupId,
    groupTabs,
    openAgentsHome,
  ])

  const folderIndex = useMemo(() => {
    const map = new Map<number, { name: string }>()
    for (const f of allFolders) map.set(f.id, { name: f.name })
    return map
  }, [allFolders])

  const scrollRef = useRef<HTMLDivElement>(null)
  const isCoarsePointer = useIsCoarsePointer()
  const [touchSortingTabId, setTouchSortingTabId] = useState<string | null>(
    null
  )

  useEffect(() => {
    if (!displayActiveId || !scrollRef.current) return
    const el = scrollRef.current.querySelector(
      `[data-tab-id="${displayActiveId}"]`
    )
    el?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [displayActiveId])

  const handleReorder = useCallback(
    (nextTabs: TabItemData[]) => {
      if (isCoarsePointer && !touchSortingTabId) return
      if (groupId == null) {
        reorderTabs(nextTabs)
      } else {
        reorderGroupTabs(groupId, nextTabs)
      }
    },
    [groupId, isCoarsePointer, reorderGroupTabs, reorderTabs, touchSortingTabId]
  )

  const handleTouchSortingEnd = useCallback(
    () => setTouchSortingTabId(null),
    []
  )

  // While tabs follow the folder, the unsplit strip stays up for a folder with
  // nothing open: its "+" is how that folder gets its first conversation.
  if (groupTabs.length === 0 && (groupId != null || !tabsFollowFolder)) {
    return null
  }

  const activeIndex = groupTabs.findIndex((tab) => tab.id === displayActiveId)
  // When the LAST tab is active, the trailing new-conversation wrapper is its
  // right neighbour — it needs the same baseline inset a tab neighbour gets
  // (`data-adjacent-active`), so the active tab's right reverse-corner foot
  // doesn't leave a stray line poking out from under it (globals.css).
  const lastTabActive = activeIndex >= 0 && activeIndex === groupTabs.length - 1

  return (
    <div
      className={cn("tether-tab-strip", isDropTarget && "bg-primary/8")}
      data-conv-group-strip={groupId ?? undefined}
    >
      <Reorder.Group
        as="div"
        ref={scrollRef}
        role="tablist"
        axis="x"
        values={groupTabs}
        onReorder={handleReorder}
        layoutScroll
        className="tether-tab-strip-items"
        style={{ flexBasis: `calc(${groupTabs.length} * var(--tether-tab-width) + 2 * var(--tether-tab-corner))` }}
      >
        {groupTabs.map((tab, index) => {
          const folderInfo = folderIndex.get(tab.folderId)
          // Drafts are group-bound: no cross-group drag, no move / split-and-move
          // menu items. Within-group sorting (the Reorder.Group itself) is
          // untouched. Terminal tabs are pinned first-class panes, never drafts.
          const isDraft = tab.kind === "conversation" && tab.conversationId == null
          // Neighbours of the active tab inset their workspace-bg baseline so the
          // active tab's transparent reverse-corner foot (which flares over them)
          // doesn't leave a stray line under it (globals.css `data-adjacent-active`).
          const adjacentActive =
            activeIndex < 0
              ? undefined
              : index === activeIndex - 1
                ? "before"
                : index === activeIndex + 1
                  ? "after"
                  : undefined
          return (
            <TabItem
              key={tab.id}
              tab={tab}
              isActive={tab.id === displayActiveId}
              isTileMode={isTileMode}
              embedded
              adjacentActive={adjacentActive}
              folderName={folderInfo?.name ?? null}
              folderBranch={branches.get(tab.folderId) ?? null}
              isSplit={isSplit}
              canSplitMove={canSplitMove && !isDraft}
              canMoveToGroup={!isDraft}
              moveTargets={moveTargets}
              onTabDrag={crossDragEnabled && !isDraft ? handleTabDrag : undefined}
              onTabDragEnd={
                crossDragEnabled && !isDraft ? handleTabDragEnd : undefined
              }
              onSwitch={switchTab}
              onClose={closeTab}
              onCloseOthers={closeOtherTabs}
              onCloseAll={closeAllTabs}
              onPin={pinTab}
              onToggleTile={handleToggleTile}
              onSplit={handleSplit}
              onMoveToGroup={moveTabToGroup}
              onToggleSplitOrientation={handleToggleSplitOrientation}
              onUnsplit={handleUnsplit}
              onUnsplitAll={unsplitAll}
              isCoarsePointer={isCoarsePointer}
              isTouchSorting={touchSortingTabId === tab.id}
              onTouchSortingStart={setTouchSortingTabId}
              onTouchSortingEnd={handleTouchSortingEnd}
            />
          )
        })}
      </Reorder.Group>
      <div
        data-last-tab-active={lastTabActive || undefined}
        className="tab-strip-tail tether-tab-strip-controls ws-strip-line"
      >
        <button
          type="button"
          onClick={handleNewConversation}
          // Ghost-style CIRCULAR icon button (STRIP_ICON_BTN: the shape, the
          // midline seating and the frosted adaptive hover), evenly inset from
          // the strip's three visible edges so its round hover fill never
          // touches the last tab: seated against the group's `pt-1.5` top it
          // has 6px above and below, and `ml-1.5` adds a matching 6px LEFT gap
          // from the last tab's edge.
          className={cn(STRIP_ICON_BTN, "ml-1.5 mr-0.5 shrink-0")}
          aria-label={t("newConversation")}
          title={t("newConversation")}
        >
          <SquarePen className="h-3.5 w-3.5" />
        </button>
        {/* Prefer a 40px drag gap, but let it yield in narrow panes so the
            last tab can still expose its close button beside the controls. */}
        <div data-tauri-drag-region className="h-full min-w-0 flex-[1_1_2.5rem]" />
        {/* Maximize/restore, flush right like the file strip's own: the
            conversation column over the whole middle area with the file column
            hidden under it, and back. `mr-1.5` gives it the 6px inset from the
            strip's right edge it has above and below. */}
        {showMaximize && groupTabs.length > 0 && (
          <button
            type="button"
            onClick={toggleConversationMaximized}
            className={cn(
              STRIP_ICON_BTN,
              "mr-1.5",
              conversationMaximized && "text-primary"
            )}
            aria-label={conversationMaximized ? t("restore") : t("maximize")}
            aria-pressed={conversationMaximized}
            title={conversationMaximized ? t("restore") : t("maximize")}
          >
            {conversationMaximized ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    </div>
  )
}
