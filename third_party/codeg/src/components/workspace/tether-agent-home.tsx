"use client"

import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import {
  Activity,
  Blocks,
  BookOpenText,
  Bot,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Code2,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Info,
  KeyRound,
  Loader2,
  MessageSquare,
  Package,
  Plug,
  Plus,
  Rocket,
  RotateCw,
  Save,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"
import { AgentPanelLoading } from "./agent-panel-loading"
import { WorkModePicker } from "./tether-work-modes"
import { requestTasksFocus } from "@/lib/workbench-focus"
import { readWorkModes, rememberWorkMode, type WorkMode } from "@/lib/tether-work-modes"
import { AgentIcon } from "@/components/agent-icon"
import {
  TetherFolderOpenIcon,
  TetherTerminalIcon,
} from "@/components/icons/tether-icons"
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DeepSeekConfigPanel,
} from "@/components/settings/deepseek-config-panel"
import { DeepSeekModelListEditor } from "@/components/settings/deepseek-model-list-editor"
import { McpSettings } from "@/components/settings/mcp-settings"
import { ModelProviderSettings } from "@/components/settings/model-provider-settings"
import { SkillsSettings } from "@/components/settings/skills-settings"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/instant-collapsible"
import { Switch } from "@/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { WorkbenchPageTitle } from "@/components/workbench/workbench-page-title"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import {
  useWorkbenchRoute,
  type AgentsHomeConfigTab,
} from "@/contexts/workbench-route-context"
import { useAcpAgents } from "@/hooks/use-acp-agents"
import { useSlidingHighlight } from "@/hooks/use-sliding-highlight"

import {
  acpDetectAgentLocalVersion,
  acpDownloadAgentBinary,
  acpPreflight,
  acpUpdateAgentConfig,
  acpUpdateAgentPreferences,
  acpUpdateSystemAgent,
  codexPollDeviceCode,
  codexRequestDeviceCode,
  createModelProvider,
  listModelProviders,
} from "@/lib/api"
import { TetherAgentAccountsPanel, TetherTargetAccountPanel } from "@/components/workspace/tether-agent-accounts-panel"
import { requestTetherPick, tetherPickMode } from "@/lib/tether-folder-pick"
import {
  bindNodeAgentCli, bindNodeAntigravityCli, nodeCliForAgent, openNodeCliTerminal, refreshNodeCliCatalog, resetNodeAgentCli,
  supplementalNodeCliAgents, useNodeCliCatalog, type NodeCliAgent,
} from "@/lib/tether-node-cli"
import { prepareStructuredDshConversation, nativeDshError } from "@/lib/native-dsh"
import { herdrCapabilityMessage, supportsHerdrAgent, useHerdrCapability } from "@/lib/terminal/herdr"
import {
  requestTetherExtensionsOverviewRefresh,
  requestTetherMagpieControl,
  type MagpieHostInfo,
} from "@/lib/tether-magpie"
import {
  MODEL_PROVIDER_AGENT_TYPES,
  type AcpAgentInfo,
  type AgentType,
  type FolderDetail,
  type ModelProviderInfo,
  type PreflightResult,
} from "@/lib/types"
import { cn, copyTextToClipboard } from "@/lib/utils"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useLocale, useTranslations } from "next-intl"
import { useShallow } from "zustand/react/shallow"

const QoderConfigPanel = lazy(() =>
  import("@/components/settings/qoder-config-panel").then((mod) => ({
    default: mod.QoderConfigPanel,
  }))
)
const AntigravityConfigPanel = lazy(() =>
  import("@/components/settings/antigravity-config-panel").then((mod) => ({
    default: mod.AntigravityConfigPanel,
  }))
)
const CursorConfigPanel = lazy(() =>
  import("@/components/settings/cursor-config-panel").then((mod) => ({
    default: mod.CursorConfigPanel,
  }))
)
const AgentConfiguration = lazy(() =>
  import("@/components/settings/acp-agent-settings").then((mod) => ({
    default: mod.AcpAgentSettings,
  }))
)
const AddCustomAgentDialog = lazy(() =>
  import("@/components/settings/add-custom-agent-dialog").then((mod) => ({
    default: mod.AddCustomAgentDialog,
  }))
)

/** Vendor CLI used by the Agent terminal tab; ACP-only adapters open a plain shell. */
const AGENT_CLI: Record<string, string> = {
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

const ZH_AGENT_DESCRIPTIONS: Partial<Record<string, string>> = {
  claude_code: "Anthropic Claude 原生智能体运行环境（ACP）",
  codex: "OpenAI Codex CLI 智能体运行环境（ACP）",
  deepseek: "DeepSeek ACP 智能体",
  gemini: "Google Gemini CLI 智能体运行环境（ACP）",
  qoder: "Qoder 智能体运行环境",
  antigravity: "Google Antigravity 智能体运行环境",
  cursor: "Cursor Agent 运行环境",
  open_code: "OpenCode 终端与结构化混合智能体",
  open_claw: "OpenClaw 开放智能体运行环境",
}

const SIDEBAR_WIDTH_KEY = "tether:agent-home:sidebar-width"
const SIDEBAR_DEFAULT_WIDTH = 240
const SIDEBAR_MIN_WIDTH = 200
const SIDEBAR_MAX_WIDTH = 340

type AgentPanelTab = "launch" | "auth" | "configuration" | "extensions"
type ExtensionSubTab = "mcp" | "skills"
type CodexLoginStatus = "idle" | "requesting" | "polling" | "success" | "error"

export type ExtensionsOverviewSource = {
  id: string
  label: string
  readonly?: boolean
  config_present?: boolean
  mcp_count?: number
  mcp_scan_error?: boolean
  mcp_servers?: Array<{ name: string; transport?: string }>
  skills_count?: number
  skills_scan_error?: boolean
  skills?: string[]
}

export type ExtensionsOverviewInfo = {
  readonly?: boolean
  sources?: ExtensionsOverviewSource[]
}

declare global {
  interface Window {
    __tetherHostCapabilities?: {
      herdrAvailable?: boolean
      agentAccountsBridge?: boolean
      agentCliPathPicker?: boolean
      agentCliPickerNames?: boolean
      magpie?: MagpieHostInfo
      extensionsOverview?: ExtensionsOverviewInfo
    }
  }
}

export function agentCliCommand(agentType: AgentType): string | undefined {
  return AGENT_CLI[agentType]
}

const CLI_LOOKUP_NAMES: Record<string, string> = {
  antigravity: "agy", cursor: "cursor-agent", kiro: "kiro-cli", minimax: "mcode", trae: "traecli",
}

function AgentCliLocation({
  path,
  agentId,
  cliNames,
  selectedPath,
  targetPath,
  targetPlatform,
  installDir,
  isZh,
  refreshing,
  onRefresh,
}: {
  path?: string
  agentId: string
  cliNames?: string[]
  selectedPath?: string
  targetPath?: string
  targetPlatform?: NodeCliAgent["platform"]
  installDir?: string
  isZh: boolean
  refreshing: boolean
  onRefresh: () => void
}) {
  if (path) {
    return (
      <p className="flex min-w-0 items-start gap-2 text-[11px] text-muted-foreground">
        <span className="shrink-0">{isZh ? "目标 CLI" : "Target CLI"}</span>
        <code className="min-w-0 select-text break-all" title={path}>{path}</code>
      </p>
    )
  }

  const names = agentId === "qoder" ? ["qoderclicn", "qodercli"] : [CLI_LOOKUP_NAMES[agentId] ?? agentId]
  const windows = targetPlatform ? targetPlatform === "win32" : /^([a-z]:[\\/]|\\\\)/i.test(targetPath ?? "")
  const posix = targetPlatform ? targetPlatform !== "win32" : !windows && Boolean(targetPath?.startsWith("/"))
  const winCommand = agentId === "antigravity" ? "where.exe agy.exe"
    : "where.exe " + (cliNames?.length ? cliNames : names.flatMap((name) => [name + ".cmd", name + ".exe"])).join(" ")
  const unixCommand = "command -v " + (cliNames?.length ? cliNames : names).join(" ")

  return (
    <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{selectedPath
          ? (isZh ? "所选 CLI 已失效，请重选" : "Selected CLI unavailable. Choose it again.")
          : (isZh ? "目标设备未识别 CLI" : "CLI not found on target")}</span>
        <button type="button" onClick={onRefresh} disabled={refreshing}
          className="inline-flex items-center gap-1 rounded px-1 text-foreground hover:bg-foreground/5 disabled:opacity-50"
          aria-busy={refreshing}>
          <RotateCw aria-hidden className={cn("size-3", refreshing && "motion-safe:animate-spin")} />
          {isZh ? "重新探测" : "Detect again"}
        </button>
      </div>
      {selectedPath && <code className="select-text break-all">{selectedPath}</code>}
      {!!cliNames?.length && <p>{isZh ? "选择" : "Choose"} <code>{cliNames.join(" / ")}</code></p>}
      <details>
        <summary className="w-fit cursor-pointer hover:text-foreground">{isZh ? "怎么找" : "Find the CLI"}</summary>
        <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1">
          <span>{isZh ? "在目标设备终端运行" : "Run on the target"} </span>
          {!posix && <code className="select-text break-all">{winCommand}</code>}
          {!windows && <code className="select-text break-all">{unixCommand}</code>}
        </div>
        {installDir && <p>{isZh ? "默认安装目录" : "Default install folder"} <code className="select-text break-all">{installDir}</code></p>}
      </details>
    </div>
  )
}

function readHostMagpieInfo(): MagpieHostInfo | null {
  if (typeof window === "undefined") return null
  const val = window.__tetherHostCapabilities?.magpie
  return val && typeof val === "object" ? val : null
}

function readHostAgentAccountsBridge(): boolean {
  if (typeof window === "undefined") return false
  return window.__tetherHostCapabilities?.agentAccountsBridge === true
}

function readHostExtensionsOverview(): ExtensionsOverviewInfo | null {
  if (typeof window === "undefined") return null
  const val = window.__tetherHostCapabilities?.extensionsOverview
  return val && typeof val === "object" ? val : null
}

function readPersistedSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT_WIDTH
  try {
    const raw = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY))
    if (
      Number.isFinite(raw) &&
      raw >= SIDEBAR_MIN_WIDTH &&
      raw <= SIDEBAR_MAX_WIDTH
    ) {
      return Math.round(raw)
    }
  } catch {
    // ignore storage errors
  }
  return SIDEBAR_DEFAULT_WIDTH
}

