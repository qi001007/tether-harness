"use client"

import {
  Suspense,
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
  Bot,
  BookOpenText,
  Bug,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Code2,
  FolderOpen,
  GitFork,
  KeyRound,
  ListChecks,
  MessageSquare,
  Package,
  Plug,
  Plus,
  RotateCw,
  Save,
  Server,
  SlidersHorizontal,
  Tag,
  Terminal,
  TerminalSquare,
  Trash2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { AgentIcon } from "@/components/agent-icon"
import { AcpAgentSettings } from "@/components/settings/acp-agent-settings"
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
import { isOpenCodeV1Release } from "@/lib/agent-version"
import {
  acpUpdateAgentPreferences,
  createModelProvider,
  listModelProviders,
} from "@/lib/api"
import type {
  AcpAgentInfo,
  AgentType,
  FolderDetail,
  ModelProviderInfo,
} from "@/lib/types"
import { cn, randomUUID } from "@/lib/utils"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useTranslations } from "next-intl"
import { useShallow } from "zustand/react/shallow"

/** Vendor CLI used by the Agent terminal tab; ACP-only adapters open a plain shell. */
const AGENT_CLI: Record<string, string> = {
  codex: "codex",
  deepseek_harness: "dsh",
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

/** Herdr supports these registered agent kinds through its pane agent API. */
const HERDR_AGENT_KIND: Partial<Record<AgentType, string>> = {
  codex: "codex",
  claude_code: "claude",
  gemini: "gemini",
  open_code: "opencode",
  cursor: "cursor",
  kimi_code: "kimi",
  qwen_code: "qwen",
  qoder: "qodercli",
}

const SIDEBAR_WIDTH_KEY = "tether:agent-home:sidebar-width"
const SIDEBAR_DEFAULT_WIDTH = 224
const SIDEBAR_MIN_WIDTH = 180
const SIDEBAR_MAX_WIDTH = 340

type MagpieHostInfo = {
  installed?: boolean
  running?: boolean
  url?: string
  openai_base_url?: string
  anthropic_base_url?: string
  models?: string[]
}

declare global {
  interface Window {
    __tetherHostCapabilities?: {
      herdrAvailable?: boolean
      magpie?: MagpieHostInfo
    }
  }
}

export function agentCliCommand(agentType: AgentType): string | undefined {
  return AGENT_CLI[agentType]
}

function readHostHerdrAvailable(): boolean | null {
  if (typeof window === "undefined") return null
  const val = window.__tetherHostCapabilities?.herdrAvailable
  return typeof val === "boolean" ? val : null
}

function readHostMagpieInfo(): MagpieHostInfo | null {
  if (typeof window === "undefined") return null
  const val = window.__tetherHostCapabilities?.magpie
  return val && typeof val === "object" ? val : null
}

function readPersistedSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT_WIDTH
  try {
    const raw = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= SIDEBAR_MIN_WIDTH && raw <= SIDEBAR_MAX_WIDTH) {
      return Math.round(raw)
    }
  } catch {
    // ignore storage errors
  }
  return SIDEBAR_DEFAULT_WIDTH
}

export function TetherAgentPage() {
  const { activeFolder } = useActiveFolder()
  const allFolders = useAppWorkspaceStore(
    useShallow((state) => state.allFolders)
  )
  const { openNewConversationTab, openTerminalTab } = useTabActions()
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
      const command = isBlank || !agent ? undefined : agentCliCommand(agent.agent_type)
      const title = isBlank
        ? `终端 · ${selectedProject.name}`
        : `${agent?.name || "Agent"} 终端`
      openTerminalTab(selectedProject.id, selectedProject.path, {
        agentType: agent?.agent_type ?? "deepseek_harness",
        title,
        ...(command ? { initialCommand: command } : {}),
        ...(requestedTargetGroup ? { targetGroup: requestedTargetGroup } : {}),
      })
      openConversations()
    },
    [openConversations, openTerminalTab, requestedTargetGroup, selectedProject]
  )

  const handleOpenHerdr = useCallback(
    (agent: AcpAgentInfo) => {
      if (!selectedProject || !HERDR_AGENT_KIND[agent.agent_type]) return
      if (readHostHerdrAvailable() === false) {
        toast.error("此节点没有安装 Herdr")
        return
      }
      const action = new URLSearchParams({
        tether_action: "open_herdr",
        request_id: randomUUID(),
        agent_type: agent.agent_type,
        cwd: selectedProject.path,
      })
      window.location.hash = action.toString()
    },
    [selectedProject]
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
      onOpenHerdr={handleOpenHerdr}
    />
  )
}

