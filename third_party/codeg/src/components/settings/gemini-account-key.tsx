"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { randomUUID } from "@/lib/utils"

type KeyBridge = {
  send: (request: { id: string; key: string }) => void
  onReply: (listener: (reply: { id: string; status: string }) => void) => () => void
}

export function geminiAccountKeyBridge() {
  if (typeof window !== "undefined") {
    return (window as Window & { __tetherGeminiAccountBridge?: KeyBridge }).__tetherGeminiAccountBridge
  }
}

const messages: Record<string, "saved" | "existing" | "selectMode" | "unverified" | "unavailable"> = {
  configured: "saved",
  gemini_key_exists: "existing",
  gemini_select_key_mode: "selectMode",
  gemini_key_unverified: "unverified",
  gemini_profile_unavailable: "unavailable",
}

export function GeminiAccountKey() {
  const t = useTranslations("AcpAgentSettings.gemini.targetKey")
  const input = useRef<HTMLInputElement>(null)
  const request = useRef<{ id: string; timer: number }>(null)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<keyof typeof messages | "invalid">("")

  useEffect(() => {
    const dispose = geminiAccountKeyBridge()?.onReply((reply) => {
      if (request.current?.id !== reply.id) return
      window.clearTimeout(request.current.timer)
      request.current = null
      setPending(false)
      setMessage(Object.prototype.hasOwnProperty.call(messages, reply.status) ? reply.status : "gemini_profile_unavailable")
    })
    return () => {
      dispose?.()
      if (request.current) window.clearTimeout(request.current.timer)
    }
  }, [])

  function save() {
    const bridge = geminiAccountKeyBridge()
    if (!input.current || !bridge || request.current) return
    const key = input.current.value.trim()
    if (!/^[A-Za-z0-9_-]{20,512}$/.test(key)) {
      setMessage("invalid")
      return
    }
    input.current.value = ""
    const id = randomUUID()
    setPending(true)
    setMessage("")
    request.current = {
      id,
      timer: window.setTimeout(() => {
        request.current = null
        setPending(false)
        setMessage("gemini_profile_unavailable")
      }, 12000),
    }
    bridge.send({ id, key })
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor="gemini-target-key" className="text-2xs text-muted-foreground">
        GEMINI_API_KEY
      </label>
      <div className="flex items-center gap-2">
        <Input
          ref={input}
          id="gemini-target-key"
          type="password"
          autoComplete="off"
          maxLength={512}
          disabled={pending}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              save()
            }
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={save}>
          {t(pending ? "verifying" : "verifySave")}
        </Button>
      </div>
      {message && (
        <p role="status" className="text-2xs text-muted-foreground">
          {t(message === "invalid" ? "invalid" : messages[message])}
        </p>
      )}
    </div>
  )
}
