"use client"

import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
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
  Bug,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Code2,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  GitFork,
  Info,
  KeyRound,
  ListChecks,
  Loader2,
  Lock,
  MessageSquare,
  Package,
  Plug,
  Plus,
  Rocket,
  RotateCw,
  Save,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import { WorkbenchPageTitle } from "@/components/workbench/workbench-page-title"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import {
  useWorkbenchRoute,
  type AgentsHomeConfigTab,
} from "@/contexts/workbench-route-context"
import { useAcpAgents } from "@/hooks/use-acp-agents"
import { useSlidingHighlight } from "@/hooks/use-sliding-highlight"
import { isOpenCodeV1Release } from "@/lib/agent-version"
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
import { TetherAgentAccountsPanel } from "@/components/workspace/tether-agent-accounts-panel"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import {
  isHerdrSupportedAgent,
  launchHerdrViaHost,
  readHostHerdrAvailable,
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
import { useTranslations } from "next-intl"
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
  deepseek: "DeepSeek Harness 原生智能体（基于 deepseek-acp）",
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

type AgentPanelTab = "launch" | "auth" | "extensions"
type ExtensionSubTab = "mcp" | "skills"
type CodexLoginStatus = "idle" | "requesting" | "polling" | "success" | "error"

export type ExtensionsOverviewSource = {
  id: string
  label: string
  readonly?: boolean
  config_present?: boolean
  mcp_count?: number
  mcp_servers?: Array<{ name: string; transport?: string }>
  skills_count?: number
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
      magpie?: MagpieHostInfo
      extensionsOverview?: ExtensionsOverviewInfo
    }
  }
}

export function agentCliCommand(agentType: AgentType): string | undefined {
  return AGENT_CLI[agentType]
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
  const t = useTranslations("TetherAgentHome")
  const { activeFolder } = useActiveFolder()
  const allFolders = useAppWorkspaceStore(
    useShallow((state) => state.allFolders)
  )
  const { openNewConversationTab, openTerminalTab, openSplitTerminals } =
    useTabActions()
  const {
    openConversations,
    requestedAgentType,
    requestedProjectId,
    requestedTargetGroup,
    requestedConfigTab,
    clearRequestedConfigTab,
  } = useWorkbenchRoute()
  const initialAgentType = useTabStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.agentType ??
      undefined
  )
  const selectedProject = useMemo(() => {
    if (requestedProjectId != null) {
      return (
        allFolders.find(
          (folder) =>
            folder.id === requestedProjectId && folder.kind !== "chat"
        ) ?? null
      )
    }
    if (!activeFolder || activeFolder.kind === "chat") return null
    return allFolders.find((folder) => folder.id === activeFolder.id) ?? null
  }, [activeFolder, allFolders, requestedProjectId])

  const handleOpenStructured = useCallback(
    (agentType: AgentType, launchPreset = "") => {
      if (!selectedProject) return
      try {
        if (launchPreset) {
          window.sessionStorage.setItem("tether:launch_preset", launchPreset)
        } else {
          window.sessionStorage.removeItem("tether:launch_preset")
        }
      } catch {
        // sessionStorage unavailable
      }
      openNewConversationTab(selectedProject.id, selectedProject.path, {
        forceAgent: agentType,
        ...(requestedTargetGroup ? { targetGroup: requestedTargetGroup } : {}),
      })
      openConversations()
    },
    [
      selectedProject,
      requestedTargetGroup,
      openConversations,
      openNewConversationTab,
    ]
  )

  const handleOpenTerminalTab = useCallback(
    (agent: AcpAgentInfo | null, options?: { blank?: boolean }) => {
      if (!selectedProject) return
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
    [openConversations, openTerminalTab, requestedTargetGroup, selectedProject, t]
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
      onOpenStructured={handleOpenStructured}
      onOpenTerminalTab={handleOpenTerminalTab}
      onOpenSplitTerminals={handleOpenSplitTerminals}
    />
  )
}