export function TetherAgentPageTitle() {
  const t = useTranslations("SettingsShell.nav")
  return <WorkbenchPageTitle title={t("agents")} backLabel="返回当前会话" />
}

const LAUNCH_MODES = [
  { id: "default", label: "常规", icon: MessageSquare, preset: "" },
  {
    id: "plan",
    label: "方案规划",
    icon: ListChecks,
    preset: "先梳理现状、权衡方案与变更清单，确认计划后再修改代码：\n\n",
  },
  {
    id: "debug",
    label: "系统排错",
    icon: Bug,
    preset: "先通过日志、复现路径与证据定位真实根因，再提出最小化修复：\n\n",
  },
  {
    id: "subagent",
    label: "并行子代理",
    icon: GitFork,
    preset: "梳理独立子任务并合理拆分并行验证后再汇总结果：\n\n",
  },
] as const

type LaunchModeId = (typeof LAUNCH_MODES)[number]["id"]
type EnvRow = { key: string; value: string }

const CONFIG_TABS: Array<{
  id: AgentsHomeConfigTab
  label: string
  icon: typeof Bot
}> = [
  { id: "agent", label: "Agent 与认证", icon: Bot },
  { id: "providers", label: "模型供应商", icon: KeyRound },
  { id: "mcp", label: "MCP", icon: Blocks },
  { id: "skills", label: "Skills", icon: BookOpenText },
]

function needsOpenCodeUpgrade(agent: AcpAgentInfo | null) {
  return Boolean(
    agent?.enabled &&
      agent.available &&
      agent.agent_type === "open_code" &&
      isOpenCodeV1Release(agent.installed_version ?? "")
  )
}

function statusLabel(agent: AcpAgentInfo) {
  return agent.enabled && agent.available
    ? "可用"
    : agent.enabled
      ? "未安装"
      : "已停用"
}

function distributionLabel(value: string) {
  switch (value) {
    case "builtin":
      return "内置"
    case "npm":
      return "npm"
    case "system":
      return "系统"
    case "custom":
      return "自定义"
    default:
      return value || "—"
  }
}

function describeConnectionSource(
  agent: AcpAgentInfo,
  providers: ModelProviderInfo[]
): { label: string; configured: boolean } {
  const deepseekKey = agent.env?.DEEPSEEK_API_KEY?.trim()
  if (agent.agent_type === "deepseek_harness") {
    const hasDeepSeekProvider = providers.some((p) =>
      /deepseek/i.test(p.name) || /deepseek/i.test(p.api_url)
    )
    if (deepseekKey || hasDeepSeekProvider) {
      return { label: "DeepSeek API", configured: true }
    }
    return { label: "需配置 API Key", configured: false }
  }
  const hasKeyEnv = Object.keys(agent.env || {}).some(
    (k) => /KEY|TOKEN|BASE_URL|MODEL/i.test(k) && Boolean(agent.env?.[k]?.trim())
  )
  if (providers.length > 0 && hasKeyEnv) {
    return { label: `API · ${providers.length} 供应商`, configured: true }
  }
  if (providers.length > 0) {
    return { label: `账号 · ${providers.length} 供应商`, configured: true }
  }
  return { label: hasKeyEnv ? "自定义环境变量" : "账号 · CLI", configured: true }
}

