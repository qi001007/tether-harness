"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ExternalLink, RefreshCw, X } from "lucide-react"
import { useLocale } from "next-intl"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { requestTetherAgentAccounts } from "@/lib/tether-agent-accounts"
import { cn, randomUUID } from "@/lib/utils"

type QoderStatus = {
  installed: boolean
  logged_in: boolean
  region: "cn" | "international"
  version?: string
  error?: string
}

type QoderAttempt = {
  loginId: string
  status: "pending" | "success" | "error" | "cancelled" | "unknown"
}

function cancelAttempt(requestId: string, loginId?: string) {
  return requestTetherAgentAccounts("qoder_auth_cancel", { startRequestId: requestId, loginId }).catch(() => {})
}

export function QoderAccountPanel() {
  const zh = useLocale().startsWith("zh")
  const [status, setStatus] = useState<QoderStatus | null>(null)
  const [probing, setProbing] = useState(true)
  const [loginId, setLoginId] = useState("")
  const [starting, setStarting] = useState(false)
  const alive = useRef(false)
  const attempt = useRef<{ requestId: string; loginId?: string } | null>(null)
  const authFailure = zh ? "Qoder 授权未完成" : "Qoder authorization did not complete"

  const refresh = useCallback(async () => {
    setProbing(true)
    try {
      const result = await requestTetherAgentAccounts<QoderStatus>("qoder_auth_probe")
      if (alive.current) setStatus(result)
    } catch {
      if (alive.current) setStatus(null)
    } finally {
      if (alive.current) setProbing(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void refresh()
    return () => {
      alive.current = false
      if (attempt.current) {
        void cancelAttempt(attempt.current.requestId, attempt.current.loginId)
        attempt.current = null
      }
    }
  }, [refresh])

  useEffect(() => {
    if (!loginId) return
    let reading = false
    const timer = window.setInterval(async () => {
      if (reading || attempt.current?.loginId !== loginId) return
      reading = true
      try {
        const result = await requestTetherAgentAccounts<QoderAttempt>("qoder_auth_status", { loginId })
        if (!alive.current || attempt.current?.loginId !== loginId || result.status === "pending") return
        attempt.current = null
        setLoginId("")
        if (result.status !== "success" && result.status !== "cancelled") toast.error(authFailure)
        void refresh()
      } catch {
        // A connection interruption can recover while the target is still waiting.
      } finally {
        reading = false
      }
    }, 1500)
    return () => window.clearInterval(timer)
  }, [authFailure, loginId, refresh])

  async function start() {
    if (attempt.current) return
    const binding = { requestId: randomUUID(), loginId: "" }
    attempt.current = binding
    setStarting(true)
    try {
      const result = await requestTetherAgentAccounts<QoderAttempt>("qoder_auth_start", {
        startRequestId: binding.requestId,
      })
      if (!alive.current || attempt.current !== binding) return
      if (result.status === "pending" && result.loginId) {
        binding.loginId = result.loginId
        setLoginId(result.loginId)
      } else {
        attempt.current = null
        if (result.status !== "success" && result.status !== "cancelled") toast.error(authFailure)
        void refresh()
      }
    } catch {
      if (alive.current && attempt.current === binding) {
        attempt.current = null
        toast.error(authFailure)
      }
    } finally {
      if (alive.current && (!attempt.current || attempt.current === binding)) setStarting(false)
    }
  }

  function cancel() {
    const binding = attempt.current
    if (!binding) return
    attempt.current = null
    setStarting(false)
    setLoginId("")
    void cancelAttempt(binding.requestId, binding.loginId)
  }

  const pending = starting || !!loginId
  const accountState = pending
    ? zh ? "等待授权" : "Awaiting authorization"
    : probing
      ? zh ? "检测中…" : "Checking…"
      : !status || status.error
        ? zh ? "无法检测登录状态" : "Status unavailable"
        : !status.installed
          ? zh ? "目标未安装 Qoder" : "Qoder is unavailable on the target"
          : status.logged_in
            ? zh ? "已登录" : "Signed in"
            : zh ? "未登录" : "Signed out"

  return (
    <div className="rounded-[10px] border bg-background/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium">
          {status?.region === "cn" ? "Qoder CN" : "Qoder"}
        </span>
        <div className="flex items-center gap-1">
          <span role="status" className="text-2xs text-muted-foreground">{accountState}</span>
          <Button
            aria-label={zh ? "刷新 Qoder 登录状态" : "Refresh Qoder sign-in status"}
            className="h-6 w-6"
            disabled={probing || pending}
            onClick={() => void refresh()}
            size="icon"
            type="button"
            variant="ghost"
          >
            <RefreshCw className={cn("h-3 w-3", probing && "animate-spin")} />
          </Button>
          {pending ? (
            <Button className="h-7 gap-1 px-2 text-xs" onClick={cancel} type="button" variant="ghost">
              <X className="h-3 w-3" />
              {zh ? "取消" : "Cancel"}
            </Button>
          ) : status?.installed && !status.logged_in && !status.error ? (
            <Button className="h-7 gap-1 px-2 text-xs" onClick={() => void start()} type="button" variant="outline">
              <ExternalLink className="h-3 w-3" />
              {zh ? "网页登录" : "Sign in"}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