export function TetherAgentPageTitle() {
  const t = useTranslations("TetherAgentHome")
  const hasTabs = useTabStore((state) => state.tabs.length > 0)
  if (!hasTabs) {
    return (
      <div className="flex h-10 min-w-0 shrink-0 items-center pl-4">
        <h1 className="truncate text-[0.8125rem] font-semibold leading-none text-foreground">
          {t("title")}
        </h1>
      </div>
    )
  }
  return <WorkbenchPageTitle title={t("title")} backLabel={t("backToSession")} />
}

const LAUNCH_MODES = [
  { id: "default", labelKey: "modes.default", icon: MessageSquare, preset: "" },
  {
    id: "plan",
    labelKey: "modes.plan",
    icon: ListChecks,
    preset: "先梳理现状、权衡方案与变更清单，确认计划后再修改代码：\n\n",
  },
  {
    id: "debug",
    labelKey: "modes.debug",
    icon: Bug,
    preset: "先通过日志、复现路径与证据定位真实根因，再提出最小化修复：\n\n",
  },
  {
    id: "subagent",
    labelKey: "modes.subagent",
    icon: GitFork,
    preset: "梳理独立子任务并合理拆分并行验证后再汇总结果：\n\n",
  },
] as const

type LaunchModeId = (typeof LAUNCH_MODES)[number]["id"]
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
  { id: "extensions", labelKey: "tabs.extensions", icon: Blocks },
]

function needsOpenCodeUpgrade(agent: AcpAgentInfo | null) {
  return Boolean(
    agent?.enabled &&
      agent.available &&
      agent.agent_type === "open_code" &&
      isOpenCodeV1Release(agent.installed_version ?? "")
  )
}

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
    case "mcp":
      return { panelTab: "extensions", extTab: "mcp" }
    case "skills":
      return { panelTab: "extensions", extTab: "skills" }
    default:
      return null
  }
}

function preflightFailureMessage(preflight: PreflightResult | null): string {
  if (!preflight || preflight.passed) return ""
  const failedCheck = preflight.checks?.find((item) => item.status !== "pass")
  return failedCheck?.message || ""
}

