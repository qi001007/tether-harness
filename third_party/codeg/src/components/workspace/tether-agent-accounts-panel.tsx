"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  TerminalSquare,
  Trash2,
  UserCheck,
  X,
} from "lucide-react"
import { useLocale } from "next-intl"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { QoderAccountPanel } from "@/components/workspace/qoder-account-panel"
import { useTabActions } from "@/contexts/tab-context"
import { useOptionalWorkbenchRoute } from "@/contexts/workbench-route-context"
import {
  requestTetherAgentAccounts,
  resolveTetherAccountAgentId,
  type TetherAccountLoginStartResult,
  type TetherAccountLoginStatusResult,
  type TetherAccountProfile,
  type TetherAccountsListResult,
  type TargetAgentAccountStatus,
} from "@/lib/tether-agent-accounts"
import { onNativeDshGuestActivity } from "@/lib/native-dsh"
import { openNodeAntigravityLogin, stopNodeAntigravityLogin, type NodeCliAgent } from "@/lib/tether-node-cli"
import type { AgentType } from "@/lib/types"
import { requestAgentConfiguration } from "@/lib/tether-settings-routing"
import { cn, copyTextToClipboard, randomUUID } from "@/lib/utils"

const PLAN_LABELS: Record<string, string> = {
  plus: "Plus",
  pro: "Pro",
  free: "Free",
  team: "Team",
  business: "Business",
}

function formatPlan(plan?: string): string {
  if (!plan) return ""
  const key = plan.trim().toLowerCase()
  return PLAN_LABELS[key] ?? (key ? key[0].toUpperCase() + key.slice(1) : "")
}

function formatWindowLabel(mins: number | undefined, zh: boolean): string {
  const value = Number(mins) || 0
  if (value === 300) return zh ? "5 小时" : "5h"
  if (value === 10080) return zh ? "7 天" : "7d"
  if (value >= 1440) {
    const days = Math.round(value / 1440)
    return zh ? `${days} 天` : `${days}d`
  }
  const hours = Math.round(value / 60)
  return zh ? `${hours} 小时` : `${hours}h`
}

