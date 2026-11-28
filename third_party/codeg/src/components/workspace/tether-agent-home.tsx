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
  BookOpenText,
  Bot,
  Bug,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitFork,
  KeyRound,
  ListChecks,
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
  Terminal,
  TerminalSquare,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"
import { AgentIcon } from "@/components/agent-icon"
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
import {
  MODEL_PROVIDER_AGENT_TYPES,
  type AcpAgentInfo,
  type AgentType,
  type FolderDetail,
  type ModelProviderInfo,
} from "@/lib/types"
import { cn, copyTextToClipboard, randomUUID } from "@/lib/utils"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useTranslations } from "next-intl"
import { useShallow } from "zustand/react/shallow"

/** Vendor CLI used by the Agent terminal tab; ACP-only adapters open a plain shell. */
const AGENT_CLI: Record<string, string> = {
  codex: "codex",
  deepseek: "dsh",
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
const SIDEBAR_DEFAULT_WIDTH = 240
const SIDEBAR_MIN_WIDTH = 200
const SIDEBAR_MAX_WIDTH = 340

type AgentPanelTab = "launch" | "auth" | "extensions"
type ExtensionSubTab = "mcp" | "skills"
type CodexLoginStatus = "idle" | "requesting" | "polling" | "success" | "error"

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
      const command =
        isBlank || !agent ? undefined : agentCliCommand(agent.agent_type)
      const title = isBlank
        ? `终端 · ${selectedProject.name}`
        : `${agent?.name || "Agent"} 终端`
      openTerminalTab(selectedProject.id, selectedProject.path, {
        agentType: agent?.agent_type ?? "deepseek",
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
  const hasTabs = useTabStore((state) => state.tabs.length > 0)
  if (!hasTabs) {
    return (
      <div className="flex h-10 min-w-0 shrink-0 items-center pl-4">
        <h1 className="truncate text-[0.8125rem] font-semibold leading-none text-foreground">
          {t("agents")}
        </h1>
      </div>
    )
  }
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

const PANEL_TABS: Array<{
  id: AgentPanelTab
  label: string
  icon: typeof Rocket
}> = [
  { id: "launch", label: "启动", icon: Rocket },
  { id: "auth", label: "认证与模型", icon: KeyRound },
  { id: "extensions", label: "MCP 与 Skills", icon: Blocks },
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
  if (agent.agent_type === "deepseek") {
    if (deepseekKey) {
      return { label: "DeepSeek API", configured: true }
    }
    return { label: "需配置 API Key", configured: false }
  }
  const agentProviders = providers.filter(
    (p) => p.agent_type === agent.agent_type
  )
  const hasKeyEnv = Object.keys(agent.env || {}).some(
    (k) => /KEY|TOKEN|BASE_URL|MODEL/i.test(k) && Boolean(agent.env?.[k]?.trim())
  )
  if (agentProviders.length > 0 && hasKeyEnv) {
    return { label: `API · ${agentProviders.length} 供应商`, configured: true }
  }
  if (agentProviders.length > 0) {
    return { label: `账号 · ${agentProviders.length} 供应商`, configured: true }
  }
  return { label: hasKeyEnv ? "自定义环境变量" : "账号 · CLI", configured: true }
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
  const [panelTab, setPanelTab] = useState<AgentPanelTab>("launch")
  const [extSubTab, setExtSubTab] = useState<ExtensionSubTab>("mcp")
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

  const [preflightBusy, setPreflightBusy] = useState(false)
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

  const handleSaveDeepSeekEnv = useCallback(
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
      if (preflight && !preflight.passed) {
        const failedCheck = preflight.checks?.find(
          (item) => item.status !== "pass"
        )
        setRuntimeMessage(failedCheck?.message || "环境预检未通过")
      } else if (detectedVer) {
        setRuntimeMessage(`已就绪 · ${detectedVer}`)
      } else {
        setRuntimeMessage("环境检测完成")
      }
    } catch (error) {
      setRuntimeMessage(
        error instanceof Error ? error.message : String(error)
      )
    } finally {
      setPreflightBusy(false)
    }
  }, [preflightBusy, refresh, selected])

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
      await refresh()
      setRuntimeMessage("安装 / 更新完成")
      toast.success(`${selected.name} 已更新`)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setRuntimeMessage(msg)
      toast.error(msg)
    } finally {
      setInstallBusy(false)
    }
  }, [installBusy, refresh, selected])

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
        setCodexLoginError("登录超时，请重试")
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
          toast.success("Codex ChatGPT 账号登录成功")
          return
        }
        if (result.status === "error") {
          setCodexLoginError(result.message || "授权失败")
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
  }, [codexDeviceCode, codexLoginStatus, refresh])

  const magpieRegistered = useMemo(() => {
    if (!selected) return false
    if (selected.agent_type === "deepseek") {
      return /127\.0\.0\.1:3425|localhost:3425/i.test(
        selected.env?.DEEPSEEK_BASE_URL || ""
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
        selected.agent_type === "deepseek" ||
        selected.agent_type === "open_code")
  )

  const handleConnectMagpie = useCallback(async () => {
    if (!selected || !magpieInfo || connectingMagpie) return
    const openAiBase = magpieInfo.openai_base_url || "http://127.0.0.1:3425/v1"
    if (selected.agent_type === "codex" || selected.agent_type === "gemini") {
      if (magpieRegistered) {
        setPanelTab("auth")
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
    if (selected.agent_type === "deepseek") {
      if (magpieRegistered) {
        setPanelTab("auth")
        return
      }
      setConnectingMagpie(true)
      try {
        await acpUpdateAgentPreferences("deepseek", {
          enabled: selected.enabled,
          env: { ...(selected.env || {}), DEEPSEEK_BASE_URL: openAiBase },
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
    setPanelTab("auth")
  }, [
    connectingMagpie,
    loadProviders,
    magpieInfo,
    magpieRegistered,
    refresh,
    selected,
  ])

  const connSource = selected
    ? describeConnectionSource(selected, providers)
    : null

  const supportsModelProvider = Boolean(
    selected &&
      (MODEL_PROVIDER_AGENT_TYPES as readonly AgentType[]).includes(
        selected.agent_type
      )
  )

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
            <span>智能体</span>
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
              title="刷新"
              aria-label="刷新 Agent"
              onClick={() => void refresh()}
              className="text-muted-foreground hover:bg-background/70 hover:text-foreground"
            >
              <RotateCw aria-hidden className="size-3.5" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
                    "group flex h-[42px] w-full items-center gap-3 rounded-[10px] px-2.5 text-left text-[13px] outline-none transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    active
                      ? "bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(15,23,42,0.06),0_4px_12px_rgba(15,23,42,0.04)]"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                    !available && "opacity-70"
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
                      终端
                    </span>
                  ) : available ? (
                    <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                  ) : (
                    <span className="shrink-0 rounded-[6px] bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      未装
                    </span>
                  )}
                </button>
              )
            })}
            {!list.length ? (
              <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-xs text-muted-foreground">
                <Bot aria-hidden className="size-6 opacity-50" />
                <span>暂无已启用智能体</span>
              </div>
            ) : null}
          </div>
        </aside>

        {/* Borderless hover-pill resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整智能体列表宽度"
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
                  ? "mx-auto w-full max-w-6xl space-y-5 px-6 py-5"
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
                      variant={structuredReady ? "secondary" : "outline"}
                      className={cn(
                        "gap-1 rounded-[6px] border-0",
                        structuredReady
                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                          : "bg-muted text-muted-foreground"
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

                  {/* Metadata & direct jump pills */}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1 rounded-[6px] bg-muted px-2 py-0.5 text-[11px]">
                      <Plug aria-hidden className="size-3 opacity-75" />
                      <span>
                        Harness · {selected.is_acp_adapter ? "ACP" : "原生"}
                      </span>
                      {version ? (
                        <span className="font-mono tabular-nums opacity-85">
                          {version}
                        </span>
                      ) : null}
                    </span>
                    {connSource && (
                      <button
                        type="button"
                        onClick={() => setPanelTab("auth")}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] transition-colors",
                          connSource.configured
                            ? "bg-muted hover:bg-muted/80 hover:text-foreground"
                            : "bg-amber-500/15 font-medium text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
                        )}
                        title="前往认证与模型配置"
                      >
                        <KeyRound aria-hidden className="size-3 opacity-80" />
                        <span>{connSource.label}</span>
                      </button>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-[6px] bg-muted px-2 py-0.5 text-[11px]">
                      <Package aria-hidden className="size-3 opacity-70" />
                      {distributionLabel(selected.distribution_type)}
                    </span>
                    {cli ? (
                      <span className="inline-flex items-center gap-1 rounded-[6px] bg-muted px-2 py-0.5 font-mono text-[11px]">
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
                          "inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] transition-colors",
                          magpieRegistered
                            ? "bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
                            : "bg-muted hover:bg-muted/80 hover:text-foreground"
                        )}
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
                  <Switch
                    checked={Boolean(selected.enabled)}
                    onCheckedChange={(next) => void save({ enabled: next })}
                  />
                </div>
              </div>

              {/* Native inline segmented tabs — NO nested drawers */}
              <div
                role="tablist"
                aria-label="智能体视图切换"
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
                      <span>{tabItem.label}</span>
                    </button>
                  )
                })}
              </div>

              {/* TAB 1: LAUNCH */}
              {panelTab === "launch" && (
                <div className="space-y-4">
                  {selected.agent_type === "deepseek" &&
                  !connSource?.configured ? (
                    <div className="flex flex-wrap items-center gap-3 rounded-[10px] bg-amber-500/12 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
                      <span className="min-w-0 flex-1 leading-5">
                        {
                          "DeepSeek Harness 需先配置 DEEPSEEK_API_KEY（或接入 Magpie 本地网关）后方可发送消息与切换模型"
                        }
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="shrink-0 rounded-[6px] bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
                        onClick={() => setPanelTab("auth")}
                      >
                        前往认证与模型
                      </Button>
                    </div>
                  ) : null}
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
                        结构化
                      </Button>

                      {/* Agent Terminal Tab + Blank Terminal / Herdr dropdown */}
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
                            cli ? `${cli}（顶部标签页）` : "顶部终端标签页"
                          }
                          className="rounded-l-[6px] rounded-r-none bg-background hover:bg-background/85"
                        >
                          <TerminalSquare aria-hidden className="size-4" />
                          终端
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="secondary"
                              size="icon-sm"
                              disabled={!selectedProject}
                              aria-label="更多终端选项"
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
                          className="ml-auto inline-flex max-w-[260px] items-center gap-1.5 truncate rounded-[6px] bg-background/90 px-2.5 py-1 text-xs text-muted-foreground"
                          title={selectedProject.path}
                        >
                          <FolderOpen aria-hidden className="size-3.5 shrink-0" />
                          <span className="truncate">
                            {selectedProject.name}
                          </span>
                        </span>
                      ) : null}
                    </div>

                    <div
                      role="radiogroup"
                      aria-label="启动模式"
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
                      <div className="text-xs text-amber-700 dark:text-amber-300">
                        OpenCode 需 2.x 才支持结构化会话
                      </div>
                    ) : null}
                  </div>

                  {/* Runtime health & inline install/update */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-muted/40 px-4 py-3 text-xs">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 font-medium text-foreground">
                        <ShieldCheck aria-hidden className="size-3.5 text-muted-foreground" />
                        <span>运行环境</span>
                        {version ? (
                          <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                            {version}
                          </span>
                        ) : null}
                      </div>
                      {runtimeMessage ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {runtimeMessage}
                        </p>
                      ) : selected.description ? (
                        <p className="truncate text-[11px] text-muted-foreground/80">
                          {selected.description}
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
                        检测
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
                          {ready ? "更新" : "安装"}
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
                          填写 DEEPSEEK_API_KEY 并保存即可启用 DeepSeek Harness 对话与模型切换。
                        </div>
                      )}
                      <DeepSeekConfigPanel
                        agent={selected}
                        saving={saving}
                        onSaveEnv={handleSaveDeepSeekEnv}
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
                          <span>ChatGPT 账号登录（Device Code）</span>
                        </div>
                        {codexLoginStatus === "idle" && (
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            className="rounded-[6px] bg-background hover:bg-background/85"
                            onClick={() => void handleCodexDeviceLogin()}
                          >
                            发起登录
                          </Button>
                        )}
                      </div>

                      {codexLoginStatus === "requesting" && (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Loader2 className="size-3.5 animate-spin" />
                          <span>正在申请授权码…</span>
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
                              取消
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
                              aria-label="复制授权码"
                              onClick={async () => {
                                const ok = await copyTextToClipboard(
                                  codexDeviceCode.userCode
                                )
                                if (ok) toast.success("已复制授权码")
                              }}
                            >
                              <Copy className="size-3.5" />
                            </Button>
                            <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
                              <Loader2 className="size-3 animate-spin" />
                              等待浏览器确认…
                            </span>
                          </div>
                        </div>
                      )}

                      {codexLoginStatus === "success" && (
                        <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="size-3.5" />
                          <span>已登录 ChatGPT 订阅账号</span>
                        </div>
                      )}

                      {codexLoginStatus === "error" && (
                        <div className="flex items-center justify-between gap-2 text-xs text-destructive">
                          <span className="truncate">
                            {codexLoginError || "登录失败"}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            onClick={() => void handleCodexDeviceLogin()}
                          >
                            重试
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  {showMagpieChip && (
                    <div className="flex items-center justify-between gap-3 rounded-[10px] bg-muted/55 px-4 py-3 text-xs">
                      <div className="flex items-center gap-2">
                        <Server aria-hidden className="size-3.5 text-muted-foreground" />
                        <span className="font-medium text-foreground">
                          Magpie 本地网关
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {magpieInfo?.openai_base_url ||
                            "http://127.0.0.1:3425/v1"}
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant={magpieRegistered ? "secondary" : "default"}
                        disabled={connectingMagpie}
                        onClick={() => void handleConnectMagpie()}
                        className="rounded-[6px]"
                      >
                        {magpieRegistered ? "已接入" : "一键接入"}
                      </Button>
                    </div>
                  )}

                  {supportsModelProvider && (
                    <div className="rounded-[10px] bg-muted/40 p-4">
                      <Suspense
                        fallback={
                          <div className="py-4 text-xs text-muted-foreground">
                            正在加载供应商…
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
                        环境变量与偏好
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
                        添加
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
                          使用默认环境变量。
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
                <div className="space-y-3">
                  <div className="truncate rounded-[8px] bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
                    {
                      "管理本机原生配置 · 若已安装 Magpie，建议优先通过 Magpie Library 统一跨代理同步"
                    }
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-[10px] bg-muted p-1">
                    <button
                      type="button"
                      onClick={() => setExtSubTab("mcp")}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1 text-xs transition-colors",
                        extSubTab === "mcp"
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <Blocks aria-hidden className="size-3.5" />
                      MCP 服务
                    </button>
                    <button
                      type="button"
                      onClick={() => setExtSubTab("skills")}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1 text-xs transition-colors",
                        extSubTab === "skills"
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <BookOpenText aria-hidden className="size-3.5" />
                      Skills
                    </button>
                  </div>

                  <div className="min-h-[420px] overflow-hidden rounded-[10px] bg-muted/35 p-3">
                    <Suspense
                      fallback={
                        <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
                          正在加载…
                        </div>
                      }
                    >
                      {extSubTab === "mcp" ? <McpSettings /> : <SkillsSettings />}
                    </Suspense>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Bot aria-hidden className="size-6 opacity-50" />
              <span>暂无可用智能体</span>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