export function TetherAgentHome({
  initialAgentType,
  requestedAgentType,
  requestedConfigTab,
  onConsumeRequestedConfigTab,
  selectedProject,
  onOpenStructured,
  onOpenTerminalTab,
  onOpenSplitTerminals,
}: {
  initialAgentType?: AgentType
  requestedAgentType?: AgentType
  requestedConfigTab?: AgentsHomeConfigTab | null
  onConsumeRequestedConfigTab?: () => void
  selectedProject: FolderDetail | null
  onOpenStructured: (agentType: AgentType, launchPreset?: string) => void
  onOpenTerminalTab: (
    agent: AcpAgentInfo | null,
    options?: { blank?: boolean }
  ) => void
  onOpenSplitTerminals: (agent: AcpAgentInfo) => void
}) {
  const rawT = useTranslations("TetherAgentHome")
  const t = useMemo(() => rawT as unknown as HomeTranslator, [rawT])
  const { agents, refresh } = useAcpAgents()
  const list = useMemo(() => agents.filter((agent) => agent.enabled), [agents])
  const [launchMode, setLaunchMode] = useState<LaunchModeId>("default")
  const [selectedType, setSelectedType] = useState<AgentType | null>(
    initialAgentType ?? null
  )
  const [requestedType, setRequestedType] = useState<AgentType | null>(null)
  const [providers, setProviders] = useState<ModelProviderInfo[]>([])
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
  const embeddedHost = tetherPickMode() !== ""
  const herdrAvailable = readHostHerdrAvailable()

  const [preflightBusy, setPreflightBusy] = useState(false)
  const [preflightByAgent, setPreflightByAgent] = useState<
    Record<string, PreflightResult | null>
  >({})
  const preflightCheckedRef = useRef<Set<string>>(new Set())
  const [installBusy, setInstallBusy] = useState(false)
  const [runtimeMessage, setRuntimeMessage] = useState<string>("")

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
    if (requestedAgentType) setSelectedType(requestedAgentType)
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
    void listModelProviders()
      .then((items) => setProviders(Array.isArray(items) ? items : []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    loadProviders()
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

  const selected = requestedType
    ? (list.find((agent) => agent.agent_type === requestedType) ?? null)
    : (list.find((agent) => agent.agent_type === selectedType) ??
      list[0] ??
      null)
  useSlidingHighlight(
    agentListRef,
    selected?.agent_type ?? null,
    '[data-active="true"]'
  )
  const cli = selected ? AGENT_CLI[selected.agent_type] : undefined
  const ready = Boolean(selected?.enabled && selected?.available)
  const upgradeOpenCode = needsOpenCodeUpgrade(selected)
  const selectedPreflight = selected
    ? (preflightByAgent[selected.agent_type] ?? null)
    : null
  const preflightOk = selectedPreflight ? selectedPreflight.passed : true
  const structuredReady = ready && !upgradeOpenCode && preflightOk
  const version = selected?.installed_version || selected?.registry_version || ""

  // Probe real runtime readiness automatically on agent selection (cached per agent).
  useEffect(() => {
    const agentType = selected?.agent_type
    if (!agentType || !selected?.enabled) return
    if (typeof acpPreflight !== "function") return
    if (preflightCheckedRef.current.has(agentType)) return
    preflightCheckedRef.current.add(agentType)
    let alive = true
    void Promise.resolve(acpPreflight(agentType, false))
      .then((res) => {
        if (!alive || !res || typeof res !== "object") return
        setPreflightByAgent((prev) => ({ ...prev, [agentType]: res }))
      })
      .catch(() => {
        // Ignore transient probe errors during initial passive check.
      })
    return () => {
      alive = false
    }
  }, [selected?.agent_type, selected?.enabled])

  const [envRows, setEnvRows] = useState<EnvRow[]>([])
  const [configText, setConfigText] = useState("")
  const [advanced, setAdvanced] = useState(false)
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState("")

  useEffect(() => {
    setEnvRows(
      Object.entries(selected?.env || {}).map(([key, value]) => ({ key, value }))
    )
    setConfigText(selected?.config_json || "")
    setAdvanced(false)
    setNote("")
    setRuntimeMessage("")
    if (selected?.agent_type !== "codex" && codexLoginStatus !== "idle") {
      codexPollCancelledRef.current = true
      setCodexLoginStatus("idle")
      setCodexDeviceCode(null)
      setCodexLoginError(null)
    }
  }, [
    selected?.agent_type,
    selected?.env,
    selected?.config_json,
    codexLoginStatus,
  ])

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
        typeof acpPreflight === "function"
          ? acpPreflight(selected.agent_type, true)
          : Promise.resolve(null),
      ])
      await refresh()
      const detectedVer = verRes.status === "fulfilled" ? verRes.value : null
      const preflight = preRes.status === "fulfilled" ? preRes.value : null
      if (preflight && typeof preflight === "object") {
        preflightCheckedRef.current.add(selected.agent_type)
        setPreflightByAgent((prev) => ({
          ...prev,
          [selected.agent_type]: preflight,
        }))
      }
      if (preflight && !preflight.passed) {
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
  }, [preflightBusy, refresh, selected, t])

  const handleInstallOrUpdate = useCallback(async () => {
    if (!selected || installBusy) return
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
      preflightCheckedRef.current.delete(selected.agent_type)
      await refresh()
      setRuntimeMessage(t("hints.installDone"))
      toast.success(t("hints.agentUpdated", { name: selected.name }))
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setRuntimeMessage(msg)
      toast.error(msg)
    } finally {
      setInstallBusy(false)
    }
  }, [installBusy, refresh, selected, t])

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
    ? describeConnectionSource(selected, providers, magpieVerified, t)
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
  const headerBadgeTone = !selected?.enabled || !selected?.available
    ? "neutral"
    : !preflightOk || upgradeOpenCode || dshNeedsKey
      ? "warn"
      : "ok"
  const headerBadgeLabel = !selected
    ? ""
    : !selected.enabled
      ? t("status.disabled")
      : !selected.available
        ? t("status.notInstalled")
        : upgradeOpenCode
          ? t("status.terminalOnly")
          : !preflightOk
            ? t("status.preflightFailed")
            : dshNeedsKey
              ? t("status.needsApiKey")
              : t("status.ready")

  const passiveFailureHint = preflightFailureMessage(selectedPreflight)

  return (
    <div className="relative flex h-full min-h-0 w-full bg-background text-foreground">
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
              title={t("refreshAgent")}
              aria-label={t("refreshAgent")}
              onClick={() => void refresh()}
              className="text-muted-foreground hover:bg-background/70 hover:text-foreground"
            >
              <RotateCw aria-hidden className="size-3.5" />
            </Button>
          </div>

          <div
            ref={agentListRef}
            className="relative min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3"
          >
            {list.map((agent) => {
              const active = selected?.agent_type === agent.agent_type
              const agentPre = preflightByAgent[agent.agent_type]
              const agentConn = describeConnectionSource(
                agent,
                providers,
                magpieVerified,
                t
              )
              const installed = agent.enabled && agent.available
              const needsAuth =
                (agent.agent_type === "deepseek" && !agentConn.configured) ||
                agentPre?.passed === false
              const readyNow = installed && !needsAuth
              return (
                <button
                  key={agent.agent_type}
                  type="button"
                  data-active={active ? "true" : undefined}
                  onClick={() => {
                    setRequestedType(null)
                    setSelectedType(agent.agent_type)
                  }}
                  title={agent.name}
                  className={cn(
                    "group relative z-10 flex h-[42px] w-full items-center gap-3 rounded-[10px] px-2.5 text-left text-[13px] outline-none transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    active
                      ? "bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(15,23,42,0.06),0_4px_12px_rgba(15,23,42,0.04)]"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                    !installed && "opacity-70"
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
                  {needsOpenCodeUpgrade(agent) ? (
                    <span className="shrink-0 rounded-[6px] bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      {t("actions.terminal")}
                    </span>
                  ) : readyNow ? (
                    <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                  ) : installed && needsAuth ? (
                    <span
                      title={
                        agent.agent_type === "deepseek"
                          ? t("status.needsApiKey")
                          : t("status.preflightFailed")
                      }
                      className="size-2 shrink-0 rounded-full bg-amber-500"
                    />
                  ) : (
                    <span className="shrink-0 rounded-[6px] bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      {t("status.notInstalledShort")}
                    </span>
                  )}
                </button>
              )
            })}
            {!list.length ? (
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

        <section className="min-w-0 flex-1 overflow-y-auto rounded-tl-[12px] bg-background [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {selected ? (
            <div
              className={
                panelTab === "extensions"
                  ? "mx-auto w-full max-w-6xl space-y-4 px-6 py-5"
                  : "mx-auto w-full max-w-3xl space-y-6 px-8 py-6"
              }
            >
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
                      {headerBadgeLabel}
                    </Badge>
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
                role="tablist"
                aria-label={t("tablistAria")}
                className="inline-flex items-center gap-1 rounded-[10px] bg-muted p-1"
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
                      onClick={() => setPanelTab(tabItem.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs outline-none transition-all duration-150",
                        active
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <TabIcon aria-hidden className="size-3.5" />
                      <span>{t(tabItem.labelKey)}</span>
                    </button>
                  )
                })}
              </div>

              {/* TAB 1: LAUNCH */}
              {panelTab === "launch" && (
                <div className="space-y-4">
                  <div className="space-y-4 rounded-[10px] bg-muted/65 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="rounded-[6px]"
                        disabled={!selectedProject || !structuredReady}
                        onClick={() => {
                          const activeMode = LAUNCH_MODES.find(
                            (m) => m.id === launchMode
                          )
                          onOpenStructured(
                            selected.agent_type,
                            activeMode?.preset ?? ""
                          )
                        }}
                      >
                        <MessageSquare aria-hidden className="size-4" />
                        {t("actions.structured")}
                      </Button>

                      {/* Agent Terminal Tab + Blank Terminal dropdown */}
                      <div className="inline-flex items-center">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={!selectedProject}
                          onClick={() =>
                            onOpenTerminalTab(selected, { blank: false })
                          }
                          title={
                            cli
                              ? `${cli} (${t("actions.terminalTab")})`
                              : t("actions.terminalTab")
                          }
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
                              onSelect={() =>
                                onOpenTerminalTab(selected, { blank: false })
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
                            {herdrAvailable === true &&
                            isHerdrSupportedAgent(selected.agent_type) &&
                            selectedProject ? (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() =>
                                    launchHerdrViaHost(
                                      selectedProject.path,
                                      selected.agent_type
                                    )
                                  }
                                >
                                  <Activity className="size-4" />
                                  <span>
                                    {t("hints.runtimeEnv") === "运行环境"
                                      ? "Herdr 多窗格终端"
                                      : "Herdr Multi-Pane"}
                                  </span>
                                </DropdownMenuItem>
                              </>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>

                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!selectedProject}
                        onClick={() => onOpenSplitTerminals(selected)}
                        className="rounded-[6px] bg-background hover:bg-background/85"
                      >
                        <Columns2 aria-hidden className="size-4" />
                        {t("actions.splitTerminals")}
                      </Button>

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

                    <div
                      role="radiogroup"
                      aria-label={t("modes.aria")}
                      className="inline-flex flex-wrap items-center gap-1 rounded-[10px] bg-background/60 p-1"
                    >
                      {LAUNCH_MODES.map((item) => {
                        const ModeIcon = item.icon
                        const active = launchMode === item.id
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => setLaunchMode(item.id)}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition-colors",
                              active
                                ? "bg-background font-medium text-foreground shadow-2xs"
                                : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <ModeIcon aria-hidden className="size-3.5" />
                            <span>{t(item.labelKey)}</span>
                          </button>
                        )
                      })}
                    </div>

                    {!selectedProject ? (
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <TetherFolderOpenIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
                        <span>{t("hints.selectProject")}</span>
                      </div>
                    ) : null}
                    {upgradeOpenCode ? (
                      <div className="text-xs text-amber-700 dark:text-amber-300">
                        {t("hints.openCodeV2")}
                      </div>
                    ) : null}
                  </div>

                  {/* Runtime health & inline install/update */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-muted/40 px-4 py-3 text-xs">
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
                      {runtimeMessage || passiveFailureHint ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {runtimeMessage || passiveFailureHint}
                        </p>
                      ) : selected.description ? (
                        <p className="truncate text-[11px] text-muted-foreground/80">
                          {t("hints.runtimeEnv") === "运行环境"
                            ? (ZH_AGENT_DESCRIPTIONS[selected.agent_type] ??
                              selected.description)
                            : selected.description}
                        </p>
                      ) : null}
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
                      {(!ready || upgradeOpenCode) && (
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
              {panelTab === "auth" && (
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

                  {selected.agent_type === "codex" && (
                    <div className="space-y-3 rounded-[10px] bg-muted/55 p-4">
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
                        <div className="space-y-2 rounded-[8px] bg-background p-3 text-xs">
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

                  {selected.agent_type === "qoder" && (
                    <div className="rounded-[10px] bg-muted/45 p-4">
                      <Suspense
                        fallback={
                          <div className="py-4 text-xs text-muted-foreground">
                            {t("hints.loadingPanel")}
                          </div>
                        }
                      >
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

                  {selected.agent_type === "antigravity" && (
                    <div className="rounded-[10px] bg-muted/45 p-4">
                      <Suspense
                        fallback={
                          <div className="py-4 text-xs text-muted-foreground">
                            {t("hints.loadingPanel")}
                          </div>
                        }
                      >
                        <AntigravityConfigPanel
                          agent={selected}
                          saving={saving}
                          onSaveEnv={handleSaveAgentEnv}
                          onSaved={() => void refresh()}
                        />
                      </Suspense>
                    </div>
                  )}

                  {selected.agent_type === "cursor" && (
                    <div className="rounded-[10px] bg-muted/45 p-4">
                      <Suspense
                        fallback={
                          <div className="py-4 text-xs text-muted-foreground">
                            {t("hints.loadingPanel")}
                          </div>
                        }
                      >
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
                    onOpenTerminal={() =>
                      onOpenTerminalTab(selected, { blank: false })
                    }
                  />

                  {(magpieInfo || embeddedHost) && (
                    <div
                      data-testid="magpie-gateway-card"
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-muted/50 px-4 py-3 text-xs"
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
                          !providers.some(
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
                    <div className="rounded-[10px] bg-muted/40 p-4">
                      <Suspense
                        fallback={
                          <div className="py-4 text-xs text-muted-foreground">
                            {t("hints.loadingProviders")}
                          </div>
                        }
                      >
                        <ModelProviderSettings
                          lockedAgentType={selected.agent_type}
                          onProvidersChanged={loadProviders}
                        />
                      </Suspense>
                    </div>
                  )}

                  {/* Custom Env Vars + JSON Override */}
                  <div className="space-y-3 rounded-[10px] bg-muted/45 p-4">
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
              {panelTab === "extensions" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-muted/55 px-3 py-2 text-xs text-muted-foreground">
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
                    <div className="inline-flex shrink-0 items-center gap-1 rounded-[8px] bg-background/70 p-0.5">
                      <button
                        type="button"
                        onClick={() => setExtSubTab("mcp")}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition-colors",
                          extSubTab === "mcp"
                            ? "bg-muted font-medium text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <Blocks aria-hidden className="size-3.5" />
                        {t("extensions.mcp")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setExtSubTab("skills")}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition-colors",
                          extSubTab === "skills"
                            ? "bg-muted font-medium text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <BookOpenText aria-hidden className="size-3.5" />
                        {t("extensions.skills")}
                      </button>
                    </div>
                  </div>

                  {extensionsOverview?.sources?.length ? (
                    <div
                      data-testid="extensions-readonly-overview"
                      className="space-y-2 rounded-[10px] bg-muted/40 p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          <ShieldCheck aria-hidden className="size-3.5" />
                          {t("extensions.overviewTitle")}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-[6px] bg-background/80 px-2 py-0.5 text-[11px]">
                          <Lock aria-hidden className="size-3" />
                          {t("extensions.readonly")}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {extensionsOverview.sources.map((src) => (
                          <div
                            key={src.id}
                            className="flex flex-col gap-1.5 rounded-[10px] bg-background/85 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-medium text-foreground">
                                {src.label}
                              </span>
                              <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                                <span className="rounded-[6px] bg-muted px-1.5 py-0.5">
                                  {t("extensions.mcpCount", {
                                    count:
                                      src.mcp_count ??
                                      (Array.isArray(src.mcp_servers)
                                        ? src.mcp_servers.length
                                        : 0),
                                  })}
                                </span>
                                <span className="rounded-[6px] bg-muted px-1.5 py-0.5">
                                  {t("extensions.skillsCount", {
                                    count:
                                      src.skills_count ??
                                      (Array.isArray(src.skills)
                                        ? src.skills.length
                                        : 0),
                                  })}
                                </span>
                              </div>
                            </div>
                            {src.mcp_servers?.length ? (
                              <div className="flex flex-wrap gap-1">
                                {src.mcp_servers.slice(0, 6).map((srv) => (
                                  <span
                                    key={`${src.id}-${srv.name}`}
                                    className="rounded-[6px] bg-muted/75 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                                  >
                                    {srv.name}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <div className="h-[640px] min-h-[460px] overflow-hidden rounded-[10px] bg-muted/35 p-2">
                    <Suspense
                      fallback={
                        <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
                          {t("hints.loadingExtensions")}
                        </div>
                      }
                    >
                      {extSubTab === "mcp" ? (
                        <McpSettings />
                      ) : (
                        <SkillsSettings preferredAgentType={selected.agent_type} />
                      )}
                    </Suspense>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Bot aria-hidden className="size-6 opacity-50" />
              <span>{t("noAvailableAgents")}</span>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