function formatResetCountdown(resetsAt: number | undefined, zh: boolean): string {
  if (!resetsAt) return ""
  const seconds = Math.max(0, Number(resetsAt) - Math.floor(Date.now() / 1000))
  if (seconds < 60) return zh ? "即将重置" : "resetting"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return zh ? `${minutes}m 后重置` : `in ${minutes}m`
  if (minutes >= 1440) {
    const days = Math.floor(minutes / 1440)
    const hours = Math.floor((minutes % 1440) / 60)
    return zh
      ? `${days}d${hours ? `${hours}h` : ""} 后重置`
      : `in ${days}d${hours ? `${hours}h` : ""}`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return zh
    ? `${hours}h${rest ? `${rest}m` : ""} 后重置`
    : `in ${hours}h${rest ? `${rest}m` : ""}`
}

function quotaToneClass(percent: number): string {
  if (percent >= 80) return "bg-destructive"
  if (percent >= 50) return "bg-amber-500"
  return "bg-emerald-600 dark:bg-emerald-500"
}

type AccountPanelProps = {
  agentType: AgentType
  hostBridgeReady: boolean
  targetAntigravityCliReady?: boolean
  loginHint?: NodeCliAgent["login_hint"]
  loadingFallback?: ReactNode
  onSwitchState?: (state: "pending" | "ready" | "failed") => void
}

export function TetherAgentAccountsPanel(props: AccountPanelProps) {
  if (props.agentType === "qoder") return props.hostBridgeReady ? <QoderAccountPanel /> : null
  if (props.agentType === "codex") return <AgentProfilesPanel {...props} />
  return props.hostBridgeReady || props.targetAntigravityCliReady !== undefined || props.loginHint
    ? <TetherTargetAccountPanel key={props.agentType} targetAgentId={props.agentType} {...props} /> : null
}

type TargetAccountPanelProps = Pick<AccountPanelProps, "hostBridgeReady" | "targetAntigravityCliReady" | "loginHint"> & {
  targetAgentId: string
  agentType?: AgentType
}

export function TetherTargetAccountPanel({
  targetAgentId, agentType, hostBridgeReady, targetAntigravityCliReady, loginHint,
}: TargetAccountPanelProps) {
  const zh = useLocale().toLowerCase().startsWith("zh")
  const { openTerminalTab } = useTabActions()
  const route = useOptionalWorkbenchRoute()
  const [account, setAccount] = useState<TargetAgentAccountStatus | null>(null)
  const [loading, setLoading] = useState(hostBridgeReady)
  const [openingLogin, setOpeningLogin] = useState(false)
  const active = useRef(false)
  const refresh = useCallback(async () => {
    if (!hostBridgeReady) return
    setLoading(true)
    try {
      const state = await requestTetherAgentAccounts<TargetAgentAccountStatus>("target_status", { agent: targetAgentId })
      if (active.current) setAccount(state)
    } catch {
      if (active.current) setAccount(null)
    } finally {
      if (active.current) setLoading(false)
    }
  }, [targetAgentId, hostBridgeReady])
  useEffect(() => {
    active.current = true
    void refresh()
    return () => { active.current = false }
  }, [refresh])
  // A terminal or another workspace can complete sign-in while this panel stays mounted.
  useEffect(() => {
    if (!hostBridgeReady) return
    let away = false
    return onNativeDshGuestActivity((visible) => {
      if (visible && away) void refresh()
      away = !visible
    })
  }, [hostBridgeReady, refresh])
  const targetAntigravity = targetAntigravityCliReady !== undefined
  const state = targetAntigravity && account?.login_mode !== "antigravity"
    ? targetAntigravityCliReady ? "unknown" : "not_installed"
    : account?.state ?? "unknown"
  const provider = agentType && account?.login_mode === "provider_settings" && account.codeg_agent_type === agentType
  const canSignIn = targetAntigravityCliReady && state !== "logged_in"

  const openGoogleLogin = async () => {
    setOpeningLogin(true)
    try {
      const terminalId = await openNodeAntigravityLogin()
      if (!active.current) {
        void stopNodeAntigravityLogin(terminalId).catch(() => {})
        return
      }
      openTerminalTab(0, "", {
        agentType: "antigravity",
        title: zh ? "Antigravity 登录" : "Antigravity sign-in",
        antigravityLoginSession: terminalId,
      })
      route?.openConversations()
    } catch (error) {
      toast.error(zh ? "无法打开 Antigravity 登录终端" : "Could not open the Antigravity sign-in terminal", {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      if (active.current) setOpeningLogin(false)
    }
  }
  const labels = {
    logged_in: zh ? "已登录" : "Signed in",
    logged_out: zh ? "未登录" : "Signed out",
    configured: zh ? "已配置，登录未验证" : "Configured, sign-in unverified",
    unknown: zh ? "登录未验证" : "Sign-in unverified",
    not_installed: zh ? "目标未安装" : "Not installed on target",
  }
  if (!hostBridgeReady && !targetAntigravity && !loginHint) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border tether-agent-detail-card bg-background/60 p-3 text-xs">
      <span role="status">
        {loading ? zh ? "检测中…" : "Checking…" : labels[state]}
      </span>
      <div className="flex items-center gap-1">
        {targetAntigravity ? canSignIn && (
          <Button type="button" variant="outline" size="sm" disabled={openingLogin} onClick={() => void openGoogleLogin()}>
            {openingLogin && <Loader2 className="size-3.5 animate-spin" />}
            {zh ? "Google 登录" : "Sign in with Google"}
          </Button>
        ) : loginHint === "zcode_vendor" ? (
          <>
            {agentType && (
              <Button type="button" variant="outline" size="sm" onClick={() => requestAgentConfiguration(agentType)}>
                {zh ? "运行时配置" : "Runtime settings"}
              </Button>
            )}
            {state !== "logged_in" && (
              <Button asChild variant="ghost" size="sm">
                <a href="https://docs.codeg.app/guide/agent-setup#zcode" target="_blank" rel="noreferrer">
                  {zh ? "登录指南" : "Sign-in guide"}
                </a>
              </Button>
            )}
          </>
        ) : loginHint === "copilot_cli" && state !== "logged_in" ? (
          <Button asChild variant="ghost" size="sm">
            <a href="https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli" target="_blank" rel="noreferrer">
              {zh ? "登录指南" : "Sign-in guide"}
            </a>
          </Button>
        ) : agentType && provider ? (
          <Button type="button" variant="outline" size="sm" onClick={() => requestAgentConfiguration(agentType)}>
            {zh ? "账号设置" : "Account settings"}
          </Button>
        ) : account?.login_mode === "dsh" ? (
          <span className="text-muted-foreground">{zh ? "在目标 DSH 登录" : "Sign in on target DSH"}</span>
        ) : account?.login_mode === "vendor" && account.installed ? (
          <span className="text-muted-foreground">{zh ? "使用目标 Agent 的官方登录" : "Use the target agent's sign-in"}</span>
        ) : null}
        {hostBridgeReady && (
          <Button type="button" variant="ghost" size="icon-xs" disabled={loading} onClick={() => void refresh()}
            aria-label={zh ? "刷新账号状态" : "Refresh account status"}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </Button>
        )}
      </div>
      {canSignIn && <p className="basis-full text-muted-foreground">
        {zh ? "在登录终端打开 Google 验证页，填回授权码。返回这里会自动检查。" : "Open Google in the sign-in terminal and paste the code there. Status refreshes on return."}
      </p>}
      {!loading && state !== "logged_in" && loginHint === "copilot_cli" && (
        <p className="basis-full text-muted-foreground">
          {zh ? "打开项目 CLI 终端，输入" : "Open the project CLI terminal and enter"} <code>/login</code>
        </p>
      )}
      {!loading && state !== "logged_in" && loginHint === "zcode_vendor" && (
        <p className="basis-full text-muted-foreground">
          {zh ? "在目标设备的 ZCode 应用登录，或在 ZCode 配置 Coding Plan API Key。"
            : "Sign in to ZCode on the target device or set a Coding Plan API key in ZCode."}
        </p>
      )}
    </div>
  )
}

function AgentProfilesPanel({
  agentType,
  hostBridgeReady,
  loadingFallback,
  onSwitchState,
}: AccountPanelProps) {
  const locale = useLocale()
  const zh = locale.toLowerCase().startsWith("zh")
  const accountAgent = resolveTetherAccountAgentId(agentType)

  const [data, setData] = useState<TetherAccountsListResult | null>(null)
  const [loading, setLoading] = useState(Boolean(loadingFallback && hostBridgeReady && accountAgent))
  const [busyOp, setBusyOp] = useState("")
  const [error, setError] = useState("")
  const [deleteId, setDeleteId] = useState("")
  const [login, setLogin] = useState<
    (TetherAccountLoginStartResult & { status: string; error?: string }) | null
  >(null)
  const mountedRef = useRef(true)
  const pendingLogin = useRef("")
  const startingRequest = useRef("")

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (pendingLogin.current || startingRequest.current) {
        void requestTetherAgentAccounts("login_cancel", { loginId: pendingLogin.current, startRequestId: startingRequest.current }).catch(() => {})
        pendingLogin.current = ""
        startingRequest.current = ""
      }
    }
  }, [accountAgent, hostBridgeReady])

  const loadAccounts = useCallback(
    async (fresh = false) => {
      if (!hostBridgeReady || !accountAgent) {
        setData(null)
        return
      }
      setLoading(true)
      try {
        const res = await requestTetherAgentAccounts<TetherAccountsListResult>(
          "list",
          { agent: accountAgent, fresh }
        )
        if (!mountedRef.current) return
        setData(res ?? null)
        setError("")
      } catch (err) {
        if (!mountedRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (mountedRef.current) setLoading(false)
      }
    },
    [accountAgent, hostBridgeReady]
  )

  useEffect(() => {
    setDeleteId("")
    setError("")
    setLogin(null)
    if (!hostBridgeReady || !accountAgent) {
      setData(null)
      return
    }
    void loadAccounts(false)
  }, [accountAgent, hostBridgeReady, loadAccounts])

  useEffect(() => {
    if (!login || login.status !== "pending" || !login.loginId) return
    const loginId = login.loginId
    let reading = false
    let missedChecks = 0
    const timer = setInterval(() => {
      if (reading || pendingLogin.current !== loginId) return
      reading = true
      void requestTetherAgentAccounts<TetherAccountLoginStatusResult>(
        "login_status",
        { loginId }
      )
        .then((status) => {
          if (!mountedRef.current || pendingLogin.current !== loginId || !status) return
          missedChecks = 0
          if (status.status !== "pending") pendingLogin.current = ""
          if (status.status === "success") {
            setLogin(null)
            toast.success(zh ? "登录已保存，请选择「使用此登录」以启用" : "Sign-in saved. Select Use this login to activate it.")
            void loadAccounts(false)
          } else if (status.status !== "pending") {
            setLogin(null)
            if (status.status !== "cancelled") setError(status.error || (zh ? "目标 Codex 未完成登录，可重新选择登录方式。" : "Target sign-in did not complete. Choose a sign-in method to retry."))
          }
        })
        .catch((err) => {
          if (!mountedRef.current || pendingLogin.current !== loginId) return
          // A missed status response does not mean the user cancelled authorization.
          if (++missedChecks < 3) return
          pendingLogin.current = ""
          void requestTetherAgentAccounts("login_cancel", { loginId }).catch(() => {})
          setLogin(null)
          setError(err instanceof Error ? err.message : String(err))
        }).finally(() => { reading = false })
    }, 1200)
    return () => clearInterval(timer)
  }, [loadAccounts, login, zh])

  if (!hostBridgeReady || !accountAgent) {
    return null
  }

  const runAction = async (
    op: "save" | "switch" | "delete" | "logout",
    params: { profile?: string; name?: string } = {}
  ) => {
    setBusyOp(op)
    setError("")
    if (op === "switch") onSwitchState?.("pending")
    try {
      const res = await requestTetherAgentAccounts<TetherAccountsListResult>(
        op,
        { agent: accountAgent, ...params }
      )
      if (!mountedRef.current) return
      if (res) setData(res)
      if (op === "switch") {
        if (accountAgent === "codex" && res?.liveAccount?.state !== "verified") {
          onSwitchState?.("failed")
          setError(zh ? "账号已写入目标环境，Codex 尚未确认。请重新检查账号。" : "The profile was applied. Codex has not confirmed the live account.")
          return
        }
        onSwitchState?.("ready")
        toast.success(
          zh
            ? "已切换账号，重启当前会话后生效"
            : "Account switched (reconnect active sessions)"
        )
      } else if (op === "save") {
        toast.success(zh ? "已保存当前账号" : "Saved current account")
      } else if (op === "logout") {
        toast.success(
          zh
            ? "已退出当前登录，存档账号仍保留"
            : "Signed out; saved profiles kept"
        )
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      if (op === "switch") onSwitchState?.("failed")
      setError(msg)
      toast.error(msg)
    } finally {
      if (mountedRef.current) setBusyOp("")
    }
  }

  const startLogin = async (
    profileId = "",
    mode: "loopback" | "device" | undefined = accountAgent === "codex" ? "loopback" : undefined
  ) => {
    if (startingRequest.current || pendingLogin.current || data?.loginAvailable === false) return
    const requestId = randomUUID()
    startingRequest.current = requestId
    setBusyOp("login")
    setError("")
    try {
      const res =
        await requestTetherAgentAccounts<TetherAccountLoginStartResult>(
          "login_start",
          { agent: accountAgent, profile: profileId, mode, startRequestId: requestId }
        )
      if (!mountedRef.current || startingRequest.current !== requestId || !res) {
        if (res?.loginId) void requestTetherAgentAccounts("login_cancel", { loginId: res.loginId }).catch(() => {})
        return
      }
      if (res.mode === "device" || res.mode === "loopback" || res.loginId) {
        pendingLogin.current = res.loginId || ""
        setLogin({ ...res, status: "pending" })
      } else if (res.mode === "command") {
        setLogin({ ...res, status: "command" })
      } else {
        await runAction("save")
      }
    } catch (err) {
      if (!mountedRef.current || startingRequest.current !== requestId) return
      if (accountAgent === "codex") {
        void requestTetherAgentAccounts("login_cancel", { startRequestId: requestId }).catch(() => {})
      }
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      toast.error(msg)
    } finally {
      if (startingRequest.current === requestId) {
        startingRequest.current = ""
        if (mountedRef.current) setBusyOp("")
      }
    }
  }

  const cancelLogin = async () => {
    const loginId = login?.loginId
    pendingLogin.current = ""
    setLogin(null)
    if (!loginId) return
    try {
      await requestTetherAgentAccounts("login_cancel", { loginId })
    } catch {
      // already cancelled
    }
  }

  const profiles = data?.profiles ?? []
  const loginMode = data?.loginMode ?? "snapshot"
  const title =
    data?.title ||
    (accountAgent === "codex"
      ? "ChatGPT (Codex OAuth)"
      : zh
        ? "多账号与额度"
        : "Accounts & Quota")

  const renderQuota = (profile: TetherAccountProfile) => {
    const primary = profile.usage?.primary
    const secondary = profile.usage?.secondary
    if (
      (!primary || typeof primary.usedPercent !== "number") &&
      (!secondary || typeof secondary.usedPercent !== "number")
    ) {
      return null
    }
    const rows = [
      primary && typeof primary.usedPercent === "number"
        ? { key: "primary", win: primary }
        : null,
      secondary && typeof secondary.usedPercent !== "number"
        ? null
        : secondary && typeof secondary.usedPercent === "number"
          ? { key: "secondary", win: secondary }
          : null,
    ].filter(Boolean) as Array<{
      key: string
      win: NonNullable<TetherAccountProfile["usage"]>["primary"] & object
    }>

    return (
      <div className="mt-2 grid gap-1.5 rounded-[8px] tether-agent-detail-inset bg-background/80 px-2.5 py-2">
        {rows.map(({ key, win }) => {
          const pct = Math.max(0, Math.min(100, win.usedPercent))
          return (
            <div
              key={key}
              className="grid grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-2 text-[11px]"
            >
              <span className="text-muted-foreground">
                {formatWindowLabel(win.windowMins, zh)}
              </span>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full rounded-full", quotaToneClass(pct))}
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              </div>
              <span className="text-right font-mono text-muted-foreground tabular-nums">
                {Math.round(pct)}%
                {win.resetsAt
                  ? ` · ${formatResetCountdown(win.resetsAt, zh)}`
                  : ""}
              </span>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="space-y-3 rounded-[10px] tether-agent-detail-card bg-muted/55 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <UserCheck aria-hidden className="size-3.5 text-muted-foreground" />
          <span>{title}</span>
          {profiles.length > 0 && (
            <Badge
              variant="secondary"
              className="rounded-[6px] px-1.5 py-0 text-[10.5px] font-normal tabular-nums"
            >
              {profiles.length}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={loading || !!busyOp}
            onClick={() => void loadAccounts(true)}
            title={zh ? "刷新账号与额度" : "Refresh accounts & quota"}
            aria-label={zh ? "刷新账号与额度" : "Refresh accounts & quota"}
          >
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
          </Button>
          {accountAgent === "codex" && data?.loginAvailable === false ? (
            <Button asChild size="xs" variant="outline">
              <a href="https://learn.chatgpt.com/docs/codex/cli" target="_blank" rel="noreferrer"
                title={zh ? "在目标设备上安装 Codex CLI" : "Install Codex CLI on the target"}>
                {zh ? "Codex 安装指南" : "Codex install guide"}
              </a>
            </Button>
          ) : loginMode === "snapshot" ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={!!busyOp}
              onClick={() => void runAction("save")}
              className="rounded-[6px] bg-background hover:bg-background/85"
            >
              <Plus className="size-3" />
              {zh ? "保存当前" : "Save Current"}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={!!busyOp || login?.status === "pending"}
                onClick={() => void startLogin("")}
                className="rounded-[6px] bg-background hover:bg-background/85"
              >
                {busyOp === "login" ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Plus className="size-3" />
                )}
                {zh ? "添加账号" : "Add Account"}
              </Button>
              {accountAgent === "codex" && loginMode === "device" && (
                <Button type="button" size="xs" variant="ghost" disabled={!!busyOp || !!login}
                  onClick={() => void startLogin("", "device")}>
                  {zh ? "设备码" : "Device code"}
                </Button>
              )}
              {loginMode === "command" && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!!busyOp}
                  onClick={() => void runAction("save")}
                >
                  {zh ? "保存当前" : "Save"}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {profiles.length > 0 ? (
        <div className="grid gap-2">
          {profiles.map((profile) => {
            const plan = formatPlan(profile.plan)
            const confirmingDelete = deleteId === profile.id
            return (
              <div
                key={profile.id}
                className={cn(
                  "rounded-[8px] tether-agent-detail-inset px-3 py-2.5 text-xs transition-colors",
                  profile.current
                    ? "bg-background ring-1 ring-primary/30"
                    : "bg-background/65"
                )}
              >
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {profile.email || profile.name || profile.id}
                      </span>
                      {profile.current && (
                        <Badge className="rounded-[6px] bg-primary/12 px-1.5 py-0 text-[10px] font-medium text-primary">
                          {zh ? "当前" : "Active"}
                        </Badge>
                      )}
                      {plan && (
                        <Badge
                          variant="secondary"
                          className="rounded-[6px] px-1.5 py-0 text-[10px]"
                        >
                          {plan}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!profile.current && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={!!busyOp}
                        onClick={() =>
                          void runAction("switch", { profile: profile.id })
                        }
                        className="text-primary"
                      >
                        <Check className="size-3" />
                        {profile.pendingActivation
                          ? (zh ? "使用此登录" : "Use this login")
                          : (zh ? "切换" : "Switch")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={!!busyOp}
                      onClick={() => void startLogin(profile.id)}
                      title={zh ? "重新登录" : "Re-authenticate"}
                    >
                      <KeyRound className="size-3" />
                    </Button>
                    <Button
                      type="button"
                      size={confirmingDelete ? "xs" : "icon-xs"}
                      variant="ghost"
                      disabled={!!busyOp}
                      onClick={() => {
                        if (!confirmingDelete) {
                          setDeleteId(profile.id)
                          return
                        }
                        setDeleteId("")
                        void runAction("delete", { profile: profile.id })
                      }}
                      title={
                        confirmingDelete
                          ? zh
                            ? "确认删除"
                            : "Confirm delete"
                          : zh
                            ? "删除"
                            : "Delete"
                      }
                      aria-label={
                        confirmingDelete
                          ? zh
                            ? "确认删除"
                            : "Confirm delete"
                          : zh
                            ? "删除"
                            : "Delete"
                      }
                      className={cn(
                        confirmingDelete
                          ? "bg-destructive/10 text-destructive"
                          : "text-muted-foreground hover:text-destructive"
                      )}
                    >
                      {confirmingDelete ? (
                        <span>{zh ? "确认" : "Confirm"}</span>
                      ) : (
                        <Trash2 className="size-3" />
                      )}
                    </Button>
                  </div>
                </div>
                {renderQuota(profile)}
              </div>
            )
          })}
        </div>
      ) : loading && !data && loadingFallback ? loadingFallback : (
        <div className="rounded-[8px] tether-agent-detail-inset bg-background/55 px-3 py-2 text-xs text-muted-foreground">
          {loading
            ? zh
              ? "正在加载账号…"
              : "Loading accounts…"
            : zh
              ? "暂无存档账号"
              : "No saved account profiles yet"}
        </div>
      )}

      {login && (
        <div className="space-y-2 rounded-[8px] tether-agent-detail-inset bg-background p-3 text-xs">
          {login.status !== "command" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {login.url ? (
                  <a
                    href={login.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <span className="truncate">{login.url}</span>
                    <ExternalLink className="size-3 shrink-0" />
                  </a>
                ) : (
                  <span className="text-muted-foreground">
                    {login.mode === "loopback"
                      ? (zh ? "等待授权" : "Waiting for authorization")
                      : (zh ? "等待设备码授权" : "Device authorization")}
                  </span>
                )}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => void cancelLogin()}
                  aria-label={zh ? "取消登录" : "Cancel login"}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              {login.code && (
                <div className="flex items-center gap-2">
                  <code className="rounded-[6px] bg-muted px-2.5 py-1 font-mono text-sm font-semibold tracking-widest tabular-nums">
                    {login.code}
                  </code>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={zh ? "复制设备码" : "Copy code"}
                    onClick={async () => {
                      const ok = await copyTextToClipboard(login.code || "")
                      if (ok) toast.success(zh ? "已复制" : "Copied")
                    }}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                  <span className="ml-auto inline-flex items-center gap-1.5 text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {zh ? "等待授权…" : "Waiting for authorization…"}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-foreground">
                <TerminalSquare className="size-3.5 text-muted-foreground" />
                {login.command}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => void runAction("save")}
                >
                  {zh ? "完成后保存" : "Save after login"}
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => setLogin(null)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
          {login.status === "error" && (
            <div className="text-destructive">{login.error}</div>
          )}
        </div>
      )}

      {profiles.length > 0 && accountAgent === "codex" && (
        <div className="flex justify-end">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!!busyOp}
            onClick={() => void runAction("logout")}
            className="text-muted-foreground hover:text-destructive"
          >
            <LogOut className="size-3" />
            {zh ? "退出当前登录" : "Sign out active"}
          </Button>
        </div>
      )}

      {error && <div className="text-[11px] text-destructive">{error}</div>}
    </div>
  )
}
