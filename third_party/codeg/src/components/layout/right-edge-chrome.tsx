"use client"

import {
  Activity,
  Columns2,
  PanelBottom,
  PanelRight,
  Terminal,
} from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { TetherTerminalIcon } from "@/components/icons/tether-icons"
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
import { useIsActiveChatMode } from "@/hooks/use-is-active-chat-mode"
import { useIsMac } from "@/hooks/use-is-mac"
import { useShortcutSettings } from "@/hooks/use-shortcut-settings"
import { useZoomLevel } from "@/hooks/use-appearance"
import { formatShortcutLabel } from "@/lib/keyboard-shortcuts"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import {
  isHerdrSupportedAgent,
  launchHerdrViaHost,
  readHostHerdrAvailable,
} from "@/lib/tether-magpie"
import { rightChromeClusterWidth } from "@/lib/window-chrome"

const AGENT_CLI_CMD: Record<string, string> = {
  codex: "codex",
  qoder: "qoder",
  gemini: "gemini",
  claude_code: "claude",
  open_code: "opencode",
  open_claw: "openclaw",
  code_buddy: "codebuddy",
  kimi_code: "kimi",
  qwen_code: "qwen",
  minimax_code: "mcode",
  command_code: "command-code",
  cursor: "cursor-agent",
}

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
  const { activeFolder } = useActiveFolder()
  const isChatMode = useIsActiveChatMode()
  const { isConversations } = useWorkbenchRoute()
  const { isOpen: auxPanelOpen, toggle: toggleAuxPanel } = useAuxPanelContext()
  const { isOpen: terminalOpen, toggle: toggleTerminal } = useTerminalContext()
  const { openTerminalTab, openSplitTerminals } = useTabActions()
  const activeAgentType = useTabStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.agentType ??
      "codex"
  )
  const isMac = useIsMac()
  const { shortcuts } = useShortcutSettings()
  const { zoomLevel } = useZoomLevel()
  const embedded = tetherPickMode() !== ""
  const herdrAvailable = readHostHerdrAvailable()
  const showHerdrOption =
    embedded && herdrAvailable !== false && isHerdrSupportedAgent(activeAgentType)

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
                  className={`h-6 w-6 hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10 ${terminalOpen ? "bg-accent" : ""}`}
                  disabled={!activeFolder}
                  title={tTitleBar("withShortcut", {
                    label: tTitleBar("toggleTerminal"),
                    shortcut: formatShortcutLabel(shortcuts.toggle_terminal, isMac),
                  })}
                  aria-label={tTitleBar("toggleTerminal")}
                >
                  <TetherTerminalIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuItem onSelect={() => toggleTerminal()}>
                  <PanelBottom className="h-3.5 w-3.5" />
                  <span>{isZh ? "底部终端面板" : "Bottom Terminal Panel"}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!activeFolder}
                  onSelect={() => {
                    if (!activeFolder) return
                    const cmd = AGENT_CLI_CMD[activeAgentType]
                    openTerminalTab(activeFolder.id, activeFolder.path, {
                      agentType: activeAgentType,
                      title: `${isZh ? "终端" : "Terminal"} · ${activeFolder.name}`,
                      ...(cmd ? { initialCommand: cmd } : {}),
                    })
                  }}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>{isZh ? "新建终端标签" : "New Terminal Tab"}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!activeFolder}
                  onSelect={() => {
                    if (!activeFolder) return
                    const cmd = AGENT_CLI_CMD[activeAgentType]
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
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>{isZh ? "左右分屏终端" : "Split Terminals"}</span>
                </DropdownMenuItem>
                {showHerdrOption ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={!activeFolder}
                      onSelect={() => {
                        if (!activeFolder) return
                        launchHerdrViaHost(activeFolder.path, activeAgentType)
                      }}
                    >
                      <Activity className="h-3.5 w-3.5" />
                      <span>{isZh ? "Herdr 多窗格终端" : "Herdr Multi-Pane"}</span>
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="icon"
              className={`h-6 w-6 hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10 ${auxPanelOpen ? "bg-accent" : ""}`}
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
              <PanelRight className="h-3.5 w-3.5" />
            </Button>
          </>
        )}
        <WorkbenchRouteChromeActions
          buttonClassName="h-6 w-6 hover:bg-foreground/10 hover:text-foreground/80 dark:hover:bg-foreground/10"
          iconClassName="h-3.5 w-3.5"
        />
        </div>
    </div>
  )
}