export function TetherAgentHome({
  initialAgentType,
  requestedAgentType,
  requestedConfigTab,
  onConsumeRequestedConfigTab,
  selectedProject,
  onOpenStructured,
  onOpenTerminalTab,
  onOpenHerdr,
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
  onOpenHerdr: (agent: AcpAgentInfo) => void
}) {
  const { agents, refresh } = useAcpAgents()
  const list = useMemo(() => agents.filter((agent) => agent.enabled), [agents])
  const [launchMode, setLaunchMode] = useState<LaunchModeId>("default")
  const [selectedType, setSelectedType] = useState<AgentType | null>(
    initialAgentType ?? null
  )
  const [requestedType, setRequestedType] = useState<AgentType | null>(null)
  const [providers, setProviders] = useState<ModelProviderInfo[]>([])
  const [configOpen, setConfigOpen] = useState(false)
  const [configTab, setConfigTab] = useState<AgentsHomeConfigTab>("agent")
  const [herdrAvailable, setHerdrAvailable] = useState<boolean | null>(
    readHostHerdrAvailable
  )
  const [magpieInfo, setMagpieInfo] = useState<MagpieHostInfo | null>(
    readHostMagpieInfo
  )
  const [connectingMagpie, setConnectingMagpie] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    readPersistedSidebarWidth
  )
  const resizeRafRef = useRef<number | null>(null)

  useEffect(() => {
    setRequestedType(requestedAgentType ?? null)
    if (requestedAgentType) setSelectedType(requestedAgentType)
  }, [requestedAgentType])

  useEffect(() => {
    if (!requestedConfigTab) return
    setConfigTab(requestedConfigTab)
    setConfigOpen(true)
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
        if (typeof data.herdrAvailable === "boolean") {
          window.__tetherHostCapabilities = {
            ...window.__tetherHostCapabilities,
            herdrAvailable: data.herdrAvailable,
          }
          setHerdrAvailable(data.herdrAvailable)
        }
        if (data.magpie && typeof data.magpie === "object") {
          window.__tetherHostCapabilities = {
            ...window.__tetherHostCapabilities,
            magpie: data.magpie,
          }
          setMagpieInfo(data.magpie)
        }
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])

  useEffect(() => {
    if (!configOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setConfigOpen(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [configOpen])

  const selected = requestedType
    ? (list.find((agent) => agent.agent_type === requestedType) ?? null)
    : (list.find((agent) => agent.agent_type === selectedType) ??
      list[0] ??
      null)
  const cli = selected ? AGENT_CLI[selected.agent_type] : undefined
  const ready = Boolean(selected?.enabled && selected?.available)
  const upgradeOpenCode = needsOpenCodeUpgrade(selected)
  const structuredReady = ready && !upgradeOpenCode
  const version = selected?.installed_version || selected?.registry_version || ""
  const herdrSupported = Boolean(
    selected && HERDR_AGENT_KIND[selected.agent_type]
  )
  const herdrDisabled =
    !selectedProject || !ready || !herdrSupported || herdrAvailable === false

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
  }, [selected?.agent_type, selected?.env, selected?.config_json])

  const closeConfigDrawer = useCallback(() => {
    setConfigOpen(false)
    void refresh()
    loadProviders()
  }, [loadProviders, refresh])

  const openConfigAt = useCallback((tab: AgentsHomeConfigTab) => {
    setConfigTab(tab)
    setConfigOpen(true)
  }, [])

  const startSidebarResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      const startX = event.clientX
      const startWidth = sidebarWidth
      const onPointerMove = (moveEvent: PointerEvent) => {
        const nextWidth = Math.min(
          SIDEBAR_MAX_WIDTH,
          Math.max(SIDEBAR_MIN_WIDTH, Math.round(startWidth + moveEvent.clientX - startX))
        )
        if (resizeRafRef.current != null) cancelAnimationFrame(resizeRafRef.current)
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
          Math.max(SIDEBAR_MIN_WIDTH, Math.round(startWidth + upEvent.clientX - startX))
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
        setNote("JSON 格式错误")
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
      setNote("已保存")
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const updateRow = (index: number, patch: Partial<EnvRow>) => {
    setEnvRows((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...patch } : row))
    )
  }

  const magpieRegistered = useMemo(() => {
    if (!selected) return false
    if (selected.agent_type === "deepseek_harness") {
      return /127\.0\.0\.1:3425|localhost:3425/i.test(
        selected.env?.OPENAI_BASE_URL || ""
      )
    }
    return providers.some(
      (p) =>
        p.agent_type === selected.agent_type &&
        /127\.0\.0\.1:3425|localhost:3425|magpie/i.test(p.api_url || p.name)
    )
  }, [providers, selected])

  const showMagpieChip = Boolean(
    selected &&
      magpieInfo?.running &&
      (selected.agent_type === "codex" ||
        selected.agent_type === "gemini" ||
        selected.agent_type === "deepseek_harness" ||
        selected.agent_type === "open_code")
  )

  const handleConnectMagpie = useCallback(async () => {
    if (!selected || !magpieInfo || connectingMagpie) return
    const openAiBase = magpieInfo.openai_base_url || "http://127.0.0.1:3425/v1"
    if (selected.agent_type === "codex" || selected.agent_type === "gemini") {
      if (magpieRegistered) {
        openConfigAt("providers")
        return
      }
      setConnectingMagpie(true)
      try {
        await createModelProvider({
          name: "Magpie (Local)",
          apiUrl: openAiBase,
          apiKey: "magpie-local",
          agentType: selected.agent_type,
          model: null,
        })
        loadProviders()
        toast.success("已接入 Magpie 本地网关")
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setConnectingMagpie(false)
      }
      return
    }
    if (selected.agent_type === "deepseek_harness") {
      if (magpieRegistered) {
        openConfigAt("agent")
        return
      }
      setConnectingMagpie(true)
      try {
        await acpUpdateAgentPreferences("deepseek_harness", {
          enabled: selected.enabled,
          env: { ...(selected.env || {}), OPENAI_BASE_URL: openAiBase },
          config_json: selected.config_json ?? null,
        })
        await refresh()
        toast.success("已为 DSH 写入 Magpie 本地地址")
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setConnectingMagpie(false)
      }
      return
    }
    openConfigAt("providers")
  }, [
    connectingMagpie,
    loadProviders,
    magpieInfo,
    magpieRegistered,
    openConfigAt,
    refresh,
    selected,
  ])

  const connSource = selected
    ? describeConnectionSource(selected, providers)
    : null

  return (
    <div className="relative flex h-full min-h-0 w-full bg-background text-foreground">
      <div className="flex min-w-0 flex-1">
        {/* Resizable left rail using pure tonal surface contrast */}
        <aside
          style={{ width: sidebarWidth }}
          className="flex shrink-0 flex-col bg-muted/35"
        >
          <div className="flex h-11 shrink-0 items-center gap-2 px-3 text-xs font-medium text-muted-foreground">
            <Bot aria-hidden className="size-3.5" />
            <span>智能体</span>
            <Badge
              variant="secondary"
              className="ml-auto h-4 px-1.5 text-[10px] tabular-nums"
            >
              {list.length}
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="刷新"
              aria-label="刷新 Agent"
              onClick={() => void refresh()}
              className="text-muted-foreground hover:text-foreground"
            >
              <RotateCw aria-hidden className="size-3.5" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {list.map((agent) => {
              const active = selected?.agent_type === agent.agent_type
              const available = agent.enabled && agent.available
              return (
                <button
                  key={agent.agent_type}
                  type="button"
                  onClick={() => {
                    setRequestedType(null)
                    setSelectedType(agent.agent_type)
                  }}
                  title={agent.name}
                  className={cn(
                    "group flex h-8 w-full items-center gap-[0.4375rem] rounded-full pl-[0.4375rem] pr-2.5 text-left text-[0.875rem] outline-none transition-colors duration-150",
                    active
                      ? "bg-background font-medium text-foreground shadow-2xs"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                    !available && "opacity-65"
                  )}
                >
                  <AgentIcon
                    agentType={agent.agent_type}
                    className="h-[0.875rem] w-[0.875rem] shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                  {needsOpenCodeUpgrade(agent) ? (
                    <span className="shrink-0 text-[10px] text-amber-600 dark:text-amber-400">
                      终端
                    </span>
                  ) : available ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                  ) : (
                    <span className="shrink-0 text-[10px] text-amber-600 dark:text-amber-400">
                      未装
                    </span>
                  )}
                </button>
              )
            })}
            {!list.length ? (
              <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-xs text-muted-foreground">
                <Bot aria-hidden className="size-5 opacity-50" />
                <span>暂无已启用智能体</span>
              </div>
            ) : null}
          </div>
        </aside>

        {/* Soft tonal resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整智能体列表宽度"
          onPointerDown={startSidebarResize}
          className="group relative flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent select-none"
        >
          <span className="h-8 w-0.5 rounded-full bg-primary/35 opacity-0 transition-opacity group-hover:opacity-100" />
        </div>

        <section className="min-w-0 flex-1 overflow-y-auto bg-background [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {selected ? (
            <div className="mx-auto w-full max-w-3xl space-y-5 px-7 py-6">
              {/* Header card */}
              <div className="flex items-start gap-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-muted/45">
                  <AgentIcon agentType={selected.agent_type} className="size-6" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-base font-semibold tracking-tight text-foreground">
                      {selected.name}
                    </h2>
                    <Badge
                      variant={structuredReady ? "secondary" : "outline"}
                      className={cn(
                        "gap-1 border-0",
                        structuredReady
                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                          : "bg-muted/60 text-muted-foreground"
                      )}
                    >
                      {structuredReady ? (
                        <CheckCircle2 aria-hidden className="size-3" />
                      ) : (
                        <CircleSlash aria-hidden className="size-3" />
                      )}
                      {upgradeOpenCode ? "仅终端" : statusLabel(selected)}
                    </Badge>
                  </div>

                  {/* Harness vs Connection Source pills */}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <button
                      type="button"
                      onClick={() => openConfigAt("agent")}
                      className="inline-flex items-center gap-1 rounded-md bg-muted/55 px-2 py-0.5 text-[11px] transition-colors hover:bg-muted hover:text-foreground"
                      title="配置 Agent 与安装状态"
                    >
                      <Plug aria-hidden className="size-3 opacity-75" />
                      <span>
                        Harness · {selected.is_acp_adapter ? "ACP" : "原生"}
                      </span>
                      {version ? (
                        <span className="font-mono opacity-80">{version}</span>
                      ) : null}
                    </button>
                    {connSource && (
                      <button
                        type="button"
                        onClick={() => openConfigAt("agent")}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors",
                          connSource.configured
                            ? "bg-muted/55 hover:bg-muted hover:text-foreground"
                            : "bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                        )}
                        title="管理认证、API Key 与模型供应商"
                      >
                        <KeyRound aria-hidden className="size-3 opacity-75" />
                        <span>{connSource.label}</span>
                      </button>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-md bg-muted/45 px-2 py-0.5 text-[11px]">
                      <Package aria-hidden className="size-3 opacity-70" />
                      {distributionLabel(selected.distribution_type)}
                    </span>
                    {cli ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-muted/45 px-2 py-0.5 font-mono text-[11px]">
                        <Terminal aria-hidden className="size-3 opacity-70" />
                        {cli}
                      </span>
                    ) : null}
                    {showMagpieChip && (
                      <button
                        type="button"
                        disabled={connectingMagpie}
                        onClick={() => void handleConnectMagpie()}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors",
                          magpieRegistered
                            ? "bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
                            : "bg-muted/55 hover:bg-muted hover:text-foreground"
                        )}
                        title={
                          magpieRegistered
                            ? "Magpie 本地网关已接入，点击管理模型供应商"
                            : "一键接入本地 Magpie 网关"
                        }
                      >
                        <Server aria-hidden className="size-3 opacity-75" />
                        <span>
                          {magpieRegistered ? "Magpie 已接入" : "接入 Magpie"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 pt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title="配置"
                    aria-label="配置"
                    onClick={() => openConfigAt("agent")}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <SlidersHorizontal aria-hidden className="size-4" />
                  </Button>
                  <Switch
                    checked={Boolean(selected.enabled)}
                    onCheckedChange={(next) => void save({ enabled: next })}
                  />
                </div>
              </div>

              {/* Action bar */}
              <div className="space-y-3 rounded-xl bg-muted/30 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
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
                    结构化
                  </Button>

                  {/* First-class Agent Terminal Tab + dropdown (Blank / Herdr) */}
                  <div className="inline-flex items-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!selectedProject}
                      onClick={() => onOpenTerminalTab(selected, { blank: false })}
                      title={cli ? `${cli}（顶部标签页）` : "顶部终端标签页"}
                      className="rounded-r-none border-r-0"
                    >
                      <TerminalSquare aria-hidden className="size-4" />
                      终端
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          disabled={!selectedProject}
                          aria-label="更多终端选项"
                          className="w-7 rounded-l-none"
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
                          <TerminalSquare className="size-4" />
                          Agent 终端{cli ? ` (${cli})` : ""}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            onOpenTerminalTab(selected, { blank: true })
                          }
                        >
                          <Terminal className="size-4" />
                          空白终端
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          disabled={herdrDisabled}
                          onSelect={() => onOpenHerdr(selected)}
                        >
                          <Activity className="size-4" />
                          <span>Herdr 多窗格</span>
                          {herdrAvailable === false ? (
                            <span className="ml-auto text-[10px] text-muted-foreground">
                              未安装
                            </span>
                          ) : null}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {selectedProject ? (
                    <span
                      className="ml-auto inline-flex max-w-[260px] items-center gap-1.5 truncate rounded-md bg-background/80 px-2 py-1 text-xs text-muted-foreground"
                      title={selectedProject.path}
                    >
                      <FolderOpen aria-hidden className="size-3.5 shrink-0" />
                      <span className="truncate">{selectedProject.name}</span>
                    </span>
                  ) : null}
                </div>

                <div
                  role="radiogroup"
                  aria-label="启动模式"
                  className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-0.5"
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
                          "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors",
                          active
                            ? "bg-background font-medium text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <ModeIcon aria-hidden className="size-3.5" />
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </div>

                {!selectedProject ? (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <FolderOpen aria-hidden className="size-3.5 shrink-0" />
                    <span>从左侧选择或打开一个项目。</span>
                  </div>
                ) : null}
                {upgradeOpenCode ? (
                  <div className="text-xs text-amber-600 dark:text-amber-400">
                    OpenCode 需 2.x 才支持结构化会话
                  </div>
                ) : null}
              </div>

              {/* Lightweight inline env / JSON preferences */}
              <div className="space-y-3 rounded-xl bg-muted/25 p-4">
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound aria-hidden className="size-3.5" />
                    环境变量与偏好
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => openConfigAt("providers")}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Tag aria-hidden className="size-3" />
                      模型供应商
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        setEnvRows((rows) => [...rows, { key: "", value: "" }])
                      }
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Plus aria-hidden className="size-3.5" />
                      添加
                    </Button>
                  </div>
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
                            className="h-7 w-[36%] min-w-0 rounded-md bg-background px-2 font-mono text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-ring/40"
                          />
                          <input
                            value={row.value}
                            placeholder="value"
                            onChange={(event) =>
                              updateRow(index, {
                                value: event.target.value,
                              })
                            }
                            className="h-7 min-w-0 flex-1 rounded-md bg-background px-2 font-mono text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-ring/40"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            title="删除"
                            aria-label="删除环境变量"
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
                      使用默认环境；点击「配置」管理认证与模型。
                    </span>
                  )}

                  <div className="flex items-center gap-3 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      disabled={saving}
                      onClick={() => void save()}
                    >
                      <Save aria-hidden className="size-3.5" />
                      {saving ? "保存中…" : "保存"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setAdvanced((value) => !value)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Code2 aria-hidden className="size-3.5" />
                      {selected.config_json ? "JSON 配置" : "高级 JSON"}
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
                          note.startsWith("已保存")
                            ? "text-emerald-600 dark:text-emerald-400"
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
                      onChange={(event) => setConfigText(event.target.value)}
                      placeholder={'{\n  "key": "value"\n}'}
                      className="h-32 w-full resize-y rounded-lg bg-background p-2.5 font-mono text-xs leading-5 text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-ring/40"
                    />
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Bot aria-hidden className="size-6 opacity-50" />
              <span>暂无可用智能体</span>
            </div>
          )}
        </section>
      </div>

      {/* Embedded native settings drawer */}
      {configOpen && (
        <div
          className="absolute inset-0 z-40 flex justify-end bg-black/20"
          onClick={closeConfigDrawer}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Agent 配置抽屉"
            onClick={(event) => event.stopPropagation()}
            className="flex h-full w-[min(46rem,92%)] flex-col bg-background shadow-2xl transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)]"
          >
            <div className="flex shrink-0 items-center gap-1.5 bg-muted/35 px-4 py-2.5">
              <div
                role="tablist"
                aria-label="配置分类"
                className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
              >
                {CONFIG_TABS.map((item) => {
                  const Icon = item.icon
                  const active = configTab === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setConfigTab(item.id)}
                      className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs transition-colors",
                        active
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                      )}
                    >
                      <Icon aria-hidden className="size-3.5" />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={closeConfigDrawer}
                aria-label="关闭配置"
                title="关闭"
              >
                <X aria-hidden className="size-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <Suspense
                fallback={
                  <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
                    正在加载配置…
                  </div>
                }
              >
                {configTab === "agent" && (
                  <AcpAgentSettings
                    initialAgentType={selected?.agent_type ?? null}
                  />
                )}
                {configTab === "providers" && <ModelProviderSettings />}
                {configTab === "mcp" && <McpSettings />}
                {configTab === "skills" && <SkillsSettings />}
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
