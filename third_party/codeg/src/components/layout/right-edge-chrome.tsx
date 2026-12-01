"use client"

import {
  Activity,
  Columns2,
  PanelBottom,
  Terminal,
} from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import {
  TETHER_TOOLBAR_ICON_CLASS,
  TetherPanelRightIcon,
  TetherTerminalIcon,
} from "@/components/icons/tether-icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useAuxPanelContext } from "@/contexts/aux-panel-context"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import { useTerminalContext } from "@/contexts/terminal-context"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { WorkbenchRouteChromeActions } from "@/components/workbench/workbench-content"
import { agentCliCommand } from "@/components/workspace/tether-agent-home"
import { useIsActiveChatMode } from "@/hooks/use-is-active-chat-mode"
import { useIsMac } from "@/hooks/use-is-mac"
import { useShortcutSettings } from "@/hooks/use-shortcut-settings"
import { useZoomLevel } from "@/hooks/use-appearance"
import { formatShortcutLabel } from "@/lib/keyboard-shortcuts"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import { herdrCapabilityMessage, useHerdrCapability } from "@/lib/terminal/herdr"
import { rightChromeClusterWidth } from "@/lib/window-chrome"

/**
 * Contents of the window's fixed top-RIGHT chrome overlay: terminal + aux-panel
 * toggles (conversations) or the active route's own page-level controls
 * (full-page routes), then settings. `FolderLayoutShell` pins this at the
 * window's top-right
 * corner (to the LEFT of the Windows/Linux caption buttons) so it never moves —
 * or re-mounts — when the aux panel opens or closes. Preserves the old title
 * bar's disabled predicates and active styling. A leading drag filler right-
 * aligns the cluster and lets its empty space move the window; the fixed width
 * matches the right-edge column's reservation (see `rightChromeReserve`).
 */
export function RightEdgeChrome() {
  const tTitleBar = useTranslations("Folder.folderTitleBar")
  const locale = useLocale()
  const isZh = locale.startsWith("zh")
  const nativeTerminalLabel = isZh ? "原生终端" : "Native Terminal"
  const { activeFolder } = useActiveFolder()
  const isChatMode = useIsActiveChatMode()
  const { isConversations } = useWorkbenchRoute()
  const { isOpen: auxPanelOpen, toggle: toggleAuxPanel } = useAuxPanelContext()
  const { isOpen: terminalOpen, toggle: toggleTerminal } = useTerminalContext()
  const { openTerminalTab, openSplitTerminals, openHerdrTab } = useTabActions()
  const activeAgentType = useTabStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.agentType ??
      "codex"
  )
  const agentCommand = agentCliCommand(activeAgentType)
  const isMac = useIsMac()
  const { shortcuts } = useShortcutSettings()
  const { zoomLevel } = useZoomLevel()
  const embedded = tetherPickMode() !== ""
  const herdrCapability = useHerdrCapability(embedded)
  const herdrStatus = herdrCapabilityMessage(herdrCapability, isZh)
  const terminalActions = useTranslations("TetherAgentHome.actions")

  return (
    <div
      className="flex h-full items-center"
      style={{ width: rightChromeClusterWidth(zoomLevel) }}
    >
      {/* Empty head is a window-drag region; buttons stay flush right. */}
      <div data-tauri-drag-region className="h-full min-w-0 flex-1" />
      <div className="flex items-center gap-1 pr-3">
        {isConversations && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={`tether-toolbar-tone h-6 w-6 hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10 ${terminalOpen ? "bg-accent" : ""}`}
                  disabled={!activeFolder}
                  title={tTitleBar("withShortcut", {
                    label: tTitleBar("toggleTerminal"),
                    shortcut: formatShortcutLabel(shortcuts.toggle_terminal, isMac),
                  })}
                  aria-label={tTitleBar("toggleTerminal")}
                >
                  <TetherTerminalIcon className={TETHER_TOOLBAR_ICON_CLASS} strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuItem onSelect={() => toggleTerminal()}>
                  <PanelBottom className={TETHER_TOOLBAR_ICON_CLASS} strokeWidth={1.75} />
                  <span>{isZh ? "底部终端面板" : "Bottom Terminal Panel"}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!activeFolder}
                  onSelect={() => {
                    if (!activeFolder) return
                    openTerminalTab(activeFolder.id, activeFolder.path, {
                      agentType: activeAgentType,
                      title: `${nativeTerminalLabel} · ${activeFolder.name}`,
                    })
                  }}
                >
                  <TetherTerminalIcon className={TETHER_TOOLBAR_ICON_CLASS} />
                  <span>{nativeTerminalLabel}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!activeFolder || !agentCommand}
                  onSelect={() => {
                    if (!activeFolder || !agentCommand) return
                    openTerminalTab(activeFolder.id, activeFolder.path, {
                      agentType: activeAgentType,
                      title: `${terminalActions("agentTerminal")} · ${activeFolder.name}`,
                      initialCommand: agentCommand,
                    })
                  }}
                >
                  <Terminal className={TETHER_TOOLBAR_ICON_CLASS} strokeWidth={1.75} />
                  <span>{terminalActions("agentTerminal")}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!activeFolder}
                  onSelect={() => {
                    if (!activeFolder) return
                    const cmd = agentCommand
                    openSplitTerminals(activeFolder.id, activeFolder.path, {
                      primary: {
                        agentType: activeAgentType,
                        title: cmd
                          ? `${activeAgentType} ${isZh ? "终端" : "Terminal"}`
                          : `${isZh ? "终端" : "Terminal"} · ${activeFolder.name}`,
                        ...(cmd ? { initialCommand: cmd } : {}),
                      },
                      secondary: {
                        agentType: activeAgentType,
                        title: `${isZh ? "终端" : "Terminal"} · ${activeFolder.name}`,
                      },
                    })
                  }}
                >
                  <Columns2 className={TETHER_TOOLBAR_ICON_CLASS} strokeWidth={1.75} />
                  <span>{terminalActions("splitTerminals")}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {embedded && (
              <Button
                variant="ghost"
                size="icon"
                className="tether-toolbar-tone h-6 w-6 hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10"
                disabled={!activeFolder || herdrCapability !== "ready"}
                title={herdrStatus ? `Herdr · ${herdrStatus}` : "Herdr"}
                aria-label="Herdr"
                onClick={() => {
                  if (!activeFolder) return
                  void openHerdrTab(activeFolder.id, activeFolder.path, activeAgentType)
                }}
              >
                <Activity className={TETHER_TOOLBAR_ICON_CLASS} strokeWidth={1.75} />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className={`tether-toolbar-tone h-6 w-6 hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10 ${auxPanelOpen ? "bg-accent" : ""}`}
              onClick={toggleAuxPanel}
              disabled={!activeFolder && !isChatMode}
              title={tTitleBar("withShortcut", {
                label: tTitleBar("toggleAuxPanel"),
                shortcut: formatShortcutLabel(
                  shortcuts.toggle_aux_panel,
                  isMac
                ),
              })}
            >
              <TetherPanelRightIcon className={TETHER_TOOLBAR_ICON_CLASS} />
            </Button>
          </>
        )}
        <WorkbenchRouteChromeActions
          buttonClassName="tether-toolbar-tone h-6 w-6 [&_svg]:[stroke-width:1.75] hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10"
          iconClassName={TETHER_TOOLBAR_ICON_CLASS}
        />
      </div>
    </div>
  )
}