export function TetherAgentPage() {
  const locale = useLocale()
  const pendingDsh = useRef(false)
  const t = useTranslations("TetherAgentHome")
  const allFolders = useAppWorkspaceStore(
    useShallow((state) => state.allFolders)
  )
  const {
    openNewConversationTab,
    openTab,
    bindConversationTab,
    openTerminalTab,
    openSplitTerminals,
    openHerdrTab,
  } = useTabActions()
  const {
    openConversations,
    requestedAgentType,
    requestedProjectId,
    requestedTargetGroup,
    requestedConfigTab,
    clearRequestedConfigTab,
    setRoute,
  } = useWorkbenchRoute()
  const initialAgentType = useTabStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.agentType ??
      undefined
  )
  const selectedProject =
    allFolders.find((folder) => folder.id === requestedProjectId && folder.kind !== "chat") ??
    null

  const handleOpenStructured = useCallback(
    async (agentType: AgentType, mode: WorkMode) => {
      if (!selectedProject) return
      if (agentType === "deepseek" && tetherPickMode()) {
        if (pendingDsh.current) return
        pendingDsh.current = true
        const notice = toast.loading(locale.startsWith("zh") ? "正在打开对话…" : "Opening conversation…")
        try {
          const { conversationId } = await prepareStructuredDshConversation(selectedProject.id)
          if (!conversationId) throw new Error(locale.startsWith("zh") ? "未收到会话编号" : "Missing conversation ID")
          rememberWorkMode(conversationId, mode)
          if (requestedTargetGroup) {
            const { tabId } = openNewConversationTab(selectedProject.id, selectedProject.path, {
              forceAgent: agentType, targetGroup: requestedTargetGroup,
            })
            bindConversationTab(tabId, conversationId, agentType, "", conversationId, selectedProject.id, selectedProject.path)
          } else {
            openTab(selectedProject.id, conversationId, agentType, true)
          }
          openConversations()
          return
        } catch (error) {
          if ((error as { code?: string })?.code !== "upgrade_required") {
            toast.error(nativeDshError(error, locale))
            return
          }
        } finally {
          pendingDsh.current = false
          toast.dismiss(notice)
        }
      }
      const { tabId } = openNewConversationTab(selectedProject.id, selectedProject.path, {
        forceAgent: agentType,
        ...(requestedTargetGroup ? { targetGroup: requestedTargetGroup } : {}),
      })
      rememberWorkMode(tabId, mode)
      openConversations()
    },
    [
      selectedProject,
      requestedTargetGroup,
      openConversations,
      openNewConversationTab,
      openTab,
      bindConversationTab,
      locale,
    ]
  )

  const handleOpenTerminalTab = useCallback(
    (agent: AcpAgentInfo | null, options?: { blank?: boolean; herdrMode?: WorkMode }) => {
      if (!selectedProject) return
      if (options?.herdrMode) {
        if (!agent) return
        void openHerdrTab(
          selectedProject.id,
          selectedProject.path,
          agent.agent_type,
          requestedTargetGroup ?? undefined,
          options.herdrMode
        ).then((opened) => {
          if (opened) openConversations()
        })
        return
      }
      const isBlank = options?.blank === true
      const command =
        isBlank || !agent ? undefined : agentCliCommand(agent.agent_type)
      const title = isBlank
        ? `${t("actions.terminal")} · ${selectedProject.name}`
        : `${agent?.name || "Agent"} ${t("actions.terminal")}`
      openTerminalTab(selectedProject.id, selectedProject.path, {
        agentType: agent?.agent_type ?? "deepseek",
        title,
        ...(command ? { initialCommand: command } : {}),
        ...(requestedTargetGroup ? { targetGroup: requestedTargetGroup } : {}),
      })
      openConversations()
    },
    [openConversations, openHerdrTab, openTerminalTab, requestedTargetGroup, selectedProject, t]
  )

  const handleOpenSplitTerminals = useCallback(
    (agent: AcpAgentInfo) => {
      if (!selectedProject) return
      const command = agentCliCommand(agent.agent_type)
      const termLabel = t("actions.terminal")
      openSplitTerminals(selectedProject.id, selectedProject.path, {
        primary: {
          agentType: agent.agent_type,
          title: command
            ? `${agent.name} ${termLabel}`
            : `${termLabel} · ${selectedProject.name}`,
          ...(command ? { initialCommand: command } : {}),
        },
        secondary: {
          agentType: agent.agent_type,
          title: `${termLabel} · ${selectedProject.name}`,
        },
        ...(requestedTargetGroup ? { targetGroup: requestedTargetGroup } : {}),
      })
      openConversations()
    },
    [openConversations, openSplitTerminals, requestedTargetGroup, selectedProject, t]
  )

  return (
    <TetherAgentHome
      initialAgentType={initialAgentType}
      requestedAgentType={requestedAgentType ?? undefined}
      requestedConfigTab={requestedConfigTab}
      onConsumeRequestedConfigTab={clearRequestedConfigTab}
      selectedProject={selectedProject}
      onOpenProjectTasks={(folderId) => {
        requestTasksFocus({ folderId })
        setRoute("tasks")
      }}
      onOpenStructured={handleOpenStructured}
      onOpenTerminalTab={handleOpenTerminalTab}
      onOpenSplitTerminals={handleOpenSplitTerminals}
    />
  )
}

export function TetherAgentPageTitle() {
  const t = useTranslations("TetherAgentHome")
  const hasTabs = useTabStore((state) => state.tabs.length > 0)
  return <WorkbenchPageTitle title={t("title")} backLabel={hasTabs ? t("backToSession") : undefined} />
}

type EnvRow = { key: string; value: string }
type HomeTranslator = (
  key: string,
  values?: Record<string, string | number>
) => string

const PANEL_TABS: Array<{
  id: AgentPanelTab
  labelKey: string
  icon: typeof Rocket
}> = [
  { id: "launch", labelKey: "tabs.launch", icon: Rocket },
  { id: "auth", labelKey: "tabs.auth", icon: KeyRound },
  { id: "configuration", labelKey: "tabs.configuration", icon: SlidersHorizontal },
  { id: "extensions", labelKey: "tabs.extensions", icon: Blocks },
]


function distributionLabel(value: string, t: HomeTranslator) {
  switch (value) {
    case "builtin":
      return t("distribution.builtin")
    case "npm":
      return t("distribution.npm")
    case "system":
      return t("distribution.system")
    case "custom":
      return t("distribution.custom")
    default:
      return value || "—"
  }
}

function describeConnectionSource(
  agent: AcpAgentInfo,
  providers: ModelProviderInfo[],
  magpieVerified: boolean,
  t: HomeTranslator
): { label: string; configured: boolean } {
  const agentProviders = providers.filter(
    (p) => p.agent_type === agent.agent_type
  )
  const deepseekKey = agent.env?.DEEPSEEK_API_KEY?.trim()
  if (agent.agent_type === "deepseek") {
    if (deepseekKey) {
      return { label: t("conn.deepseekApi"), configured: true }
    }
    if (agentProviders.length > 0) {
      return {
        label: t("conn.apiProviders", { count: agentProviders.length }),
        configured: true,
      }
    }
    if (magpieVerified) {
      return { label: "Magpie", configured: true }
    }
    return { label: t("status.needsApiKey"), configured: false }
  }
  const hasKeyEnv = Object.keys(agent.env || {}).some(
    (k) => /KEY|TOKEN|BASE_URL|MODEL/i.test(k) && Boolean(agent.env?.[k]?.trim())
  )
  if (agentProviders.length > 0 && hasKeyEnv) {
    return {
      label: t("conn.apiProviders", { count: agentProviders.length }),
      configured: true,
    }
  }
  if (agentProviders.length > 0) {
    return {
      label: t("conn.accountProviders", { count: agentProviders.length }),
      configured: true,
    }
  }
  return {
    label: hasKeyEnv ? t("conn.customEnv") : t("conn.accountCli"),
    configured: true,
  }
}

function mapRequestedTab(
  requestedConfigTab?: AgentsHomeConfigTab | null
): { panelTab: AgentPanelTab; extTab?: ExtensionSubTab } | null {
  switch (requestedConfigTab) {
    case "agent":
    case "providers":
      return { panelTab: "auth" }
    case "configuration":
      return { panelTab: "configuration" }
    case "mcp":
      return { panelTab: "extensions", extTab: "mcp" }
    case "skills":
      return { panelTab: "extensions", extTab: "skills" }
    default:
      return null
  }
}

function preflightFailureMessage(preflight: PreflightResult | null): string {
  if (preflight?.passed !== false) return ""
  const failedCheck = preflight.checks?.find((item) => item.status !== "pass")
  return failedCheck?.message || ""
}

function hasStructuredRuntime(
  agent: AcpAgentInfo,
  preflight: PreflightResult | null | undefined,
  node?: NodeCliAgent
) {
  if (agent.agent_type === "deepseek" && (node?.nativeWorkbench || node?.installation?.cli_path)) return true
  if (preflight?.adapter) {
    return preflight.adapter.adapter_installed &&
      (!preflight.adapter.native_required || Boolean(preflight.adapter.native_path))
  }
  return Boolean(agent.installed_version || preflight?.checks?.some(
    (check) => check.status === "pass" && check.check_id === "binary_cached"
  ))
}

function agentReadiness(
  agent: AcpAgentInfo,
  preflight: PreflightResult | null | undefined,
  configured: boolean,
  node?: NodeCliAgent
) {
  if (preflight?.passed === false) return "preflightFailed"
  if (preflight?.passed === true && hasStructuredRuntime(agent, preflight, node)) {
    return agent.agent_type === "deepseek" && !configured ? "needsApiKey" : "ready"
  }
  return null
}

const MAX_CONCURRENT_PREFLIGHTS = 3

type PreflightWaiter = (granted: boolean) => void
type PreflightSubscriber = (result: PreflightResult | null) => void

interface PreflightRecord {
  forceRefresh: boolean
  request: Promise<PreflightResult | null | undefined>
  dispatched: boolean
  waiter: PreflightWaiter | null
  // Mounted instances currently interested in this probe. A queued probe is only
  // abandoned once the last subscriber unmounts; a mounted one keeps it alive.
  subscribers: Map<object, PreflightSubscriber>
}

// Shared across every mount of this page. Leaking these into per-mount refs
// meant that leaving and re-entering created a second, unaware queue and
// doubled the effective concurrency; a shared record also lets a re-entry
// reuse a probe that is still in flight for the same agent.
const preflightRequests = new Map<AgentType, PreflightRecord>()
const preflightQueue: { active: number; waiting: PreflightWaiter[] } = {
  active: 0,
  waiting: [],
}

function releasePreflightSlot() {
  const next = preflightQueue.waiting.shift()
  if (next) next(true)
  else preflightQueue.active -= 1
}

// A transport error (null) must not erase a real verdict; only a new explicit
// result overwrites. The first attempt with no answer stays unknown.
function mergePreflightResult(
  prev: Record<string, PreflightResult | null>,
  agentType: string,
  result: PreflightResult | null
): Record<string, PreflightResult | null> {
  if (result !== null) return { ...prev, [agentType]: result }
  return prev[agentType] === undefined ? { ...prev, [agentType]: null } : prev
}

export function __resetPreflightRuntime() {
  preflightRequests.clear()
  preflightQueue.active = 0
  preflightQueue.waiting = []
}

export function TetherAgentHome({
  initialAgentType,
  requestedAgentType,
  requestedConfigTab,
  onConsumeRequestedConfigTab,
  selectedProject,
  onOpenProjectTasks,
  onOpenStructured,
  onOpenTerminalTab,
  onOpenSplitTerminals,
}: {
  initialAgentType?: AgentType
  requestedAgentType?: AgentType
  requestedConfigTab?: AgentsHomeConfigTab | null
  onConsumeRequestedConfigTab?: () => void
  selectedProject: FolderDetail | null
  onOpenProjectTasks?: (folderId: number) => void
  onOpenStructured: (agentType: AgentType, mode: WorkMode) => void
  onOpenTerminalTab: (
    agent: AcpAgentInfo | null,
    options?: { blank?: boolean; herdrMode?: WorkMode }
  ) => void
  onOpenSplitTerminals: (agent: AcpAgentInfo) => void
}) {
  const rawT = useTranslations("TetherAgentHome")
  const t = useMemo(() => rawT as unknown as HomeTranslator, [rawT])
  const tLoadError = useTranslations("SystemSettings")
  const { agents: list, fresh, refresh, refreshRoster } = useAcpAgents()
  const nodeCliCatalog = useNodeCliCatalog()
  const nodeCliAgents = useMemo(() => supplementalNodeCliAgents(list, nodeCliCatalog), [list, nodeCliCatalog])
  const [nodeCliId, setNodeCliId] = useState<string>()
  const selectedNodeCli = nodeCliAgents.find((entry) => entry.id === nodeCliId)
  const [openingNodeCli, setOpeningNodeCli] = useState(false)
  const [refreshingCli, setRefreshingCli] = useState(false)
  const [selectedType, setSelectedType] = useState<AgentType | null>(
    initialAgentType ?? null
  )
  const [requestedType, setRequestedType] = useState<AgentType | null>(null)
  const [providers, setProviders] = useState<ModelProviderInfo[] | null>(null)
  const [panelTab, setPanelTab] = useState<AgentPanelTab>("launch")
  const [extSubTab, setExtSubTab] = useState<ExtensionSubTab>("mcp")
  const [magpieInfo, setMagpieInfo] = useState<MagpieHostInfo | null>(
    readHostMagpieInfo
  )
  const [agentAccountsBridge, setAgentAccountsBridge] = useState<boolean>(
    readHostAgentAccountsBridge
  )
  const [magpieLinking, setMagpieLinking] = useState(false)
  const [magpieBusy, setMagpieBusy] = useState(false)
  const [extensionsOverview, setExtensionsOverview] =
    useState<ExtensionsOverviewInfo | null>(readHostExtensionsOverview)
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    readPersistedSidebarWidth
  )
  const resizeRafRef = useRef<number | null>(null)
  const agentListRef = useRef<HTMLDivElement | null>(null)
  const panelContentRef = useRef<HTMLDivElement>(null)
  const panelTabsRef = useRef<HTMLDivElement>(null)
  const extensionTabsRef = useRef<HTMLDivElement>(null)
  const providersRequest = useRef(0)
  const embeddedHost = tetherPickMode() !== ""
  const { status: herdrCapability, workModeAgents: herdrWorkModeAgents } = useHerdrCapability(embeddedHost)
  const isZh = useLocale().toLowerCase().startsWith("zh")
  const [launchMode, setLaunchMode] = useState<WorkMode>(() => readWorkModes(isZh)[0])
  const herdrStatus = herdrCapabilityMessage(
    herdrCapability === "ready" && !herdrWorkModeAgents ? "upgrade" : herdrCapability, isZh
  )

  const [preflightBusy, setPreflightBusy] = useState(false)
  const [preflightByAgent, setPreflightByAgent] = useState<
    Record<string, PreflightResult | null>
  >({})
  const preflightInstanceRef = useRef<object | null>(null)
  const [refreshingList, setRefreshingList] = useState(false)
  const [addingAgent, setAddingAgent] = useState(false)
  const [installBusy, setInstallBusy] = useState(false)
  const [runtimeStatus, setRuntimeStatus] = useState<{ agent: AgentType; text: string } | null>(null)

  const [codexLoginStatus, setCodexLoginStatus] =
    useState<CodexLoginStatus>("idle")
  const [codexDeviceCode, setCodexDeviceCode] = useState<{
    userCode: string
    verificationUrl: string
    deviceAuthId: string
    interval: number
  } | null>(null)
  const [codexLoginError, setCodexLoginError] = useState<string | null>(null)
  const codexPollCancelledRef = useRef(false)

  useEffect(() => {
    setRequestedType(requestedAgentType ?? null)
    if (requestedAgentType) {
      setSelectedType(requestedAgentType)
      setNodeCliId(undefined)
    }
  }, [requestedAgentType])

  useEffect(() => {
    const mapped = mapRequestedTab(requestedConfigTab)
    if (!mapped) return
    setPanelTab(mapped.panelTab)
    if (mapped.extTab) setExtSubTab(mapped.extTab)
    onConsumeRequestedConfigTab?.()
  }, [requestedConfigTab, onConsumeRequestedConfigTab])

  const loadProviders = useCallback(() => {
    if (typeof listModelProviders !== "function") return
    const request = ++providersRequest.current
    return listModelProviders()
      .then((items) => {
        if (request === providersRequest.current) {
          setProviders(Array.isArray(items) ? items : [])
        }
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    void loadProviders()
    return () => { providersRequest.current += 1 }
  }, [loadProviders])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event?.data
      if (data && data.type === "tether:host-capabilities") {
        if (typeof data.agentAccountsBridge === "boolean") {
          window.__tetherHostCapabilities = {
            ...window.__tetherHostCapabilities,
            agentAccountsBridge: data.agentAccountsBridge,
          }
          setAgentAccountsBridge(data.agentAccountsBridge)
        }
        if (typeof data.agentCliPathPicker === "boolean") {
          window.__tetherHostCapabilities = {
            ...window.__tetherHostCapabilities,
            agentCliPathPicker: data.agentCliPathPicker,
            agentCliPickerNames: data.agentCliPickerNames === true,
          }
        }
        if (data.magpie && typeof data.magpie === "object") {
          window.__tetherHostCapabilities = {
            ...window.__tetherHostCapabilities,
            magpie: data.magpie,
          }
          setMagpieInfo(data.magpie)
        }
        if (
          data.extensionsOverview &&
          typeof data.extensionsOverview === "object"
        ) {
          window.__tetherHostCapabilities = {
            ...window.__tetherHostCapabilities,
            extensionsOverview: data.extensionsOverview,
          }
          setExtensionsOverview(data.extensionsOverview)
        }
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])

  const selected = selectedNodeCli ? null : requestedType
    ? (list.find((agent) => agent.agent_type === requestedType) ?? null)
    : (list.find((agent) => agent.agent_type === selectedType) ??
      list.find((agent) => agent.enabled && agent.available) ??
      list[0] ??
      null)
  const selectedAgentType = selected?.agent_type
  const runtimeMessage = runtimeStatus?.agent === selectedAgentType ? runtimeStatus?.text ?? "" : ""
  const setRuntimeMessage = useCallback((text: string) => {
    setRuntimeStatus(selectedAgentType ? { agent: selectedAgentType, text } : null)
  }, [selectedAgentType])
  const panelKey = selected ? selected.agent_type + ":" + panelTab : selectedNodeCli?.id ?? "empty"
  const rosterLoading = fresh === false && !selected && !selectedNodeCli
  useSlidingHighlight(panelTabsRef, selected ? panelTab : null, '[aria-selected="true"]')
  useSlidingHighlight(extensionTabsRef, selected && panelTab === "extensions" ? extSubTab : null, '[aria-pressed="true"]')
  useLayoutEffect(() => {
    if (panelContentRef.current) panelContentRef.current.scrollTop = 0
  }, [panelKey])
  const panelLoading = (label = t("hints.loadingPanel"), compact = false) => (
    <AgentPanelLoading label={label} compact={compact} />
  )

  const selectedNode = selected ? nodeCliForAgent(selected.agent_type, nodeCliCatalog) : undefined
  const selectedInstallation = selectedNode?.installation
  const targetPath = selectedProject?.path || nodeCliCatalog
    .flatMap((entry) => [entry.installation?.cli_path, entry.installation?.ide_path, entry.antigravity?.cli_path])
    .find(Boolean)
  const targetPlatform = nodeCliCatalog.find((entry) => entry.platform)?.platform
  const antigravityNode = nodeCliCatalog.find((entry) => entry.id === "antigravity")
  const embeddedAntigravity = selected?.agent_type === "antigravity" && embeddedHost
  const antigravityInstall = embeddedAntigravity ? antigravityNode?.antigravity : undefined
  const antigravityCliReady = Boolean(embeddedAntigravity && antigravityNode?.available && antigravityInstall?.cli_path)
  const cliInstalledLabel = isZh ? "CLI 已安装" : "CLI installed"
  const terminalHint = isZh ? "终端可用 · 结构化会话未接通" : "Terminal available · Structured sessions unavailable"
  const herdrSupportsMode = Boolean(selected && herdrWorkModeAgents?.includes(selected.agent_type))
  const superControllerHint = isZh
    ? "分支派工和合并会话需要用结构化 Codex 或 DeepSeek 做主控。"
    : "Use structured Codex or DeepSeek as the controller for worktree tasks and merge sessions."
  const herdrAgentStatus = selected && herdrWorkModeAgents && !herdrSupportsMode
    ? supportsHerdrAgent(selected.agent_type)
      ? (isZh ? "此 Agent 暂不支持 Herdr 工作模式" : "This agent does not support Herdr work modes")
      : (isZh ? "此 Agent 不支持 Herdr 交互终端" : "This agent does not support Herdr terminals")
    : undefined
  useSlidingHighlight(
    agentListRef,
    selectedNodeCli ? "node-cli:" + selectedNodeCli.id : selected?.agent_type ?? null,
    '[data-active="true"]'
  )
  const cli = selected ? AGENT_CLI[selected.agent_type] : undefined
  const unavailablePlatform = isZh ? "目标平台不支持" : "Unsupported on this platform"
  const selectedAgentIssue = selected
    ? (!selected.enabled ? t("status.disabled") : !selected.available ? unavailablePlatform : undefined)
    : undefined
  const ready = Boolean(selected && !selectedAgentIssue)
  const selectedPreflight = selected
    ? (preflightByAgent[selected.agent_type] ?? null)
    : null
  const preflightOk = selectedPreflight?.passed === true
  const structuredReady = ready && preflightOk && Boolean(selected && hasStructuredRuntime(selected, selectedPreflight, selectedNode))
  const version = selected?.installed_version || ""
  const detectedCommand = selectedInstallation?.cli_path.split(/[/\\]/).pop()?.replace(/\.(?:exe|cmd|bat|com)$/i, "")
  const useTargetCli = Boolean(embeddedAntigravity || selectedInstallation?.selected ||
    (detectedCommand && selected?.agent_type !== "deepseek" &&
      (!ready || !selectedInstallation?.on_path || detectedCommand !== cli)))
  const canOpenAgentTerminal = useTargetCli
    ? Boolean(selected?.enabled && selectedNode?.available && !openingNodeCli)
    : ready && (selected?.agent_type === "deepseek" || !selectedInstallation || Boolean(selectedNode?.available))

  const refreshTargetCli = async () => {
    setRefreshingCli(true)
    try {
      await refreshNodeCliCatalog(true)
    } finally {
      setRefreshingCli(false)
    }
  }

  const openTargetTerminal = (agent: NodeCliAgent | undefined) => {
    if (!agent?.available || !selectedProject || openingNodeCli) return
    setOpeningNodeCli(true)
    void openNodeCliTerminal(agent.id, selectedProject.path, selectedProject.id)
      .then(() => useTabStore.getState().syncProjectTerminals())
      .catch((error: Error) => toast.error(error.message))
      .finally(() => setOpeningNodeCli(false))
  }

  const chooseTargetCli = async (agent: NodeCliAgent, legacyAntigravity = false) => {
    const capabilities = window.__tetherHostCapabilities
    const [path] = await requestTetherPick({
      kind: "file",
      purpose: capabilities?.agentCliPathPicker ? "agent-cli" : undefined,
      cliNames: capabilities?.agentCliPickerNames ? agent.installation?.cli_names : undefined,
    }) ?? []
    if (!path) return
    try {
      if (legacyAntigravity) await bindNodeAntigravityCli(path)
      else await bindNodeAgentCli(agent.id, path)
      if (selectedNode?.id === agent.id) await handleDetectRuntime()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const restoreAutoCli = async (agent: NodeCliAgent) => {
    try {
      await resetNodeAgentCli(agent.id)
      if (selectedNode?.id === agent.id) await handleDetectRuntime()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const runPreflight = useCallback(
    (
      instance: object | null,
      agentType: AgentType,
      forceRefresh = false,
      afterInstall = false
    ) => {
      if (!instance || preflightInstanceRef.current !== instance) {
        return Promise.resolve(undefined)
      }

      const pending = preflightRequests.get(agentType)
      const subscribers = pending?.subscribers ?? new Map<object, PreflightSubscriber>()
      subscribers.set(instance, (result) => {
        if (preflightInstanceRef.current === instance) {
          setPreflightByAgent((prev) => mergePreflightResult(prev, agentType, result))
        }
      })
      if (
        pending &&
        (!pending.dispatched || (!afterInstall && (!forceRefresh || pending.forceRefresh)))
      ) {
        // A queued request can use the stronger refresh when its slot opens.
        pending.forceRefresh ||= forceRefresh
        return pending.request
      }

      // An install may have changed the binary while an earlier probe was using it.
      const previousRequest = afterInstall ? pending?.request : undefined
      let record!: PreflightRecord
      const request: Promise<PreflightResult | null | undefined> =
        Promise.resolve(previousRequest).then(async () => {
          if (preflightRequests.get(agentType)?.request !== request) return
          let granted = false
          if (preflightQueue.active >= MAX_CONCURRENT_PREFLIGHTS) {
            granted = await new Promise<boolean>((resolve) => {
              record.waiter = resolve
              preflightQueue.waiting.push(resolve)
            })
            record.waiter = null
          } else {
            preflightQueue.active += 1
            granted = true
          }
          let result: PreflightResult | null = null
          try {
            const current = preflightRequests.get(agentType)
            if (!granted || current?.request !== request) {
              return
            }
            current.dispatched = true
            const response = await acpPreflight(agentType, current.forceRefresh)
            if (typeof response?.passed === "boolean") result = response
          } catch {
            // A missing response leaves runtime readiness unknown.
          } finally {
            if (granted) releasePreflightSlot()
          }
          if (preflightRequests.get(agentType)?.request !== request) return
          preflightRequests.delete(agentType)
          for (const publish of subscribers.values()) publish(result)
          return result
        })
      record = {
        forceRefresh,
        request,
        dispatched: false,
        waiter: null,
        subscribers,
      }
      preflightRequests.set(agentType, record)
      return request
    },
    []
  )

  useLayoutEffect(() => {
    const instance = {}
    preflightInstanceRef.current = instance
    return () => {
      preflightInstanceRef.current = null
      // Only unsubscribe this mount. Other mounted instances keep their probes
      // alive; a queued probe is dropped only when the last subscriber leaves
      // and it never started. Dispatched probes are left to finish for reuse.
      for (const [agentType, record] of preflightRequests) {
        record.subscribers.delete(instance)
        if (record.subscribers.size > 0 || record.dispatched) continue
        const waiter = record.waiter
        if (waiter) {
          const index = preflightQueue.waiting.indexOf(waiter)
          if (index >= 0) preflightQueue.waiting.splice(index, 1)
          waiter(false)
        }
        preflightRequests.delete(agentType)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const syncPreflights = useEffectEvent((list: AcpAgentInfo[]) => {
    for (const agent of list) {
      if (agent.enabled && agent.available && preflightByAgent[agent.agent_type] === undefined) {
        void runPreflight(preflightInstanceRef.current, agent.agent_type)
      }
    }
  })
  useEffect(() => {
    if (!refreshingList) syncPreflights(list)
  }, [list, refreshingList])

  const handleRefreshAgents = async () => {
    requestTetherExtensionsOverviewRefresh()
    const instance = preflightInstanceRef.current
    setRefreshingList(true)
    try {
      const [refreshed] = await Promise.all([refreshRoster(), loadProviders(), refreshNodeCliCatalog(true)])
      // The page may have been left while the roster was in flight; do not
      // enqueue a fresh round of probes from a dead instance.
      if (preflightInstanceRef.current !== instance) return
      await Promise.all(
        refreshed.filter((agent) => agent.enabled && agent.available).map(
          (agent) => runPreflight(instance, agent.agent_type, true)
        )
      )
    } catch (error) {
      if (preflightInstanceRef.current === instance) {
        toast.error(tLoadError("loadFailed", {
          message: error instanceof Error ? error.message : String(error),
        }))
      }
    } finally {
      if (preflightInstanceRef.current === instance) setRefreshingList(false)
    }
  }

  const [envRows, setEnvRows] = useState<EnvRow[]>([])
  const [configText, setConfigText] = useState("")
  const [advanced, setAdvanced] = useState(false)
  const [saving, setSaving] = useState(false)
  const [noteStatus, setNoteStatus] = useState<{ agent: AgentType; text: string } | null>(null)
  const note = noteStatus?.agent === selectedAgentType ? noteStatus?.text ?? "" : ""
  const setNote = useCallback((text: string) => {
    setNoteStatus(selectedAgentType ? { agent: selectedAgentType, text } : null)
  }, [selectedAgentType])
  const savedEnv = JSON.stringify(selected?.env ?? {})
  const savedConfig = selected?.config_json ?? ""

  useLayoutEffect(() => {
    setEnvRows(Object.entries(JSON.parse(savedEnv) as Record<string, string>)
      .map(([key, value]) => ({ key, value })))
    setConfigText(savedConfig)
    setAdvanced(false)
    setNote("")
    setRuntimeMessage("")
  }, [savedEnv, savedConfig, setNote, setRuntimeMessage])

  useEffect(() => {
    if (selected?.agent_type !== "codex" && codexLoginStatus !== "idle") {
      codexPollCancelledRef.current = true
      setCodexLoginStatus("idle")
      setCodexDeviceCode(null)
      setCodexLoginError(null)
    }
  }, [selected?.agent_type, codexLoginStatus])

  const startSidebarResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      const startX = event.clientX
      const startWidth = sidebarWidth
      const onPointerMove = (moveEvent: PointerEvent) => {
        const nextWidth = Math.min(
          SIDEBAR_MAX_WIDTH,
          Math.max(
            SIDEBAR_MIN_WIDTH,
            Math.round(startWidth + moveEvent.clientX - startX)
          )
        )
        if (resizeRafRef.current != null)
          cancelAnimationFrame(resizeRafRef.current)
        resizeRafRef.current = requestAnimationFrame(() => {
          resizeRafRef.current = null
          setSidebarWidth(nextWidth)
        })
      }
      const onPointerUp = (upEvent: PointerEvent) => {
        if (resizeRafRef.current != null) {
          cancelAnimationFrame(resizeRafRef.current)
          resizeRafRef.current = null
        }
        const finalWidth = Math.min(
          SIDEBAR_MAX_WIDTH,
          Math.max(
            SIDEBAR_MIN_WIDTH,
            Math.round(startWidth + upEvent.clientX - startX)
          )
        )
        setSidebarWidth(finalWidth)
        try {
          window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(finalWidth))
        } catch {
          // ignore
        }
        window.removeEventListener("pointermove", onPointerMove)
        window.removeEventListener("pointerup", onPointerUp)
      }
      window.addEventListener("pointermove", onPointerMove)
      window.addEventListener("pointerup", onPointerUp)
    },
    [sidebarWidth]
  )

  const save = async (patch: { enabled?: boolean } = {}) => {
    if (!selected || saving) return
    const env: Record<string, string> = {}
    for (const row of envRows) {
      const key = row.key.trim()
      if (key) env[key] = row.value
    }
    const config: string | null = configText.trim() || null
    if (config) {
      try {
        JSON.parse(config)
      } catch {
        setNote(t("hints.jsonError"))
        return
      }
    }
    setSaving(true)
    setNote("")
    try {
      await acpUpdateAgentPreferences(selected.agent_type, {
        enabled: patch.enabled ?? selected.enabled,
        env,
        config_json: config,
      })
      await refresh()
      loadProviders()
      setNote(t("hints.saved"))
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const handleSaveAgentEnv = useCallback(
    async (env: Record<string, string>, enabled: boolean) => {
      if (!selected) return
      await acpUpdateAgentPreferences(selected.agent_type, {
        enabled,
        env,
        config_json: selected.config_json ?? null,
      })
      await refresh()
      loadProviders()
    },
    [loadProviders, refresh, selected]
  )

  const updateRow = (index: number, patch: Partial<EnvRow>) => {
    setEnvRows((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...patch } : row))
    )
  }

  const handleDetectRuntime = useCallback(async () => {
    if (!selected || preflightBusy) return
    setPreflightBusy(true)
    setRuntimeMessage("")
    try {
      const [verRes, preRes] = await Promise.allSettled([
        typeof acpDetectAgentLocalVersion === "function"
          ? acpDetectAgentLocalVersion(selected.agent_type)
          : Promise.resolve(null),
        runPreflight(preflightInstanceRef.current, selected.agent_type, true),
      ])
      await refresh()
      const detectedVer = verRes.status === "fulfilled" ? verRes.value : null
      const preflight = preRes.status === "fulfilled" ? preRes.value : null
      if (!preflight) return
      if (!preflight.passed) {
        setRuntimeMessage(
          preflightFailureMessage(preflight) || t("hints.preflightFailed")
        )
      } else if (detectedVer) {
        setRuntimeMessage(
          t("hints.preflightReadyVersion", { version: detectedVer })
        )
      } else {
        setRuntimeMessage(t("hints.preflightComplete"))
      }
    } catch (error) {
      setRuntimeMessage(
        error instanceof Error ? error.message : String(error)
      )
    } finally {
      setPreflightBusy(false)
    }
  }, [preflightBusy, refresh, runPreflight, selected, setRuntimeMessage, t])

  const handleInstallOrUpdate = useCallback(async () => {
    if (!selected || installBusy || (embeddedHost && selected.agent_type === "antigravity")) return
    const instance = preflightInstanceRef.current
    setInstallBusy(true)
    setRuntimeMessage("")
    const taskId = `agent-install-${selected.agent_type}-${Date.now()}`
    try {
      if (selected.distribution_type === "system") {
        if (typeof acpUpdateSystemAgent === "function") {
          await acpUpdateSystemAgent(selected.agent_type, taskId)
        }
      } else if (typeof acpDownloadAgentBinary === "function") {
        await acpDownloadAgentBinary(
          selected.agent_type,
          taskId,
          selected.registry_version ?? null
        )
      }
      // The post-install check replaces any verdict from before the update, but
      // only if this mount is still alive; a dead instance must not enqueue it.
      if (preflightInstanceRef.current !== instance) return
      const request = runPreflight(instance, selected.agent_type, true, true)
      await refresh()
      const preflight = await request
      if (preflightInstanceRef.current !== instance) return
      if (preflight?.passed === false) {
        setRuntimeMessage(
          preflightFailureMessage(preflight) || t("hints.preflightFailed")
        )
      }
      toast.success(t("hints.agentUpdated", { name: selected.name }))
    } catch (error) {
      if (preflightInstanceRef.current !== instance) return
      const msg = error instanceof Error ? error.message : String(error)
      setRuntimeMessage(msg)
      toast.error(msg)
    } finally {
      if (preflightInstanceRef.current === instance) setInstallBusy(false)
    }
  }, [embeddedHost, installBusy, refresh, runPreflight, selected, setRuntimeMessage, t])

  const handleCodexDeviceLogin = useCallback(async () => {
    if (typeof codexRequestDeviceCode !== "function") return
    setCodexLoginStatus("requesting")
    setCodexLoginError(null)
    setCodexDeviceCode(null)
    codexPollCancelledRef.current = false
    try {
      const resp = await codexRequestDeviceCode()
      setCodexDeviceCode(resp)
      setCodexLoginStatus("polling")
    } catch (err) {
      if (codexPollCancelledRef.current) return
      setCodexLoginError(err instanceof Error ? err.message : String(err))
      setCodexLoginStatus("error")
    }
  }, [])

  const cancelCodexDeviceLogin = useCallback(() => {
    codexPollCancelledRef.current = true
    setCodexLoginStatus("idle")
    setCodexDeviceCode(null)
    setCodexLoginError(null)
  }, [])

  useEffect(() => {
    if (
      codexLoginStatus !== "polling" ||
      !codexDeviceCode ||
      typeof codexPollDeviceCode !== "function"
    ) {
      return
    }
    codexPollCancelledRef.current = false
    const pollInterval = (codexDeviceCode.interval || 5) * 1000
    const deadline = Date.now() + 15 * 60 * 1000
    let timer: ReturnType<typeof setTimeout> | null = null
    let active = true

    const poll = async () => {
      if (!active || codexPollCancelledRef.current) return
      if (Date.now() > deadline) {
        setCodexLoginError(t("codex.loginTimeout"))
        setCodexLoginStatus("error")
        setCodexDeviceCode(null)
        return
      }
      try {
        const result = await codexPollDeviceCode({
          deviceAuthId: codexDeviceCode.deviceAuthId,
          userCode: codexDeviceCode.userCode,
        })
        if (!active || codexPollCancelledRef.current) return
        if (result.status === "success") {
          setCodexLoginStatus("success")
          setCodexDeviceCode(null)
          const authJson = JSON.stringify(
            {
              auth_mode: "chatgpt",
              OPENAI_API_KEY: null,
              tokens: {
                id_token: result.idToken,
                access_token: result.accessToken,
                refresh_token: result.refreshToken,
                account_id: result.accountId ?? "",
              },
              last_refresh: new Date().toISOString(),
            },
            null,
            2
          )
          if (typeof acpUpdateAgentConfig === "function") {
            await acpUpdateAgentConfig("codex", { codex_auth_json: authJson })
          }
          await refresh()
          toast.success(t("codex.loginSuccess"))
          return
        }
        if (result.status === "error") {
          setCodexLoginError(result.message || t("codex.authFailed"))
          setCodexLoginStatus("error")
          setCodexDeviceCode(null)
          return
        }
        timer = setTimeout(() => {
          void poll()
        }, pollInterval)
      } catch (err) {
        if (!active || codexPollCancelledRef.current) return
        setCodexLoginError(err instanceof Error ? err.message : String(err))
        setCodexLoginStatus("error")
        setCodexDeviceCode(null)
      }
    }

    timer = setTimeout(() => {
      void poll()
    }, pollInterval)

    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
  }, [codexDeviceCode, codexLoginStatus, refresh, t])

  const magpieVerified = Boolean(
    magpieInfo &&
      (typeof magpieInfo.verified === "boolean"
        ? magpieInfo.verified
        : magpieInfo.running)
  )

  const connSource = selected
    ? describeConnectionSource(selected, providers ?? [], magpieVerified, t)
    : null

  const supportsModelProvider = Boolean(
    selected &&
      (MODEL_PROVIDER_AGENT_TYPES as readonly AgentType[]).includes(
        selected.agent_type
      )
  )

  const dshNeedsKey = Boolean(
    selected?.agent_type === "deepseek" && !connSource?.configured
  )
  const headerStatus = !selected
    ? null
    : !selected.enabled
      ? "disabled"
      : !selected.available
        ? "notInstalled"
        : agentReadiness(
            selected,
            selectedPreflight,
            connSource?.configured === true,
            selectedNode
          )
  const hasTargetCli = Boolean(antigravityCliReady || selectedNode?.available && selectedInstallation?.cli_path)
  const showInstalledCli = hasTargetCli && !structuredReady && selected?.enabled
  const headerBadgeTone = showInstalledCli ? "neutral" : headerStatus === "ready"
    ? "ok"
    : headerStatus === "preflightFailed" || headerStatus === "needsApiKey"
      ? "warn"
      : "neutral"

  const passiveFailureHint = preflightFailureMessage(selectedPreflight)

  return (
    <div className="relative flex h-full min-h-0 w-full bg-background text-foreground">
      {addingAgent && (
        <Suspense fallback={null}>
          <AddCustomAgentDialog open onOpenChange={setAddingAgent} onAdded={() => void refresh()} />
        </Suspense>
      )}
      <div className="flex min-w-0 flex-1 overflow-hidden">
        {/* Monotonic mid-tonal agent rail (lighter than outer sidebar, darker than canvas) */}
        <aside
          style={{ width: sidebarWidth }}
          className="flex shrink-0 flex-col rounded-tr-[10px] bg-muted"
        >
          <div className="flex h-11 shrink-0 items-center gap-2 px-3 text-xs font-medium text-muted-foreground">
            <Bot aria-hidden className="size-4" />
            <span>{t("title")}</span>
            <Badge
              variant="secondary"
              className="ml-auto h-5 rounded-[6px] bg-background/85 px-1.5 text-[11px] tabular-nums"
            >
              {list.length}
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={isZh ? "添加自定义 Agent" : "Add custom agent"}
              onClick={() => setAddingAgent(true)}
            >
              <Plus aria-hidden className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={t("refreshAgent")}
              aria-label={t("refreshAgent")}
              aria-busy={refreshingList}
              disabled={refreshingList}
              onClick={() => void handleRefreshAgents()}
              className="text-muted-foreground hover:bg-background/70 hover:text-foreground"
            >
              <RotateCw aria-hidden className={cn("size-3.5", refreshingList && "motion-safe:animate-spin")} />
            </Button>
          </div>

          <div
            ref={agentListRef}
            className="relative min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3"
          >
            {list.map((agent) => {
              const active = selected?.agent_type === agent.agent_type
              const agentPre = preflightByAgent[agent.agent_type]
              const agentNode = nodeCliForAgent(agent.agent_type, nodeCliCatalog)
              const agentConn = describeConnectionSource(
                agent,
                providers ?? [],
                magpieVerified,
                t
              )
              const cliInstalled = agent.agent_type === "antigravity"
                ? Boolean(antigravityNode?.available && antigravityNode.antigravity?.cli_path)
                : Boolean(agentNode?.available && agentNode.installation?.cli_path)
              const agentIssue = !agent.enabled ? t("status.disabled")
                : !agent.available && !cliInstalled ? unavailablePlatform : undefined
              const cliOnly = cliInstalled && (!agent.available || !hasStructuredRuntime(agent, agentPre, agentNode))
              const status = cliOnly ? null : agentReadiness(
                agent,
                agentPre,
                agentConn.configured,
                agentNode
              )
              return (
                <button
                  key={agent.agent_type}
                  type="button"
                  data-active={active ? "true" : undefined}
                  onClick={() => {
                    setRequestedType(null)
                    setNodeCliId(undefined)
                    setSelectedType(agent.agent_type)
                  }}
                  title={agent.name}
                  className={cn(
                    "group relative z-10 flex h-[42px] w-full items-center gap-3 rounded-[10px] px-2.5 text-left text-[13px] outline-none transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    active
                      ? "bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(15,23,42,0.06),0_4px_12px_rgba(15,23,42,0.04)]"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                    agentIssue && "opacity-70"
                  )}
                >
                  <span
                    className={cn(
                      "grid size-[30px] shrink-0 place-items-center rounded-[8px] transition-colors",
                      active
                        ? "bg-primary/[0.08]"
                        : "bg-background/80 group-hover:bg-background"
                    )}
                  >
                    <AgentIcon
                      agentType={agent.agent_type}
                      className="size-5 shrink-0"
                    />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                  {!agentIssue && cliOnly ? (
                    <span title={terminalHint} className="text-muted-foreground">
                      <Terminal aria-hidden className="size-3.5" />
                    </span>
                  ) : !agentIssue ? (
                    <span
                      aria-hidden
                      title={status ? t(`status.${status}`) : isZh ? "尚未确认结构化会话状态" : "Structured session status not checked"}
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        status === "ready"
                          ? "bg-emerald-500"
                          : status ? "bg-amber-500" : "bg-muted-foreground/35"
                      )}
                    />
                  ) : (
                    <span className="shrink-0 rounded-[6px] bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      {agentIssue}
                    </span>
                  )}
                </button>
              )
            })}
            {nodeCliAgents.map((entry) => (
              <button
                key={"node-cli:" + entry.id}
                type="button"
                data-active={selectedNodeCli?.id === entry.id ? "true" : undefined}
                onClick={() => { setRequestedType(null); setNodeCliId(entry.id) }}
                title={entry.name}
                className={cn(
                  "relative z-10 flex h-[42px] w-full items-center gap-3 rounded-[10px] px-2.5 text-left text-[13px]",
                  selectedNodeCli?.id === entry.id ? "bg-background font-medium text-foreground"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                )}
              >
                <span className="grid size-[30px] shrink-0 place-items-center rounded-[8px] bg-background/80">
                  <Terminal aria-hidden className="size-5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.available ? (
                  <span title={terminalHint} className="text-muted-foreground">
                    <Terminal aria-hidden className="size-3.5" />
                  </span>
                ) : (
                  <span aria-hidden title={isZh ? "目标设备未找到启动程序" : "Executable not found on target"}
                    className="size-2 shrink-0 rounded-full bg-muted-foreground/35" />
                )}
              </button>
            ))}
            {!list.length && !nodeCliAgents.length ? (
              <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-xs text-muted-foreground">
                <Bot aria-hidden className="size-6 opacity-50" />
                <span>{t("noEnabledAgents")}</span>
              </div>
            ) : null}
          </div>
        </aside>

        {/* Borderless hover-pill resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("resizeRail")}
          onPointerDown={startSidebarResize}
          className="group relative flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent select-none"
        >
          <span className="h-10 w-0.5 rounded-full bg-primary/35 opacity-0 transition-opacity group-hover:opacity-100" />
        </div>

        <section className="tether-agent-detail flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-tl-[12px] bg-background">
          {selected ? (
            <header className="shrink-0 overflow-hidden [scrollbar-gutter:stable]">
              <div className="mx-auto w-full max-w-6xl space-y-6 px-6 pt-6">
                {/* Two-rail aligned header */}
                <div className="flex items-start gap-4">
                  <span className="grid size-12 shrink-0 place-items-center rounded-[16px] bg-muted">
                    <AgentIcon
                      agentType={selected.agent_type}
                      className="size-7"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold tracking-tight text-foreground">
                        {selected.name}
                      </h2>
                      {headerStatus || showInstalledCli ? (
                        <Badge
                          variant={headerBadgeTone === "ok" ? "secondary" : "outline"}
                          className={cn(
                            "gap-1 rounded-[6px] border-0",
                            headerBadgeTone === "ok"
                              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                              : headerBadgeTone === "warn"
                                ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                                : "bg-muted text-muted-foreground"
                          )}
                        >
                          {headerBadgeTone === "ok" ? (
                            <CheckCircle2 aria-hidden className="size-3" />
                          ) : (
                            <CircleSlash aria-hidden className="size-3" />
                          )}
                          {showInstalledCli ? cliInstalledLabel : selectedAgentIssue ?? t(`status.${headerStatus}`)}
                        </Badge>
                      ) : null}
                      {dshNeedsKey ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => setPanelTab("auth")}
                          title={t("conn.goAuth")}
                          aria-label={t("conn.goAuth")}
                          className="rounded-[6px] bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
                        >
                          <KeyRound aria-hidden className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>

                    {/* Metadata & direct jump pills */}
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1 rounded-[6px] bg-muted px-2 py-0.5 text-[11px]">
                        <Plug aria-hidden className="size-3 opacity-75" />
                        <span>
                          {t("harnessPrefix", {
                            kind: selected.is_acp_adapter
                              ? t("harnessAcp")
                              : t("harnessNative"),
                          })}
                        </span>
                        {version ? (
                          <span className="font-mono tabular-nums opacity-85">
                            {version}
                          </span>
                        ) : null}
                      </span>
                      {connSource && !(selected.agent_type === "deepseek" && !connSource.configured) && (
                        <button
                          type="button"
                          onClick={() => setPanelTab("auth")}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] transition-colors",
                            connSource.configured
                              ? "bg-muted hover:bg-muted/80 hover:text-foreground"
                              : "bg-amber-500/15 font-medium text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
                          )}
                          title={t("conn.goAuth")}
                        >
                          <KeyRound aria-hidden className="size-3 opacity-80" />
                          <span>{connSource.label}</span>
                        </button>
                      )}
                      <span className="inline-flex items-center gap-1 rounded-[6px] bg-muted px-2 py-0.5 text-[11px]">
                        <Package aria-hidden className="size-3 opacity-70" />
                        {distributionLabel(selected.distribution_type, t)}
                      </span>
                      {cli ? (
                        <span className="inline-flex items-center gap-1 rounded-[6px] bg-muted px-2 py-0.5 font-mono text-[11px]">
                          <Terminal aria-hidden className="size-3 opacity-70" />
                          {cli}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 pt-1">
                    <Switch
                      checked={Boolean(selected.enabled)}
                      onCheckedChange={(next) => void save({ enabled: next })}
                    />
                  </div>
                </div>

                {/* Native inline segmented tabs — NO nested drawers */}
                <div
                  ref={panelTabsRef}
                  role="tablist"
                  aria-label={t("tablistAria")}
                  className="tether-agent-detail-tabs relative inline-flex items-center gap-1 rounded-[10px] bg-muted p-1"
                >
                  {PANEL_TABS.map((tabItem) => {
                    const TabIcon = tabItem.icon
                    const active = panelTab === tabItem.id
                    return (
                      <button
                        key={tabItem.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          if (panelTab === "configuration" && tabItem.id !== panelTab) void refresh()
                          setPanelTab(tabItem.id)
                        }}
                        className={cn(
                          "relative z-10 inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-medium outline-none transition-colors duration-150",
                          active
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <TabIcon aria-hidden className="size-3.5" />
                        <span>{tabItem.id === "configuration" ? (isZh ? "配置" : "Configuration") : t(tabItem.labelKey)}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </header>
          ) : rosterLoading ? (
            <div className="mx-auto h-[124px] w-full max-w-6xl shrink-0 space-y-6 px-6 pt-6" aria-hidden>
              <div className="flex h-12 items-center gap-4">
                <span className="size-12 rounded-[16px] bg-muted" />
                <span className="h-4 w-28 rounded bg-muted" />
              </div>
              <div className="h-8 w-56 max-w-full rounded-[10px] bg-muted" />
            </div>
          ) : null}
          <div ref={panelContentRef} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
            <div key={panelKey} role={selected ? "tabpanel" : undefined}
              data-agent-panel={selected ? panelTab : undefined}
              className="tether-agent-detail-enter mx-auto min-h-full w-full max-w-6xl px-6 py-6">
              {selectedNodeCli && (
                <div className="space-y-4 rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                  <h2 className="truncate text-sm font-medium">{selectedNodeCli.name}</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={!selectedProject || !selectedNodeCli.available || openingNodeCli}
                      onClick={() => openTargetTerminal(selectedNodeCli)}
                    >
                      <Terminal aria-hidden className="size-4" />
                      {isZh ? "项目 CLI 终端" : "Project CLI terminal"}
                    </Button>
                    {selectedNodeCli.installation?.configurable && (
                      <Button type="button" variant="outline" size="sm" onClick={() => void chooseTargetCli(selectedNodeCli)}>
                        {isZh ? "选择 CLI 程序" : "Select CLI executable"}
                      </Button>
                    )}
                    {selectedNodeCli.installation?.selected_path && (
                      <Button type="button" variant="ghost" size="sm" onClick={() => void restoreAutoCli(selectedNodeCli)}>
                        {isZh ? "恢复自动识别" : "Use automatic detection"}
                      </Button>
                    )}
                    {!selectedNodeCli.available && selectedNodeCli.id === "copilot" && (
                      <Button asChild variant="ghost" size="sm">
                        <a href="https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli" target="_blank" rel="noreferrer">
                          {isZh ? "安装指南" : "Install guide"}
                        </a>
                      </Button>
                    )}
                    {selectedNodeCli.available && !selectedProject ? (
                      <span className="text-xs text-muted-foreground">{t("hints.selectProject")}</span>
                    ) : null}
                  </div>
                  <TetherTargetAccountPanel targetAgentId={selectedNodeCli.id}
                    hostBridgeReady={agentAccountsBridge}
                    loginHint={selectedNodeCli.available ? selectedNodeCli.login_hint : undefined} />
                  {(selectedNodeCli.installation || !selectedNodeCli.available) && (
                    <AgentCliLocation path={selectedNodeCli.installation?.cli_path} agentId={selectedNodeCli.id}
                      cliNames={selectedNodeCli.installation?.cli_names} selectedPath={selectedNodeCli.installation?.selected_path}
                      targetPath={targetPath} targetPlatform={targetPlatform} isZh={isZh} refreshing={refreshingCli} onRefresh={() => void refreshTargetCli()} />
                  )}
                </div>
              )}
              {rosterLoading && (
                <AgentPanelLoading label={t("hints.loadingPanel")} className="tether-agent-detail-card bg-muted/55" />
              )}
              {!selected && !selectedNodeCli && !rosterLoading && (
                <div className="flex flex-col items-start gap-2 text-xs text-muted-foreground">
                  <Bot aria-hidden className="size-6 opacity-50" />
                  <span>{t("noAvailableAgents")}</span>
                </div>
              )}

              {/* TAB 1: LAUNCH */}
              {selected && panelTab === "launch" && (
                <div className="space-y-4">
                  <div className="space-y-4 rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="rounded-[6px]"
                        disabled={!selectedProject || !structuredReady}
                        title={selectedAgentIssue}
                        onClick={() => onOpenStructured(selected.agent_type, launchMode)}
                      >
                        <MessageSquare aria-hidden className="size-4" />
                        {t("actions.structured")}
                      </Button>

                      {/* Terminal modes share one entry. */}
                      <div className="inline-flex items-center">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={!selectedProject || !canOpenAgentTerminal}
                          onClick={() =>
                            useTargetCli ? openTargetTerminal(selectedNode) : onOpenTerminalTab(selected, { blank: false })
                          }
                          title={selectedInstallation?.cli_path || antigravityInstall?.cli_path || selectedAgentIssue || (
                            cli
                              ? `${cli} (${t("actions.terminalTab")})`
                              : t("actions.terminalTab")
                          )}
                          className="rounded-l-[6px] rounded-r-none bg-background hover:bg-background/85"
                        >
                          <TetherTerminalIcon aria-hidden className="size-4" strokeWidth={1.75} />
                          {t("actions.terminal")}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="secondary"
                              size="icon-sm"
                              disabled={!selectedProject}
                              aria-label={t("actions.moreTerminals")}
                              className="w-7 rounded-l-none rounded-r-[6px] bg-background hover:bg-background/85"
                            >
                              <ChevronDown aria-hidden className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start">
                            <DropdownMenuItem
                              disabled={!canOpenAgentTerminal}
                              onSelect={() =>
                                useTargetCli ? openTargetTerminal(selectedNode) : onOpenTerminalTab(selected, { blank: false })
                              }
                            >
                              <TetherTerminalIcon className="size-4" strokeWidth={1.75} />
                              {t("actions.agentTerminal")}
                              {cli ? ` (${cli})` : ""}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                onOpenTerminalTab(selected, { blank: true })
                              }
                            >
                              <Terminal className="size-4" />
                              {t("actions.blankTerminal")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={!canOpenAgentTerminal || useTargetCli}
                              onSelect={() => onOpenSplitTerminals(selected)}
                            >
                              <Columns2 className="size-4" />
                              {t("actions.splitTerminals")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>

                      {embeddedHost ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={herdrCapability !== "ready" || !selectedProject || !ready || !herdrSupportsMode}
                          title={selectedAgentIssue ?? herdrStatus ?? herdrAgentStatus ?? (launchMode.id === "super" ? superControllerHint : undefined)}
                          onClick={() => onOpenTerminalTab(selected, { herdrMode: launchMode })}
                          className="rounded-[6px] bg-background hover:bg-background/85"
                        >
                          <Activity aria-hidden className="size-4" />
                          {herdrStatus ? `Herdr · ${herdrStatus}` : "Herdr"}
                        </Button>
                      ) : null}

                      {selectedProject ? (
                        <span
                          className="ml-auto inline-flex max-w-[260px] items-center gap-1.5 truncate rounded-[6px] bg-background/90 px-2.5 py-1 text-xs text-muted-foreground"
                          title={selectedProject.path}
                        >
                          <TetherFolderOpenIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
                          <span className="truncate">
                            {selectedProject.name}
                          </span>
                        </span>
                      ) : null}
                    </div>

                    <WorkModePicker value={launchMode} onChange={setLaunchMode} zh={isZh}
                      projectKey={selectedProject?.path ?? ""}
                      agents={list.filter(agent => agent.enabled && agent.available).map(agent => ({id: agent.agent_type, name: agent.name}))} />

                    {launchMode.id === "super" && !["codex", "deepseek"].includes(selected.agent_type) && (
                      <p className="text-xs text-muted-foreground">{superControllerHint}</p>
                    )}
                    {launchMode.id === "super" && selectedProject && onOpenProjectTasks && (
                      <Button size="sm" variant="ghost" className="w-fit"
                        onClick={() => onOpenProjectTasks(selectedProject.id)}>
                        <GitBranch aria-hidden className="size-3.5" />
                        {isZh ? "项目任务看板" : "Project task board"}
                      </Button>
                    )}
                    {!selectedProject ? (
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <TetherFolderOpenIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
                        <span>{t("hints.selectProject")}</span>
                      </div>
                    ) : null}

                  </div>

                  {/* Runtime health & inline install/update */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] tether-agent-detail-card bg-muted/55 px-4 py-3 text-xs">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 font-medium text-foreground">
                        <ShieldCheck aria-hidden className="size-3.5 text-muted-foreground" />
                        <span>{t("hints.runtimeEnv")}</span>
                        {version ? (
                          <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                            {version}
                          </span>
                        ) : null}
                      </div>
                      {antigravityInstall ? (
                        <>
                          <p className="truncate text-[11px] text-muted-foreground"
                            title={antigravityInstall.ide_path || undefined}>
                            {structuredReady
                              ? (isZh ? "结构化可用" : "Structured mode available")
                              : antigravityInstall.cli_path
                                ? (isZh ? "终端可用 · 当前工作台尚未接通结构化对话" : "Terminal available · Structured chat is unavailable in this workspace")
                                : antigravityInstall.ide_path
                                  ? (isZh ? "已检测到 IDE；项目终端需安装 agy" : "IDE detected; project terminal requires agy")
                                  : (isZh ? "目标设备未检测到 agy" : "agy was not found on this target")}
                          </p>

                        </>
                      ) : runtimeMessage || passiveFailureHint ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {runtimeMessage || passiveFailureHint}
                        </p>
                      ) : selectedInstallation && (
                        selectedInstallation.ide_path || selectedInstallation.adapter_path
                      ) ? (
                        <div className="space-y-0.5 text-[11px] text-muted-foreground">
                          {([
                            ["IDE", selectedInstallation.ide_path],
                            ["ACP", selectedInstallation.adapter_path],
                          ] as const).filter(([, path]) => path).map(([kind, path]) => (
                            <p key={kind} className="truncate" title={path}>{kind} · <code>{path}</code></p>
                          ))}
                        </div>
                      ) : selected.description ? (
                        <p className="truncate text-[11px] text-muted-foreground/80">
                          {t("hints.runtimeEnv") === "运行环境"
                            ? (ZH_AGENT_DESCRIPTIONS[selected.agent_type] ??
                              selected.description)
                            : selected.description}
                        </p>
                      ) : null}
                      {selectedNode && (selectedInstallation?.configurable || antigravityInstall) && (
                        <AgentCliLocation path={selectedInstallation?.cli_path || antigravityInstall?.cli_path}
                          agentId={selectedNode.id} targetPath={targetPath} targetPlatform={targetPlatform} installDir={antigravityInstall?.install_dir}
                          cliNames={selectedInstallation?.cli_names} selectedPath={selectedInstallation?.selected_path}
                          isZh={isZh} refreshing={refreshingCli} onRefresh={() => void refreshTargetCli()} />
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={preflightBusy}
                        onClick={() => void handleDetectRuntime()}
                        className="rounded-[6px] bg-background/80 hover:bg-background"
                      >
                        {preflightBusy ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <RotateCw className="size-3" />
                        )}
                        {t("actions.detect")}
                      </Button>
                      {selectedNode && (selectedInstallation?.configurable || (antigravityInstall && !antigravityInstall.read_only)) && (
                        <Button type="button" variant="outline" size="xs"
                          onClick={() => void chooseTargetCli(selectedNode, Boolean(embeddedAntigravity && !selectedInstallation?.configurable))}>
                          {embeddedAntigravity ? (isZh ? "选择 agy 程序" : "Select agy executable")
                            : (isZh ? "选择 CLI 程序" : "Select CLI executable")}
                        </Button>
                      )}
                      {selectedNode && selectedInstallation?.selected_path && (
                        <Button type="button" variant="ghost" size="xs" onClick={() => void restoreAutoCli(selectedNode)}>
                          {isZh ? "恢复自动识别" : "Use automatic detection"}
                        </Button>
                      )}
                      {antigravityInstall && !antigravityInstall.read_only && (
                        <>
                          {!antigravityInstall.cli_path && (
                            <Button asChild variant="ghost" size="xs">
                              <a href="https://antigravity.google/docs/getting-started?tab=cli" target="_blank" rel="noreferrer">
                                {isZh ? "安装指南" : "Install guide"}
                              </a>
                            </Button>
                          )}
                        </>
                      )}
                      {!embeddedAntigravity && (!ready || selectedPreflight?.passed === false) && (
                        <Button
                          type="button"
                          size="xs"
                          disabled={installBusy}
                          onClick={() => void handleInstallOrUpdate()}
                          className="rounded-[6px]"
                        >
                          {installBusy ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Download className="size-3" />
                          )}
                          {ready ? t("actions.update") : t("actions.install")}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: AUTH & MODELS (scoped directly to selected agent) */}
              {selected && panelTab === "auth" && (
                <div className="space-y-4">
                  {selected.agent_type === "deepseek" && (
                    <>
                      {connSource && !connSource.configured && (
                        <div className="rounded-[10px] bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                          {t("hints.deepseekAuthBanner")}
                        </div>
                      )}
                      <DeepSeekConfigPanel
                        agent={selected}
                        saving={saving}
                        onSaveEnv={handleSaveAgentEnv}
                      />
                      <DeepSeekModelListEditor
                        launchModel={selected.env?.DEEPSEEK_ACP_MODEL}
                        endpoint={{
                          baseUrl:
                            selected.env?.DEEPSEEK_BASE_URL?.trim() ||
                            DEEPSEEK_DEFAULT_BASE_URL,
                          apiKey: selected.env?.DEEPSEEK_API_KEY ?? "",
                        }}
                      />
                    </>
                  )}

                  {selected.agent_type === "codex" && !embeddedHost && (
                    <div className="space-y-3 rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                          <KeyRound aria-hidden className="size-3.5 text-muted-foreground" />
                          <span>{t("codex.loginTitle")}</span>
                        </div>
                        {codexLoginStatus === "idle" && (
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            className="rounded-[6px] bg-background hover:bg-background/85"
                            onClick={() => void handleCodexDeviceLogin()}
                          >
                            {t("actions.startLogin")}
                          </Button>
                        )}
                      </div>

                      {codexLoginStatus === "requesting" && (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Loader2 className="size-3.5 animate-spin" />
                          <span>{t("codex.requesting")}</span>
                        </div>
                      )}

                      {codexLoginStatus === "polling" && codexDeviceCode && (
                        <div className="space-y-2 rounded-[8px] tether-agent-detail-inset bg-background p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <a
                              href={codexDeviceCode.verificationUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              <span>{codexDeviceCode.verificationUrl}</span>
                              <ExternalLink className="size-3" />
                            </a>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={cancelCodexDeviceLogin}
                            >
                              {t("actions.cancel")}
                            </Button>
                          </div>
                          <div className="flex items-center gap-2">
                            <code className="rounded-[6px] bg-muted px-2.5 py-1 font-mono text-sm font-semibold tracking-widest tabular-nums">
                              {codexDeviceCode.userCode}
                            </code>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t("actions.copyCode")}
                              onClick={async () => {
                                const ok = await copyTextToClipboard(
                                  codexDeviceCode.userCode
                                )
                                if (ok) toast.success(t("codex.copiedCode"))
                              }}
                            >
                              <Copy className="size-3.5" />
                            </Button>
                            <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
                              <Loader2 className="size-3 animate-spin" />
                              {t("codex.waitingConfirm")}
                            </span>
                          </div>
                        </div>
                      )}

                      {codexLoginStatus === "success" && (
                        <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="size-3.5" />
                          <span>{t("codex.loginSuccess")}</span>
                        </div>
                      )}

                      {codexLoginStatus === "error" && (
                        <div className="flex items-center justify-between gap-2 text-xs text-destructive">
                          <span className="truncate">
                            {codexLoginError || t("codex.loginFailed")}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            onClick={() => void handleCodexDeviceLogin()}
                          >
                            {t("actions.retry")}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  {selected.agent_type === "qoder" && !agentAccountsBridge && (
                    <div className="rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                      <Suspense fallback={panelLoading(t("hints.loadingPanel"))}>
                        <QoderConfigPanel
                          agent={selected}
                          saving={saving}
                          onSaveEnv={handleSaveAgentEnv}
                          onSaved={() => void refresh()}
                          onAffectedSessions={() => {}}
                        />
                      </Suspense>
                    </div>
                  )}

                  {selected.agent_type === "antigravity"
                    && (!embeddedAntigravity || (!antigravityCliReady && Boolean(selected.installed_version || antigravityInstall?.legacy_acp_path))) && (
                    <div className="rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                      <Suspense fallback={panelLoading(t("hints.loadingPanel"))}>
                        <AntigravityConfigPanel
                          agent={selected}
                          runtimeReady={structuredReady || Boolean(selected.installed_version)}
                          saving={saving}
                          onSaveEnv={handleSaveAgentEnv}
                          onSaved={() => void refresh()}
                        />
                      </Suspense>
                    </div>
                  )}

                  {selected.agent_type === "cursor" && (
                    <div className="rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                      <Suspense fallback={panelLoading(t("hints.loadingPanel"))}>
                        <CursorConfigPanel
                          agent={selected}
                          saving={saving}
                          onSaveEnv={handleSaveAgentEnv}
                          onSaved={() => void refresh()}
                          onAffectedSessions={() => {}}
                        />
                      </Suspense>
                    </div>
                  )}

                  <TetherAgentAccountsPanel
                    agentType={selected.agent_type}
                    hostBridgeReady={agentAccountsBridge}
                    loginHint={selectedNode?.login_hint}
                    targetAntigravityCliReady={embeddedAntigravity ? antigravityCliReady : undefined}
                    loadingFallback={panelLoading(undefined, true)}
                  />

                  {(magpieInfo || embeddedHost) && (
                    <div
                      data-testid="magpie-gateway-card"
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] tether-agent-detail-card bg-muted/55 px-4 py-3 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Server
                          aria-hidden
                          className={cn(
                            "size-3.5 shrink-0",
                            magpieVerified
                              ? "text-emerald-600 dark:text-emerald-400"
                              : magpieInfo?.gateway_detected
                                ? "text-amber-500"
                                : "text-muted-foreground"
                          )}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">
                              {magpieVerified
                                ? t("magpie.verified")
                                : t("hints.runtimeEnv") === "运行环境"
                                  ? "Magpie 本地网关"
                                  : "Magpie Local Gateway"}
                            </span>
                            <span
                              className={cn(
                                "rounded-[6px] px-1.5 py-0.5 text-[10px] font-medium",
                                magpieVerified
                                  ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                                  : magpieInfo?.gateway_detected
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                    : "bg-background/80 text-muted-foreground"
                              )}
                            >
                              {magpieVerified
                                ? t("hints.runtimeEnv") === "运行环境"
                                  ? "已就绪"
                                  : "Verified"
                                : magpieInfo?.gateway_detected
                                  ? t("hints.runtimeEnv") === "运行环境"
                                    ? "已运行 · 待配账号"
                                    : "Running · No models"
                                  : magpieInfo?.installed
                                    ? t("hints.runtimeEnv") === "运行环境"
                                      ? "未启动"
                                      : "Stopped"
                                    : t("hints.runtimeEnv") === "运行环境"
                                      ? "未安装"
                                      : "Not installed"}
                            </span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {magpieInfo?.openai_base_url ||
                                "http://127.0.0.1:3425/v1"}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {magpieVerified && magpieInfo?.models?.length ? (
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {t("magpie.modelsReachable", {
                              count: magpieInfo.models.length,
                            })}
                          </span>
                        ) : null}
                        {magpieVerified &&
                          supportsModelProvider &&
                          typeof createModelProvider === "function" &&
                          !providers?.some(
                            (p) =>
                              p.agent_type === selected.agent_type &&
                              p.api_url.replace(/\/+$/, "") ===
                                (
                                  magpieInfo?.openai_base_url ||
                                  "http://127.0.0.1:3425/v1"
                                ).replace(/\/+$/, "")
                          ) && (
                            <Button
                              type="button"
                              size="xs"
                              variant="secondary"
                              disabled={magpieLinking}
                              className="rounded-[6px] bg-background hover:bg-background/85"
                              onClick={async () => {
                                if (magpieLinking) return
                                setMagpieLinking(true)
                                try {
                                  await createModelProvider({
                                    name: "Magpie Local",
                                    apiUrl:
                                      magpieInfo?.openai_base_url ||
                                      "http://127.0.0.1:3425/v1",
                                    apiKey: "magpie",
                                    agentType: selected.agent_type,
                                    model: magpieInfo?.models?.[0] ?? null,
                                  })
                                  loadProviders()
                                  toast.success(
                                    t("hints.runtimeEnv") === "运行环境"
                                      ? "已接入 Magpie 本地网关"
                                      : "Connected Magpie gateway"
                                  )
                                } catch (err) {
                                  toast.error(
                                    err instanceof Error
                                      ? err.message
                                      : String(err)
                                  )
                                } finally {
                                  setMagpieLinking(false)
                                }
                              }}
                            >
                              {magpieLinking ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Plug className="size-3" />
                              )}
                              {t("hints.runtimeEnv") === "运行环境"
                                ? "接入 ModelProvider"
                                : "Connect Provider"}
                            </Button>
                          )}
                        {embeddedHost &&
                        (magpieInfo?.installed || magpieInfo?.gateway_detected || magpieVerified) ? (
                          <div className="flex items-center gap-1.5">
                            {magpieBusy ? (
                              <Loader2 className="size-3 animate-spin text-muted-foreground" />
                            ) : null}
                            <Switch
                              aria-label="Magpie"
                              checked={Boolean(
                                magpieVerified || magpieInfo?.gateway_detected
                              )}
                              disabled={magpieBusy}
                              onCheckedChange={async (next) => {
                                if (magpieBusy) return
                                setMagpieBusy(true)
                                try {
                                  const nextStatus =
                                    await requestTetherMagpieControl(
                                      next ? "start" : "stop"
                                    )
                                  if (nextStatus) {
                                    window.__tetherHostCapabilities = {
                                      ...window.__tetherHostCapabilities,
                                      magpie: nextStatus,
                                    }
                                    setMagpieInfo(nextStatus)
                                  }
                                } catch (err) {
                                  toast.error(
                                    err instanceof Error
                                      ? err.message
                                      : String(err)
                                  )
                                } finally {
                                  setMagpieBusy(false)
                                }
                              }}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {supportsModelProvider && (
                    <div className="rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                      <Suspense fallback={panelLoading(t("hints.loadingProviders"))}>
                        <ModelProviderSettings
                          lockedAgentType={selected.agent_type}
                          loadingFallback={panelLoading(t("hints.loadingProviders"))}
                          onProvidersChanged={loadProviders}
                        />
                      </Suspense>
                    </div>
                  )}

                  {/* Custom Env Vars + JSON Override */}
                  <div className="space-y-3 rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound aria-hidden className="size-3.5" />
                        {t("hints.envAndPrefs")}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          setEnvRows((rows) => [
                            ...rows,
                            { key: "", value: "" },
                          ])
                        }
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <Plus aria-hidden className="size-3.5" />
                        {t("actions.add")}
                      </Button>
                    </div>

                    <div className="space-y-3">
                      {envRows.length ? (
                        <div className="grid gap-1.5">
                          {envRows.map((row, index) => (
                            <div key={index} className="flex items-center gap-2">
                              <input
                                value={row.key}
                                placeholder="KEY"
                                onChange={(event) =>
                                  updateRow(index, { key: event.target.value })
                                }
                                className="h-8 w-[36%] min-w-0 rounded-[6px] bg-background px-2.5 font-mono text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-ring/40"
                              />
                              <input
                                value={row.value}
                                placeholder="value"
                                onChange={(event) =>
                                  updateRow(index, {
                                    value: event.target.value,
                                  })
                                }
                                className="h-8 min-w-0 flex-1 rounded-[6px] bg-background px-2.5 font-mono text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-ring/40"
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                title={t("actions.delete")}
                                aria-label={t("actions.delete")}
                                onClick={() =>
                                  setEnvRows((rows) =>
                                    rows.filter((_, i) => i !== index)
                                  )
                                }
                                className="text-muted-foreground hover:text-destructive"
                              >
                                <Trash2 aria-hidden className="size-3.5" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="block text-xs text-muted-foreground/75">
                          {t("hints.defaultEnv")}
                        </span>
                      )}

                      <div className="flex items-center gap-3 pt-1">
                        <Button
                          type="button"
                          size="sm"
                          className="rounded-[6px]"
                          disabled={saving}
                          onClick={() => void save()}
                        >
                          <Save aria-hidden className="size-3.5" />
                          {saving ? t("actions.saving") : t("actions.save")}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setAdvanced((value) => !value)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <Code2 aria-hidden className="size-3.5" />
                          {selected.config_json
                            ? t("actions.jsonConfig")
                            : t("actions.advancedJson")}
                          <ChevronDown
                            aria-hidden
                            className={cn(
                              "size-3.5 transition-transform",
                              advanced && "rotate-180"
                            )}
                          />
                        </Button>
                        {note ? (
                          <span
                            className={cn(
                              "text-xs",
                              note === t("hints.saved")
                                ? "text-emerald-700 dark:text-emerald-400"
                                : "text-destructive"
                            )}
                          >
                            {note}
                          </span>
                        ) : null}
                      </div>

                      {advanced ? (
                        <textarea
                          value={configText}
                          spellCheck={false}
                          onChange={(event) =>
                            setConfigText(event.target.value)
                          }
                          placeholder={'{\n  "key": "value"\n}'}
                          className="h-32 w-full resize-y rounded-[10px] bg-background p-3 font-mono text-xs leading-5 text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-ring/40"
                        />
                      ) : null}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: MCP & SKILLS */}
              {selected && panelTab === "configuration" && (
                <Suspense fallback={panelLoading()}>
                  <AgentConfiguration initialAgentType={selected.agent_type} embedded loadingFallback={panelLoading()} />
                </Suspense>
              )}

              {selected && panelTab === "extensions" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] tether-agent-detail-card bg-muted/55 px-3 py-2 text-xs text-muted-foreground">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded-[6px] bg-background/85 px-2 py-0.5 text-[11px] font-medium text-foreground">
                        {extSubTab === "mcp"
                          ? t("hints.runtimeEnv") === "运行环境"
                            ? "本机全局 MCP"
                            : "Local Global MCP"
                          : t("hints.runtimeEnv") === "运行环境"
                            ? "按智能体筛选"
                            : "Per-Agent Skills"}
                      </span>
                      <span
                        title={t("hints.extensionsBanner")}
                        aria-label={t("hints.extensionsBanner")}
                        className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground/80 hover:text-foreground"
                      >
                        <Info aria-hidden className="size-3.5" />
                      </span>
                    </div>
                    <div ref={extensionTabsRef}
                      className="tether-agent-detail-tabs relative inline-flex shrink-0 items-center gap-1 rounded-[8px] bg-background/70 p-0.5">
                      <button
                        type="button"
                        aria-pressed={extSubTab === "mcp"}
                        onClick={() => setExtSubTab("mcp")}
                        className={cn(
                          "relative z-10 inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition-colors",
                          extSubTab === "mcp"
                            ? "font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <Blocks aria-hidden className="size-3.5" />
                        {t("extensions.mcp")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={extSubTab === "skills"}
                        onClick={() => setExtSubTab("skills")}
                        className={cn(
                          "relative z-10 inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition-colors",
                          extSubTab === "skills"
                            ? "font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <BookOpenText aria-hidden className="size-3.5" />
                        {t("extensions.skills")}
                      </button>
                    </div>
                  </div>

                  {extensionsOverview?.sources?.length ? (
                    <Collapsible
                      data-testid="extensions-readonly-overview"
                      className="rounded-[10px] tether-agent-detail-card bg-muted/55 p-3"
                    >
                      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                        <CollapsibleTrigger className="group flex flex-1 items-center gap-1.5 rounded-[6px] text-left hover:text-foreground focus-visible:outline-ring">
                          <ShieldCheck aria-hidden className="size-3.5" />
                          {t("extensions.overviewTitle")}
                          <ChevronDown aria-hidden className="ml-auto size-3.5 -rotate-90 group-data-[state=open]:rotate-0 motion-safe:transition-transform" />
                        </CollapsibleTrigger>
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button type="button" variant="ghost" size="icon-xs" aria-label={t("extensions.overviewScope")}>
                                <Info aria-hidden className="size-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>{t("extensions.overviewScope")}</TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </div>
                      <CollapsibleContent className="reply-fold-body reply-fold-enter">
                        <div>
                          <div
                            role="region"
                            aria-label={t("extensions.overviewTitle")}
                            tabIndex={0}
                            className="mt-2 max-h-64 overflow-y-auto overscroll-contain"
                          >
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                              {extensionsOverview.sources.map((src) => {
                                const detected = src.config_present !== false
                                const mcpCount = src.mcp_count ?? src.mcp_servers?.length
                                const skillsCount = src.skills_count ?? src.skills?.length
                                const mcpNames = detected ? (src.mcp_servers ?? []) : []
                                return (
                                  <div
                                    key={src.id}
                                    className="flex min-w-0 flex-col gap-1.5 rounded-[10px] tether-agent-detail-inset bg-background/85 p-3"
                                  >
                                    <div className="truncate text-xs font-medium text-foreground">
                                      {src.label}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                                      {!detected && !src.mcp_scan_error && !src.skills_scan_error && (
                                        <span>{t("extensions.overviewNotDetected")}</span>
                                      )}
                                      {src.mcp_scan_error ? (
                                        <span>{t("extensions.overviewMcpIncomplete")}</span>
                                      ) : detected && mcpCount !== undefined && (
                                        <span className="rounded-[6px] bg-muted px-1.5 py-0.5">
                                          {t("extensions.mcpCount", { count: mcpCount })}
                                        </span>
                                      )}
                                      {src.skills_scan_error ? (
                                        <span>{t("extensions.overviewSkillsIncomplete")}</span>
                                      ) : detected && skillsCount !== undefined && (
                                        <span className="rounded-[6px] bg-muted px-1.5 py-0.5">
                                          {t("extensions.skillsCount", { count: skillsCount })}
                                        </span>
                                      )}
                                    </div>
                                    {mcpNames.length > 0 && (
                                      <div className="flex flex-wrap items-center gap-1">
                                        {mcpNames.slice(0, 6).map((srv) => (
                                          <span
                                            key={srv.name}
                                            className="max-w-full truncate rounded-[6px] bg-muted/75 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                                          >
                                            {srv.name}
                                          </span>
                                        ))}
                                        {mcpNames.length > 6 && (
                                          <span className="px-1.5 text-[10px] text-muted-foreground tabular-nums">
                                            +{mcpNames.length - 6}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  ) : null}

                  <div className="h-[640px] min-h-[460px] overflow-hidden rounded-[10px] tether-agent-detail-card bg-muted/55 p-2">
                    <div key={extSubTab} data-agent-extension={extSubTab}
                      className="tether-agent-detail-enter h-full min-h-0">
                      <Suspense fallback={panelLoading(t("hints.loadingExtensions"))}>
                        {extSubTab === "mcp" ? (
                          <McpSettings loadingFallback={panelLoading(t("hints.loadingExtensions"))} />
                        ) : (
                          <SkillsSettings preferredAgentType={selected.agent_type} workspaceAgents={list}
                            loadingFallback={panelLoading(t("hints.loadingExtensions"))} />
                        )}
                      </Suspense>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
