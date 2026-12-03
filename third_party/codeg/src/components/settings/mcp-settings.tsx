"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Check,
  Globe,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useImeGuard } from "@/hooks/use-ime-guard"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { BrowserLink } from "@/components/ui/browser-link"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  mcpGetMarketplaceServerDetail,
  mcpInstallFromMarketplace,
  mcpListMarketplaces,
  mcpRemoveServer,
  mcpScanLocal,
  mcpSearchMarketplace,
  mcpUpsertLocalServer,
} from "@/lib/api"
import { toLocalizedErrorMessage } from "@/lib/app-error"
import { normalizeMcpType } from "@/lib/mcp-types"
import { McpBrandIcon } from "@/components/icons/mcp-brand-icon"
import { cn } from "@/lib/utils"
import type {
  LocalMcpServer,
  LocalMcpSourceWarning,
  McpAppType,
  McpMarketplaceItem,
  McpMarketplaceInstallOption,
  McpMarketplaceProvider,
  McpMarketplaceServerDetail,
} from "@/lib/types"

type LeftTab = "local" | "market"

type Selection =
  | { kind: "local"; id: string }
  | { kind: "market"; id: string }
  | { kind: "draft" }
  | null

const DEFAULT_DRAFT_SPEC = JSON.stringify(
  {
    type: "stdio",
    command: "",
    args: [],
  },
  null,
  2
)

/**
 * Servers worth offering by name rather than making someone find.
 *
 * One, and the reason for it is not convenience: the registry carries
 * lookalikes of `chrome-devtools-mcp` under the same name and description with
 * a different owner, and a person adding a browser tool by hand is exactly the
 * person who cannot tell them apart. This fills the draft with the official
 * package. It does not install it — the spec stays in front of the user, who
 * still chooses which agents get it — and the note beside it says what the
 * thing is and, just as much, what it is not.
 */
export const SUGGESTED_SERVERS = [
  {
    key: "chromeDevtools",
    id: "chrome-devtools",
    label: "Chrome DevTools",
    note: "local.suggestedChromeNote",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest"],
    },
  },
] as const

type McpTranslator = (
  key: string,
  values?: Record<string, string | number>
) => string

const APP_OPTIONS: { value: McpAppType; label: string }[] = [
  { value: "claude_code", label: "Claude Code" },
  { value: "codex", label: "Codex CLI" },
  { value: "gemini", label: "Gemini CLI" },
  // OpenClaw 不接受 ACP 线缆上的 MCP 服务器条目（后端 registry.rs supports_mcp=false
  // 会让其 mcpServers 恒为空 []，否则带条目时 OpenClaw 会在建会话阶段报错），按产品
  // 决策不作为可分配目标。McpAppType 仍保留 "open_claw" 以兼容回读存量配置，
  // saveLocalServer 也会保留既有 open_claw 分配（不静默清除）。
  { value: "open_code", label: "OpenCode" },
  { value: "cline", label: "Cline" },
  { value: "hermes", label: "Hermes Agent" },
  { value: "code_buddy", label: "CodeBuddy" },
  { value: "kimi_code", label: "Kimi Code" },
  { value: "minimax_code", label: "MiniMax Code" },
  { value: "grok", label: "Grok" },
  { value: "cursor", label: "Cursor" },
  { value: "deepseek", label: "DeepSeek Harness" },
  { value: "qoder", label: "Qoder" },
  { value: "antigravity", label: "Google Antigravity" },
  { value: "kiro", label: "Kiro CLI" },
  { value: "zcode", label: "ZCode" },
  { value: "trae", label: "TRAE CLI" },
  { value: "command_code", label: "Command Code" },
  // pi 同理不作为可分配目标：读写的 ~/.pi/agent/mcp.json 属于第三方 pi 扩展，
  // pi 自身没有 MCP，pi-acp 也不转发线缆上的 mcpServers。给没装该扩展的用户
  // 写这个文件只会造出一个没人读的配置。存量 "pi" 条目照样能改能删——
  // saveLocalServer 会保留既有分配，后端 ALL_MCP_APPS 也包含 Pi。
]

// The backend SCANS more agents than it lets you assign to: OpenClaw and pi are
// read back so existing entries survive (see each one's note in APP_OPTIONS),
// but neither is an assignable target in any of the three checkbox grids. A
// scan warning can still name them, so they need a label.
const SCAN_ONLY_APP_LABELS: Partial<Record<McpAppType, string>> = {
  open_claw: "OpenClaw",
  pi: "pi",
}

function appLabel(app: McpAppType): string {
  return (
    APP_OPTIONS.find((option) => option.value === app)?.label ??
    SCAN_ONLY_APP_LABELS[app] ??
    app
  )
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function readString(spec: Record<string, unknown>, key: string): string | null {
  const raw = spec[key]
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed ? trimmed : null
}

export function specSummary(
  spec: Record<string, unknown>,
  t: McpTranslator
): string {
  const safeSpec = redactMcpSpecForDisplay(spec)
  const redacted = isObject(safeSpec) ? safeSpec : spec
  const typ = readString(redacted, "type") ?? "stdio"

  if (typ === "stdio") {
    const command = readString(redacted, "command") ?? t("summary.missingCommand")
    const rawArgs = redacted.args
    const args = Array.isArray(rawArgs)
      ? rawArgs
          .map((item) => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean)
      : []
    return args.length > 0 ? `${command} ${args.join(" ")}` : command
  }

  const url = readString(redacted, "url") ?? t("summary.missingUrl")
  return `${typ}: ${url}`
}

function protocolBadgeLabel(protocol: string, t: McpTranslator): string {
  const canonical = normalizeMcpType(protocol)
  if (canonical === "stdio") return t("protocol.stdio")
  if (canonical === "sse") return "SSE"
  if (canonical === "http") return "HTTP"
  return protocol
}

function defaultParamDraft(
  option: McpMarketplaceInstallOption | null
): Record<string, string> {
  if (!option) return {}
  const draft: Record<string, string> = {}
  for (const field of option.parameters) {
    if (field.default_value === null || field.default_value === undefined)
      continue
    if (typeof field.default_value === "string") {
      draft[field.key] = field.default_value
      continue
    }
    if (
      typeof field.default_value === "number" ||
      typeof field.default_value === "boolean"
    ) {
      draft[field.key] = String(field.default_value)
      continue
    }
    draft[field.key] = JSON.stringify(field.default_value)
  }
  return draft
}

function parseParameterValues(
  option: McpMarketplaceInstallOption | null,
  draft: Record<string, string>,
  t: McpTranslator
): { values: Record<string, unknown>; error: string | null } {
  if (!option) return { values: {}, error: t("errors.selectInstallProtocol") }

  const values: Record<string, unknown> = {}
  for (const field of option.parameters) {
    const raw = (draft[field.key] ?? "").trim()

    if (!raw) {
      if (field.required && field.default_value == null) {
        return {
          values: {},
          error: t("errors.fieldRequired", { field: field.label }),
        }
      }
      continue
    }

    if (field.kind === "boolean") {
      if (raw !== "true" && raw !== "false") {
        return {
          values: {},
          error: t("errors.fieldNeedsBoolean", { field: field.label }),
        }
      }
      values[field.key] = raw === "true"
      continue
    }

    if (field.kind === "number") {
      const next = Number(raw)
      if (!Number.isFinite(next)) {
        return {
          values: {},
          error: t("errors.fieldNeedsNumber", { field: field.label }),
        }
      }
      values[field.key] = next
      continue
    }

    if (field.kind === "integer") {
      const next = Number(raw)
      if (!Number.isInteger(next)) {
        return {
          values: {},
          error: t("errors.fieldNeedsInteger", { field: field.label }),
        }
      }
      values[field.key] = next
      continue
    }

    if (field.kind === "json") {
      try {
        values[field.key] = JSON.parse(raw)
      } catch (err) {
        const message = toLocalizedErrorMessage(err, t)
        return {
          values: {},
          error: t("errors.fieldInvalidJson", {
            field: field.label,
            message,
          }),
        }
      }
      continue
    }

    if (field.enum_values.length > 0 && !field.enum_values.includes(raw)) {
      return {
        values: {},
        error: t("errors.fieldOutOfRange", { field: field.label }),
      }
    }

    values[field.key] = raw
  }

  return { values, error: null }
}

function normalizeApps(apps: McpAppType[]): McpAppType[] {
  return [...new Set(apps)]
}

function appsToDraft(apps: McpAppType[]): Record<McpAppType, boolean> {
  const appSet = new Set(apps)
  return {
    claude_code: appSet.has("claude_code"),
    codex: appSet.has("codex"),
    gemini: appSet.has("gemini"),
    open_claw: appSet.has("open_claw"),
    open_code: appSet.has("open_code"),
    cline: appSet.has("cline"),
    hermes: appSet.has("hermes"),
    code_buddy: appSet.has("code_buddy"),
    kimi_code: appSet.has("kimi_code"),
    minimax_code: appSet.has("minimax_code"),
    grok: appSet.has("grok"),
    cursor: appSet.has("cursor"),
    deepseek: appSet.has("deepseek"),
    qoder: appSet.has("qoder"),
    antigravity: appSet.has("antigravity"),
    kiro: appSet.has("kiro"),
    zcode: appSet.has("zcode"),
    trae: appSet.has("trae"),
    command_code: appSet.has("command_code"),
    pi: appSet.has("pi"),
  }
}

function selectedAppsFromDraft(
  draft: Record<McpAppType, boolean>
): McpAppType[] {
  return APP_OPTIONS.filter((item) => draft[item.value]).map(
    (item) => item.value
  )
}

function detectEnvOnRemote(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return false
  }
  if (!isObject(parsed)) return false

  const rawType = typeof parsed.type === "string" ? parsed.type : ""
  const canonical = normalizeMcpType(rawType)
  if (canonical !== "http" && canonical !== "sse") return false

  const env = parsed.env
  if (!isObject(env)) return false
  return Object.keys(env).length > 0
}

const MCP_SECRET_PLACEHOLDER = "••••••••"
const SENSITIVE_KEY_RE =
  /secret|token|password|passwd|api[_-]?key|apikey|access[_-]?key|auth|credential|private[_-]?key/i
const SECRET_VALUE_RE =
  /^(?:Bearer\s+\S+|Basic\s+\S+|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{8,})/i
const URL_SECRET_PARAM_RE =
  /^(?:secret|token|password|passwd|api[_-]?key|apikey|access[_-]?token|access[_-]?key|auth|credential|session|sig|signature|key)$/i
const CLI_FLAG_INLINE_RE =
  /^(--?(?:[a-z0-9-]*?(?:secret|token|password|passwd|api[_-]?key|apikey|auth|credential|key)))=([\s\S]+)$/i
const CLI_FLAG_NAME_RE =
  /^--?(?:[a-z0-9-]*?(?:secret|token|password|passwd|api[_-]?key|apikey|auth|credential|key))$/i

function splitUrlHeadQueryHash(raw: string): [string, string, string] {
  const hashIdx = raw.indexOf("#")
  const headAndQuery = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : ""
  const qIdx = headAndQuery.indexOf("?")
  if (qIdx < 0) return [headAndQuery, "", hash]
  return [headAndQuery.slice(0, qIdx + 1), headAndQuery.slice(qIdx + 1), hash]
}

function redactUrlString(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return raw
  const [head, query, hash] = splitUrlHeadQueryHash(trimmed)
  const safeHead = head.replace(
    /^(https?:\/\/|wss?:\/\/)([^/@\s]+):([^/@\s]+)@/i,
    (_full: string, proto: string, user: string) =>
      `${proto}${user}:${MCP_SECRET_PLACEHOLDER}@`
  )
  if (!query) return `${safeHead}${hash}`
  const safeQuery = query
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=")
      if (eq <= 0) return part
      const name = part.slice(0, eq)
      const val = part.slice(eq + 1)
      if (URL_SECRET_PARAM_RE.test(name) && val !== "") {
        return `${name}=${MCP_SECRET_PLACEHOLDER}`
      }
      return part
    })
    .join("&")
  return `${safeHead}${safeQuery}${hash}`
}

function restoreUrlSecrets(edited: string, original: string): string {
  if (urlOriginPathKey(edited) !== urlOriginPathKey(original)) {
    return edited
  }
  const [editHead, editQuery, editHash] = splitUrlHeadQueryHash(edited)
  const origAuth = original
    .trim()
    .match(/^(?:https?:\/\/|wss?:\/\/)([^/@\s]+):([^/@\s]+)@/i)
  let restoredHead = editHead
  if (origAuth) {
    const originalPass = origAuth[2]
    restoredHead = editHead.replace(
      new RegExp(
        `^(https?:\\/\\/|wss?:\\/\\/)([^/@\\s]+):${MCP_SECRET_PLACEHOLDER}@`,
        "i"
      ),
      (_full: string, proto: string, user: string) =>
        `${proto}${user}:${originalPass}@`
    )
  }
  const origParams = new Map<string, string[]>()
  const [, origQuery] = splitUrlHeadQueryHash(original)
  if (origQuery) {
    for (const part of origQuery.split("&")) {
      const eq = part.indexOf("=")
      if (eq > 0) {
        const key = part.slice(0, eq)
        const val = part.slice(eq + 1)
        const list = origParams.get(key)
        if (list) list.push(val)
        else origParams.set(key, [val])
      }
    }
  }
  if (!editQuery) return `${restoredHead}${editHash}`
  const restoredQuery = editQuery
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=")
      if (eq <= 0) return part
      const name = part.slice(0, eq)
      const val = part.slice(eq + 1)
      const queue = origParams.get(name)
      const origVal = queue && queue.length > 0 ? queue.shift() : undefined
      if (val === MCP_SECRET_PLACEHOLDER && origVal !== undefined) {
        return `${name}=${origVal}`
      }
      return part
    })
    .join("&")
  return `${restoredHead}${restoredQuery}${editHash}`
}

function urlOriginPathKey(raw: string): string {
  const [head] = splitUrlHeadQueryHash(raw.trim())
  return head.replace(/^((?:https?|wss?):\/\/[^/@\s]+):([^/@\s]+)@/i, "$1@").replace(/\?$/, "")
}

function restoreCliArgs(editedArgs: unknown[], originalArgs: unknown[]): unknown[] {
  const flagValueQueues = new Map<string, string[]>()
  const inlineFlagQueues = new Map<string, string[]>()
  const urlQueuesByExactMask = new Map<string, string[]>()
  const standaloneSecrets: string[] = []

  let expectFlagName: string | null = null
  for (const item of originalArgs) {
    if (typeof item !== "string") {
      expectFlagName = null
      continue
    }
    const trimmed = item.trim()
    if (expectFlagName) {
      if (trimmed) {
        const q = flagValueQueues.get(expectFlagName)
        if (q) q.push(item)
        else flagValueQueues.set(expectFlagName, [item])
      }
      expectFlagName = null
      continue
    }
    if (CLI_FLAG_NAME_RE.test(trimmed)) {
      expectFlagName = trimmed
      continue
    }
    const inline = trimmed.match(CLI_FLAG_INLINE_RE)
    if (inline) {
      const q = inlineFlagQueues.get(inline[1])
      if (q) q.push(item)
      else inlineFlagQueues.set(inline[1], [item])
      continue
    }
    if (/^(https?|wss?):\/\//i.test(trimmed)) {
      const masked = redactUrlString(trimmed)
      const q = urlQueuesByExactMask.get(masked)
      if (q) q.push(item)
      else urlQueuesByExactMask.set(masked, [item])
      continue
    }
    if (SECRET_VALUE_RE.test(trimmed)) {
      standaloneSecrets.push(item)
    }
  }

  let pendingFlag: string | null = null
  return editedArgs.map((item, idx) => {
    if (typeof item !== "string") {
      pendingFlag = null
      return restoreRedactedMcpSpec(item, originalArgs[idx], "args")
    }
    const trimmed = item.trim()
    if (pendingFlag) {
      const flagName = pendingFlag
      pendingFlag = null
      const q = flagValueQueues.get(flagName)
      const origVal = q && q.length > 0 ? q.shift() : undefined
      if (trimmed === MCP_SECRET_PLACEHOLDER && origVal !== undefined) {
        return origVal
      }
      return item
    }
    if (CLI_FLAG_NAME_RE.test(trimmed)) {
      pendingFlag = trimmed
      return item
    }
    const inline = trimmed.match(CLI_FLAG_INLINE_RE)
    if (inline) {
      const q = inlineFlagQueues.get(inline[1])
      const origVal = q && q.length > 0 ? q.shift() : undefined
      if (inline[2] === MCP_SECRET_PLACEHOLDER && origVal !== undefined) {
        return origVal
      }
      return item
    }
    if (/^(https?|wss?):\/\//i.test(trimmed)) {
      const q = urlQueuesByExactMask.get(redactUrlString(trimmed))
      const matchedOrig = q && q.length > 0 ? q.shift() : undefined
      if (trimmed.includes(MCP_SECRET_PLACEHOLDER) && matchedOrig !== undefined) {
        return restoreUrlSecrets(item, matchedOrig)
      }
      return item
    }
    if (trimmed === MCP_SECRET_PLACEHOLDER && standaloneSecrets.length > 0) {
      return standaloneSecrets.shift()!
    }
    return item
  })
}

function redactArgString(raw: string): string {
  const trimmed = raw.trim()
  const inline = trimmed.match(CLI_FLAG_INLINE_RE)
  if (inline) {
    return `${inline[1]}=${MCP_SECRET_PLACEHOLDER}`
  }
  if (/^(https?|wss?):\/\//i.test(trimmed)) {
    return redactUrlString(raw)
  }
  if (SECRET_VALUE_RE.test(trimmed)) {
    return MCP_SECRET_PLACEHOLDER
  }
  return raw
}

function redactCliArgs(args: unknown[]): unknown[] {
  const out: unknown[] = []
  let maskNext = false
  for (const item of args) {
    if (maskNext && typeof item === "string") {
      out.push(item.trim() ? MCP_SECRET_PLACEHOLDER : item)
      maskNext = false
      continue
    }
    maskNext = false
    if (typeof item === "string") {
      if (CLI_FLAG_NAME_RE.test(item.trim())) {
        out.push(item)
        maskNext = true
        continue
      }
      out.push(redactArgString(item))
    } else {
      out.push(redactMcpSpecForDisplay(item, "args", false))
    }
  }
  return out
}

/** Mask sensitive env, header, URL query/auth, and CLI arg credentials before display. */
export function redactMcpSpecForDisplay(
  value: unknown,
  parentKey = "",
  inSecretContainer = false
): unknown {
  if (typeof value === "string") {
    if (
      (inSecretContainer || SENSITIVE_KEY_RE.test(parentKey)) &&
      value.trim() !== ""
    ) {
      return MCP_SECRET_PLACEHOLDER
    }
    if (parentKey === "url" || /^(https?|wss?):\/\//i.test(value.trim())) {
      return redactUrlString(value)
    }
    if (SECRET_VALUE_RE.test(value.trim())) {
      return MCP_SECRET_PLACEHOLDER
    }
    return value
  }
  if (Array.isArray(value)) {
    if (parentKey === "args") {
      return redactCliArgs(value)
    }
    return value.map((item) => redactMcpSpecForDisplay(item, parentKey, false))
  }
  if (isObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const nextSecretContainer =
        inSecretContainer || k === "env" || k === "headers"
      out[k] = redactMcpSpecForDisplay(v, k, nextSecretContainer)
    }
    return out
  }
  return value
}

/** Restore untouched masked secret placeholders from the original spec on save. */
export function restoreRedactedMcpSpec(
  edited: unknown,
  original: unknown,
  parentKey = ""
): unknown {
  if (edited === MCP_SECRET_PLACEHOLDER && typeof original === "string") {
    return original
  }
  if (
    typeof edited === "string" &&
    edited.includes(MCP_SECRET_PLACEHOLDER) &&
    typeof original === "string"
  ) {
    if (/^(https?|wss?):\/\//i.test(original.trim()) || parentKey === "url") {
      return restoreUrlSecrets(edited, original)
    }
    if (parentKey === "args" && redactArgString(original) === edited) {
      return original
    }
  }
  if (Array.isArray(edited) && Array.isArray(original)) {
    if (parentKey === "args") {
      return restoreCliArgs(edited, original)
    }
    return edited.map((item, idx) =>
      restoreRedactedMcpSpec(item, original[idx], parentKey)
    )
  }
  if (isObject(edited) && isObject(original)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(edited)) {
      out[k] = restoreRedactedMcpSpec(v, original[k], k)
    }
    return out
  }
  return edited
}

/**
 * Whether the spec text is an SSE server — `type: "sse"`, or OpenCode's own
 * `type: "remote"` with `transport: "sse"`, which is how the backend reads it.
 * OpenCode 2 has no SSE client, so such a server never reaches OpenCode.
 */
export function detectSseSpec(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return false
  }
  if (!isObject(parsed)) return false
  const canonical = normalizeMcpType(
    typeof parsed.type === "string" ? parsed.type : ""
  )
  return (
    canonical === "sse" ||
    (canonical === "remote" && parsed.transport === "sse")
  )
}

function parseJsonObject(
  text: string,
  name: string,
  t: McpTranslator
): Record<string, unknown> {
  const trimmed = text.trim()
  if (!trimmed) {
    throw new Error(t("errors.jsonEmpty", { name }))
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (err) {
    const message = toLocalizedErrorMessage(err, t)
    throw new Error(t("errors.jsonInvalid", { name, message }))
  }

  if (!isObject(parsed)) {
    throw new Error(t("errors.jsonMustBeObject", { name }))
  }

  return parsed
}

function McpAppCheckPill({
  label,
  checked,
  onCheckedChange,
  fullWidth = false,
}: {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  fullWidth?: boolean
}) {
  return (
    <label
      className={cn(
        "inline-flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-xs select-none transition-colors",
        checked
          ? "bg-primary/10 text-foreground font-medium"
          : "bg-muted/65 text-muted-foreground hover:bg-muted hover:text-foreground",
        fullWidth ? "w-full py-1.5 text-sm" : ""
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onCheckedChange(event.target.checked)}
        className="sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "grid size-3.5 shrink-0 place-items-center rounded-[4px] transition-colors",
          checked
            ? "bg-primary text-primary-foreground"
            : "bg-background/90 ring-1 ring-border/70"
        )}
      >
        {checked ? <Check className="size-2.5 stroke-[2.5]" /> : null}
      </span>
      <span className="truncate">{label}</span>
    </label>
  )
}

function McpServerIcon({
  iconUrl,
  name,
  serverId,
}: {
  iconUrl: string | null | undefined
  name: string
  serverId?: string
}) {
  const normalizedUrl = iconUrl?.trim() || null
  // Track loaded/failed URL by value so switching servers resets cleanly.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const failed = Boolean(normalizedUrl) && failedUrl === normalizedUrl
  const loaded = Boolean(normalizedUrl) && loadedUrl === normalizedUrl && !failed

  return (
    <div className="relative h-full w-full">
      {!loaded && <McpBrandIcon name={name} serverId={serverId} />}
      {normalizedUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={normalizedUrl}
          alt={name}
          referrerPolicy="no-referrer"
          className={cn(
            "absolute inset-0 h-full w-full object-contain transition-opacity duration-150",
            loaded ? "opacity-100" : "opacity-0"
          )}
          onLoad={(event) => {
            const img = event.currentTarget
            if (img.naturalWidth > 1 && img.naturalHeight > 1) {
              setLoadedUrl(normalizedUrl)
            } else {
              setFailedUrl(normalizedUrl)
            }
          }}
          onError={() => setFailedUrl(normalizedUrl)}
        />
      ) : null}
    </div>
  )
}

export function McpSettings({ loadingFallback }: { loadingFallback?: ReactNode } = {}) {
  const t = useTranslations("McpSettings")
  const ime = useImeGuard()
  const mcpT = useMemo(() => t as unknown as McpTranslator, [t])
  const [loading, setLoading] = useState(true)
  const [loadingError, setLoadingError] = useState<string | null>(null)

  const [leftTab, setLeftTab] = useState<LeftTab>("local")
  const [selection, setSelection] = useState<Selection>(null)

  const [installedServers, setInstalledServers] = useState<LocalMcpServer[]>([])
  const [sourceWarnings, setSourceWarnings] = useState<LocalMcpSourceWarning[]>(
    []
  )
  const [localFilter, setLocalFilter] = useState("")

  const [providers, setProviders] = useState<McpMarketplaceProvider[]>([])
  const [marketProvidersError, setMarketProvidersError] = useState<
    string | null
  >(null)
  const [marketProvidersLoading, setMarketProvidersLoading] = useState(false)
  const [selectedProvider, setSelectedProvider] = useState("")
  const [marketQuery, setMarketQuery] = useState("")
  const marketQueryRef = useRef("")
  const marketRequest = useRef(0)
  const marketToastId = useId()
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<McpMarketplaceItem[]>([])

  const [marketDetail, setMarketDetail] =
    useState<McpMarketplaceServerDetail | null>(null)
  const [marketDetailLoading, setMarketDetailLoading] = useState(false)
  const [marketDetailError, setMarketDetailError] = useState<string | null>(
    null
  )
  const [marketSpecText, setMarketSpecText] = useState("")
  const [marketSpecDirty, setMarketSpecDirty] = useState(false)
  const [selectedInstallOptionId, setSelectedInstallOptionId] = useState("")
  const [installParamDraft, setInstallParamDraft] = useState<
    Record<string, string>
  >({})

  const [localSpecText, setLocalSpecText] = useState("")
  const [localAppsDraft, setLocalAppsDraft] = useState<
    Record<McpAppType, boolean>
  >(appsToDraft([]))

  const [installDialogOpen, setInstallDialogOpen] = useState(false)
  const [installAppsDraft, setInstallAppsDraft] = useState<
    Record<McpAppType, boolean>
  >(appsToDraft(APP_OPTIONS.map((x) => x.value)))

  const [draftServerId, setDraftServerId] = useState("")
  const [draftSpecText, setDraftSpecText] = useState(DEFAULT_DRAFT_SPEC)
  const [draftAppsDraft, setDraftAppsDraft] = useState<
    Record<McpAppType, boolean>
  >(appsToDraft(APP_OPTIONS.map((x) => x.value)))

  const [runningAction, setRunningAction] = useState<string | null>(null)
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)

  const selectedLocal = useMemo(() => {
    if (selection?.kind !== "local") return null
    return installedServers.find((item) => item.id === selection.id) ?? null
  }, [installedServers, selection])

  const selectedMarketItem = useMemo(() => {
    if (selection?.kind !== "market") return null
    return searchResults.find((item) => item.server_id === selection.id) ?? null
  }, [searchResults, selection])

  const selectedInstallOption = useMemo(() => {
    if (!marketDetail) return null
    return (
      marketDetail.install_options.find(
        (item) => item.id === selectedInstallOptionId
      ) ??
      marketDetail.install_options[0] ??
      null
    )
  }, [marketDetail, selectedInstallOptionId])

  const draftEnvOnRemote = useMemo(
    () => detectEnvOnRemote(draftSpecText),
    [draftSpecText]
  )
  const localEnvOnRemote = useMemo(
    () => detectEnvOnRemote(localSpecText),
    [localSpecText]
  )
  // OpenCode 2 cannot run SSE servers, and the backend leaves OpenCode out of
  // such a save (or refuses it when OpenCode is the only agent picked), so say
  // so where the choice is made.
  const draftOpencodeSse = useMemo(
    () => draftAppsDraft.open_code && detectSseSpec(draftSpecText),
    [draftAppsDraft.open_code, draftSpecText]
  )
  const localOpencodeSse = useMemo(
    () => localAppsDraft.open_code && detectSseSpec(localSpecText),
    [localAppsDraft.open_code, localSpecText]
  )
  const installOpencodeSse = useMemo(() => {
    if (!installAppsDraft.open_code) return false
    if (marketSpecDirty) return detectSseSpec(marketSpecText)
    return normalizeMcpType(selectedInstallOption?.protocol ?? "") === "sse"
  }, [
    installAppsDraft.open_code,
    marketSpecDirty,
    marketSpecText,
    selectedInstallOption,
  ])

  // A scan that could not read every agent is fine to LIST from but not to
  // reassign from: the app checkboxes it seeds drive removals, so an agent
  // missing only because its file was unreadable would be stripped. The
  // backend refuses such a save; the UI blocks composing one, which also stops
  // the draft outliving the repair (fix the file, hit Refresh, then edit).
  const scanDegraded = sourceWarnings.length > 0

  const filteredLocalServers = useMemo(() => {
    const q = localFilter.trim().toLowerCase()
    if (!q) return installedServers
    return installedServers.filter((item) => {
      if (item.id.toLowerCase().includes(q)) return true
      const spec = isObject(item.spec) ? item.spec : {}
      return specSummary(spec, mcpT).toLowerCase().includes(q)
    })
  }, [installedServers, localFilter, mcpT])

  const refreshLocalServers = useCallback(async () => {
    const scan = await mcpScanLocal()
    setInstalledServers(scan.servers)
    setSourceWarnings(scan.warnings)
    setLoadingError(null)
    return scan.servers
  }, [])

  const applyMarketProviders = useCallback(
    (marketProviders: McpMarketplaceProvider[]) => {
      setProviders(marketProviders)
      setMarketProvidersError(null)
      setSelectedProvider(
        (current) => marketProviders.some((provider) => provider.id === current)
          ? current : marketProviders[0]?.id || "official_registry"
      )
    },
    []
  )

  const loadMarketProvidersRef = useRef<() => Promise<void>>(async () => {})

  const reportMarketProvidersError = useCallback(
    (err: unknown) => {
      const message = toLocalizedErrorMessage(err, mcpT)
      setMarketProvidersError(message)
      toast.error(t("market.searchFailed", { message }), {
        id: marketToastId,
        action: {
          label: t("market.retry"),
          onClick: () => void loadMarketProvidersRef.current(),
        },
      })
    },
    [marketToastId, mcpT, t]
  )

  const loadMarketProviders = useCallback(async () => {
    setMarketProvidersLoading(true)
    try {
      const marketProviders = await mcpListMarketplaces()
      applyMarketProviders(marketProviders)
    } catch (err) {
      reportMarketProvidersError(err)
    } finally {
      setMarketProvidersLoading(false)
    }
  }, [applyMarketProviders, reportMarketProvidersError])

  useEffect(() => {
    loadMarketProvidersRef.current = loadMarketProviders
  }, [loadMarketProviders])

  const loadInitial = useCallback(async (isCurrent: () => boolean) => {
    setLoading(true)
    setLoadingError(null)
    setMarketProvidersError(null)

    // The local scan and the provider list are independent surfaces: a failure
    // in one must not discard a success in the other.
    try {
      const [scanResult, marketResult] = await Promise.allSettled([
        mcpScanLocal(),
        mcpListMarketplaces(),
      ])

      if (!isCurrent()) return
      if (scanResult.status === "fulfilled") {
        const scan = scanResult.value
        setInstalledServers(scan.servers)
        setSourceWarnings(scan.warnings)
        if (scan.servers[0]) {
          setSelection({ kind: "local", id: scan.servers[0].id })
        }
      } else {
        setLoadingError(toLocalizedErrorMessage(scanResult.reason, mcpT))
      }

      if (marketResult.status === "fulfilled") {
        applyMarketProviders(marketResult.value)
      } else {
        reportMarketProvidersError(marketResult.reason)
      }
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [applyMarketProviders, mcpT, reportMarketProvidersError])

  useEffect(() => {
    let current = true
    loadInitial(() => current).catch((err) => {
      if (current) console.error("[Settings] load MCP settings failed:", err)
    })
    return () => { current = false }
  }, [loadInitial])

  useEffect(() => {
    if (!selectedLocal) return
    const nextSpec = JSON.stringify(
      redactMcpSpecForDisplay(selectedLocal.spec),
      null,
      2
    )
    setLocalSpecText(nextSpec)
    setLocalAppsDraft(appsToDraft(selectedLocal.apps))
  }, [selectedLocal])

  useEffect(() => {
    if (selection?.kind !== "market" || !selectedMarketItem) {
      setMarketDetail(null)
      setMarketDetailError(null)
      setMarketSpecText("")
      setMarketSpecDirty(false)
      setSelectedInstallOptionId("")
      setInstallParamDraft({})
      return
    }

    setMarketDetailLoading(true)
    setMarketDetailError(null)

    mcpGetMarketplaceServerDetail({
      providerId: selectedMarketItem.provider_id,
      serverId: selectedMarketItem.server_id,
    })
      .then((detail) => {
        setMarketDetail(detail)
        const defaultOption =
          detail.install_options.find(
            (item) => item.id === detail.default_option_id
          ) ??
          detail.install_options[0] ??
          null
        setSelectedInstallOptionId(defaultOption?.id ?? "")
        setInstallParamDraft(defaultParamDraft(defaultOption))
        setMarketSpecText(
          JSON.stringify(defaultOption?.spec ?? detail.spec, null, 2)
        )
        setMarketSpecDirty(false)
      })
      .catch((err) => {
        const message = toLocalizedErrorMessage(err, mcpT)
        setMarketDetailError(message)
        setMarketDetail(null)
        setMarketSpecText("")
        setMarketSpecDirty(false)
        setSelectedInstallOptionId("")
        setInstallParamDraft({})
      })
      .finally(() => {
        setMarketDetailLoading(false)
      })
  }, [selection, selectedMarketItem, mcpT])

  const executeSearch = useCallback(
    async ({
      providerId,
      query,
    }: {
      providerId: string
      query: string | null
    }): Promise<void> => {
      if (!providerId) return

      const request = ++marketRequest.current
      setSearching(true)
      toast.dismiss(marketToastId)

      try {
        const results = await mcpSearchMarketplace({
          providerId,
          query: query?.trim() || null,
          limit: 30,
        })
        if (request !== marketRequest.current) return
        setSearchResults(results)

        if (results[0]) {
          setSelection((current) => {
            if (current?.kind === "market") {
              const hit = results.some((item) => item.server_id === current.id)
              if (hit) return current
            }
            return { kind: "market", id: results[0].server_id }
          })
        }
      } catch (err) {
        if (request !== marketRequest.current) return
        const message = toLocalizedErrorMessage(err, mcpT)
        toast.error(t("market.searchFailed", { message }), {
          id: marketToastId,
          action: {
            label: t("market.retry"),
            onClick: () => void executeSearch({ providerId, query }),
          },
        })
      } finally {
        if (request === marketRequest.current) setSearching(false)
      }
    },
    [marketToastId, mcpT, t]
  )

  useEffect(() => {
    marketQueryRef.current = marketQuery
  }, [marketQuery])

  const marketProvidersReady = Boolean(selectedProvider) && !marketProvidersError

  useEffect(() => {
    if (leftTab !== "market" || !marketProvidersReady) {
      setSearching(false)
      return
    }
    executeSearch({
      providerId: selectedProvider,
      query: marketQueryRef.current,
    }).catch((err) => {
      console.error("[Settings] auto search MCP marketplace failed:", err)
    })
    return () => {
      marketRequest.current += 1
    }
  }, [executeSearch, leftTab, marketProvidersReady, selectedProvider])

  const searchMarket = () =>
    void executeSearch({ providerId: selectedProvider, query: marketQuery })

  const uninstallServer = useCallback(
    async (serverId: string) => {
      const action = `uninstall:${serverId}`
      setRunningAction(action)

      try {
        await mcpRemoveServer(serverId)
        const next = await refreshLocalServers()
        toast.success(t("toasts.uninstalled"))

        setSelection((current) => {
          if (current?.kind !== "local" || current.id !== serverId)
            return current
          if (next[0]) return { kind: "local", id: next[0].id }
          return null
        })
      } catch (err) {
        const message = toLocalizedErrorMessage(err, mcpT)
        toast.error(t("toasts.uninstallFailed", { message }))
      } finally {
        setRunningAction(null)
      }
    },
    [refreshLocalServers, t, mcpT]
  )

  const saveLocalServer = useCallback(async () => {
    if (!selectedLocal) return

    let parsedSpec: Record<string, unknown>
    try {
      parsedSpec = parseJsonObject(
        localSpecText,
        t("jsonNames.localConfig"),
        mcpT
      )
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(message)
      return
    }

    // Apps the user can see and toggle in the UI.
    const visibleApps = selectedAppsFromDraft(localAppsDraft)
    // Carry forward assignments for agents not offered in the UI (OpenClaw,
    // which no longer accepts MCP over the ACP wire, and pi, whose config
    // belongs to a third-party extension). We never add these, but must not
    // silently strip such an assignment from a server the user is editing —
    // the backend save means "these agents and no others", so dropping one
    // here DELETES that agent's on-disk entry, and it could also wedge an
    // OpenClaw- or pi-only server into an unsavable "no apps" state.
    const hiddenLegacyApps = selectedLocal.apps.filter(
      (app) => !APP_OPTIONS.some((option) => option.value === app)
    )
    const apps = normalizeApps([...visibleApps, ...hiddenLegacyApps])
    if (apps.length === 0) {
      toast.error(t("toasts.selectAtLeastOneApp"))
      return
    }

    const action = `save:${selectedLocal.id}`
    setRunningAction(action)

    try {
      const specToSave = restoreRedactedMcpSpec(
        parsedSpec,
        selectedLocal.spec
      ) as Record<string, unknown>
      await mcpUpsertLocalServer({
        serverId: selectedLocal.id,
        spec: specToSave,
        apps,
        // What the editor was loaded with — it is reset from this spec
        // whenever the selection or the scan changes — so the backend can
        // tell the fields the user edited from the ones they left alone.
        shownSpec: selectedLocal.spec,
      })
      const next = await refreshLocalServers()
      toast.success(t("toasts.saveSuccess"))

      const updated = next.find((item) => item.id === selectedLocal.id)
      if (updated) {
        setSelection({ kind: "local", id: updated.id })
        setLocalSpecText(
          JSON.stringify(redactMcpSpecForDisplay(updated.spec), null, 2)
        )
        setLocalAppsDraft(appsToDraft(updated.apps))
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(t("toasts.saveFailed", { message }))
    } finally {
      setRunningAction(null)
    }
  }, [
    localAppsDraft,
    localSpecText,
    mcpT,
    refreshLocalServers,
    selectedLocal,
    t,
  ])

  const handleCreateDraft = useCallback(() => {
    setLeftTab("local")
    setSelection({ kind: "draft" })
    setDraftServerId("")
    setDraftSpecText(DEFAULT_DRAFT_SPEC)
    setDraftAppsDraft(appsToDraft(APP_OPTIONS.map((item) => item.value)))
  }, [])

  const saveDraft = useCallback(async () => {
    const trimmedId = draftServerId.trim()
    if (!trimmedId) {
      toast.error(t("toasts.serverIdRequired"))
      return
    }

    if (installedServers.some((server) => server.id === trimmedId)) {
      toast.error(t("toasts.serverIdExists", { id: trimmedId }))
      return
    }

    let parsedSpec: Record<string, unknown>
    try {
      parsedSpec = parseJsonObject(
        draftSpecText,
        t("jsonNames.localConfig"),
        mcpT
      )
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(message)
      return
    }

    const apps = normalizeApps(selectedAppsFromDraft(draftAppsDraft))
    if (apps.length === 0) {
      toast.error(t("toasts.selectAtLeastOneApp"))
      return
    }

    const action = `create:${trimmedId}`
    setRunningAction(action)

    try {
      await mcpUpsertLocalServer({
        serverId: trimmedId,
        spec: parsedSpec,
        apps,
      })
      const next = await refreshLocalServers()
      toast.success(t("toasts.created"))

      const created = next.find((item) => item.id === trimmedId)
      if (created) {
        setSelection({ kind: "local", id: created.id })
      } else {
        setSelection(null)
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(t("toasts.saveFailed", { message }))
    } finally {
      setRunningAction(null)
    }
  }, [
    draftAppsDraft,
    draftServerId,
    draftSpecText,
    installedServers,
    mcpT,
    refreshLocalServers,
    t,
  ])

  const switchInstallOption = useCallback(
    (optionId: string) => {
      if (!marketDetail) return
      const option =
        marketDetail.install_options.find((item) => item.id === optionId) ??
        marketDetail.install_options[0] ??
        null
      setSelectedInstallOptionId(option?.id ?? "")
      setInstallParamDraft(defaultParamDraft(option))
      setMarketSpecText(
        JSON.stringify(option?.spec ?? marketDetail.spec, null, 2)
      )
      setMarketSpecDirty(false)
    },
    [marketDetail]
  )

  const openInstallDialog = useCallback(() => {
    if (!marketDetail) return
    setInstallAppsDraft(appsToDraft(APP_OPTIONS.map((item) => item.value)))
    const option =
      marketDetail.install_options.find(
        (item) => item.id === selectedInstallOptionId
      ) ??
      marketDetail.install_options[0] ??
      null
    setSelectedInstallOptionId(option?.id ?? "")
    setInstallParamDraft(defaultParamDraft(option))
    setInstallDialogOpen(true)
  }, [marketDetail, selectedInstallOptionId])

  const installMarketServer = useCallback(async () => {
    if (!marketDetail) return

    const parsedParams = parseParameterValues(
      selectedInstallOption,
      installParamDraft,
      mcpT
    )
    if (parsedParams.error) {
      toast.error(parsedParams.error)
      return
    }

    let specOverride: Record<string, unknown> | null = null
    const baselineText = JSON.stringify(
      selectedInstallOption?.spec ?? marketDetail.spec,
      null,
      2
    ).trim()
    const currentSpecText = marketSpecText.trim()
    if (marketSpecDirty && currentSpecText !== baselineText) {
      try {
        specOverride = parseJsonObject(
          marketSpecText,
          t("jsonNames.installConfig"),
          mcpT
        )
      } catch (err) {
        const message = toLocalizedErrorMessage(err, mcpT)
        toast.error(message)
        return
      }
    }

    const apps = normalizeApps(selectedAppsFromDraft(installAppsDraft))
    if (apps.length === 0) {
      toast.error(t("toasts.selectAtLeastOneApp"))
      return
    }

    const action = `install:${marketDetail.server_id}`
    setRunningAction(action)

    try {
      await mcpInstallFromMarketplace({
        providerId: marketDetail.provider_id,
        serverId: marketDetail.server_id,
        apps,
        optionId: selectedInstallOption?.id ?? null,
        protocol: selectedInstallOption?.protocol ?? null,
        parameterValues: parsedParams.values,
        specOverride,
      })
      const nextLocal = await refreshLocalServers()
      toast.success(t("toasts.installed", { name: marketDetail.name }))
      setInstallDialogOpen(false)
      setLeftTab("local")

      const installed = nextLocal.find(
        (item) => item.id === marketDetail.server_id
      )
      if (installed) {
        setSelection({ kind: "local", id: installed.id })
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(t("toasts.installFailed", { message }))
    } finally {
      setRunningAction(null)
    }
  }, [
    installAppsDraft,
    installParamDraft,
    marketDetail,
    marketSpecDirty,
    marketSpecText,
    mcpT,
    refreshLocalServers,
    selectedInstallOption,
    t,
  ])

  if (loading) {
    if (loadingFallback) return loadingFallback
    return (
      <div className="h-full flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("loading")}
      </div>
    )
  }

  return (
    <>
      <Dialog open={installDialogOpen} onOpenChange={setInstallDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("installDialog.title")}</DialogTitle>
            <DialogDescription>
              {marketDetail
                ? t("installDialog.descriptionWithName", {
                    name: marketDetail.name,
                  })
                : t("installDialog.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            <div className="space-y-2">
              <div className="text-xs text-muted-foreground">
                {t("installDialog.protocol")}
              </div>
              <Select
                value={selectedInstallOption?.id ?? ""}
                onValueChange={switchInstallOption}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={t("installDialog.selectProtocol")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {(marketDetail?.install_options ?? []).map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {protocolBadgeLabel(option.protocol, mcpT)} ·{" "}
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedInstallOption?.parameters.length ? (
              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">
                  {t("installDialog.parameters")}
                </div>
                <div className="max-h-56 overflow-auto space-y-2 pr-1">
                  {selectedInstallOption.parameters.map((field) => {
                    const raw = installParamDraft[field.key] ?? ""
                    return (
                      <div key={field.key} className="space-y-1">
                        <div className="text-xs font-medium">
                          {field.label}
                          {field.required ? (
                            <span className="text-red-500 ml-1">*</span>
                          ) : null}
                          {field.location ? (
                            <span className="text-muted-foreground ml-2">
                              {field.location}
                            </span>
                          ) : null}
                        </div>
                        {field.kind === "boolean" ? (
                          <Select
                            value={raw}
                            onValueChange={(value) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: value,
                              }))
                            }
                          >
                            <SelectTrigger>
                              <SelectValue
                                placeholder={t(
                                  "installDialog.booleanPlaceholder"
                                )}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="true">true</SelectItem>
                              <SelectItem value="false">false</SelectItem>
                            </SelectContent>
                          </Select>
                        ) : field.enum_values.length > 0 ? (
                          <Select
                            value={raw}
                            onValueChange={(value) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: value,
                              }))
                            }
                          >
                            <SelectTrigger>
                              <SelectValue
                                placeholder={t("installDialog.selectOneValue")}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {field.enum_values.map((value) => (
                                <SelectItem key={value} value={value}>
                                  {value}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : field.kind === "json" ? (
                          <Textarea
                            value={raw}
                            onChange={(event) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: event.target.value,
                              }))
                            }
                            className="min-h-20 font-mono text-xs"
                            placeholder={field.placeholder ?? ""}
                          />
                        ) : (
                          <Input
                            type={field.secret ? "password" : "text"}
                            value={raw}
                            onChange={(event) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: event.target.value,
                              }))
                            }
                            placeholder={field.placeholder ?? ""}
                          />
                        )}
                        {field.description ? (
                          <div className="text-2xs text-muted-foreground leading-5">
                            {field.description}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <div className="text-xs text-muted-foreground">
                {t("installDialog.targetApps")}
              </div>
              {APP_OPTIONS.map((app) => (
                <McpAppCheckPill
                  key={app.value}
                  label={app.label}
                  checked={installAppsDraft[app.value]}
                  fullWidth
                  onCheckedChange={(checked) => {
                    setInstallAppsDraft((prev) => ({
                      ...prev,
                      [app.value]: checked,
                    }))
                  }}
                />
              ))}
              {installOpencodeSse ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("errors.opencodeSseUnsupported")}
                </div>
              ) : null}
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setInstallDialogOpen(false)}
              disabled={Boolean(runningAction?.startsWith("install:"))}
            >
              {t("actions.cancel")}
            </Button>
            <Button
              onClick={() => {
                installMarketServer().catch((err) => {
                  console.error("[Settings] install MCP failed:", err)
                })
              }}
              disabled={Boolean(runningAction?.startsWith("install:"))}
            >
              {runningAction?.startsWith("install:") ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("actions.installing")}
                </>
              ) : (
                t("actions.confirmInstall")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="h-full min-h-0 grid grid-cols-1 gap-4 p-1 lg:grid-cols-[20rem_1fr]">
        <section className="min-h-0 rounded-[10px] bg-muted/45 border-0 p-3">
          <Tabs
            value={leftTab}
            onValueChange={(value) => setLeftTab(value as LeftTab)}
            className="h-full"
          >
            <TabsList className="w-full">
              <TabsTrigger value="local" className="flex-1">
                {t("tabs.local")}
              </TabsTrigger>
              <TabsTrigger value="market" className="flex-1">
                {t("tabs.market")}
              </TabsTrigger>
            </TabsList>

            <TabsContent
              value="local"
              className="h-full min-h-0 pt-2 flex flex-col"
            >
              <div className="pb-2">
                <Input
                  value={localFilter}
                  onChange={(event) => setLocalFilter(event.target.value)}
                  placeholder={t("local.filterPlaceholder")}
                />
              </div>

              {loadingError ? (
                <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-400">
                  {t("local.loadFailed", { message: loadingError })}
                </div>
              ) : null}

              {/* One agent's config being unreadable hides only that agent's
                  servers — the rest of the list below is still real, so this
                  is a warning beside it rather than an error instead of it. */}
              {sourceWarnings.map((warning) => (
                <div
                  key={warning.app}
                  className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-500 break-all"
                >
                  {t("local.sourceUnreadable", {
                    app: appLabel(warning.app),
                    message: warning.message,
                  })}
                </div>
              ))}

              <div className="flex-1 min-h-0 overflow-auto space-y-1">
                {filteredLocalServers.length === 0 ? (
                  <div className="rounded-[10px] bg-background/60 p-3 text-xs text-muted-foreground">
                    {t("local.empty")}
                  </div>
                ) : (
                  filteredLocalServers.map((server) => {
                    const active =
                      selection?.kind === "local" && selection.id === server.id
                    const spec = isObject(server.spec) ? server.spec : {}
                    return (
                      <ContextMenu key={server.id}>
                        <ContextMenuTrigger asChild>
                          <button
                            className={cn(
                              "w-full rounded-[10px] border-0 p-2 text-left transition-colors",
                              active
                                ? "bg-background shadow-sm ring-1 ring-primary/25"
                                : "hover:bg-background/65"
                            )}
                            onClick={() => {
                              setSelection({ kind: "local", id: server.id })
                            }}
                          >
                            <div className="text-sm font-medium break-all">
                              {server.id}
                            </div>
                            <div className="text-xs text-muted-foreground line-clamp-2 break-all">
                              {specSummary(spec, mcpT)}
                            </div>
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem
                            variant="destructive"
                            onClick={() => {
                              uninstallServer(server.id).catch((err) => {
                                console.error(
                                  "[Settings] uninstall MCP failed:",
                                  err
                                )
                              })
                            }}
                          >
                            {t("actions.uninstall")}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  })
                )}
              </div>

              <div className="pt-2 mt-2 flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  onClick={() => {
                    refreshLocalServers().catch((err) => {
                      console.error("[Settings] refresh local MCP failed:", err)
                    })
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("actions.refresh")}
                </Button>
                <Button
                  size="sm"
                  className="flex-1"
                  onClick={handleCreateDraft}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("actions.newMcp")}
                </Button>
              </div>
            </TabsContent>

            <TabsContent
              value="market"
              className="flex h-full min-h-0 flex-col pt-2"
            >
              <div className="shrink-0 space-y-2 pb-2">
                <Select
                  value={selectedProvider}
                  onValueChange={setSelectedProvider}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={t("market.selectMarketplace")} />
                  </SelectTrigger>
                  <SelectContent>
                    {providers.map((provider) => (
                      <SelectItem key={provider.id} value={provider.id}>
                        {provider.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <div className="flex gap-2">
                  <Input
                    value={marketQuery}
                    onChange={(event) => setMarketQuery(event.target.value)}
                    placeholder={t("market.searchPlaceholder")}
                    {...ime.props}
                    onKeyDown={(event) => {
                      if (
                        !searching &&
                        !ime.isComposing(event) &&
                        event.key === "Enter"
                      ) {
                        searchMarket()
                      }
                    }}
                  />
                  <Button
                    aria-label={t(
                      marketProvidersReady && marketQuery.trim()
                        ? "market.search"
                        : "actions.refresh"
                    )}
                    onClick={() => {
                      if (marketProvidersReady) {
                        searchMarket()
                        return
                      }
                      void loadMarketProviders()
                    }}
                    disabled={searching || marketProvidersLoading}
                  >
                    {searching || marketProvidersLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : marketProvidersReady && marketQuery.trim() ? (
                      <Search className="h-3.5 w-3.5" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-auto space-y-1.5">
                {searching && searchResults.length === 0 ? (
                  <div className="h-full min-h-24 rounded-[10px] bg-background/60 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t("market.loadingList")}
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="rounded-[10px] bg-background/60 p-3 text-xs text-muted-foreground">
                    {t("market.empty")}
                  </div>
                ) : (
                  searchResults.map((item) => {
                    const active =
                      selection?.kind === "market" &&
                      selection.id === item.server_id
                    return (
                      <ContextMenu
                        key={`${item.provider_id}:${item.server_id}`}
                      >
                        <ContextMenuTrigger asChild>
                          <button
                            className={cn(
                              "w-full rounded-[10px] border-0 p-2 text-left transition-colors",
                              active
                                ? "bg-background shadow-sm ring-1 ring-primary/25"
                                : "hover:bg-background/65"
                            )}
                            onClick={() => {
                              setSelection({
                                kind: "market",
                                id: item.server_id,
                              })
                            }}
                          >
                            <div className="flex items-start gap-2">
                              <div className="mt-0.5 h-7 w-7 overflow-hidden rounded-md border-0 bg-muted/40 shrink-0">
                                <McpServerIcon
                                  iconUrl={item.icon_url}
                                  name={item.name}
                                  serverId={item.server_id}
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="text-sm font-medium break-words">
                                  {item.name}
                                </div>
                                <div className="text-xs text-muted-foreground break-all">
                                  {item.server_id}
                                </div>
                              </div>
                            </div>

                            <div className="mt-2 flex flex-wrap gap-1">
                              {item.protocols.map((protocol) => (
                                <Badge
                                  key={`${item.server_id}-${protocol}`}
                                  variant="secondary"
                                  className="rounded-[6px] text-3xs"
                                >
                                  {protocolBadgeLabel(protocol, mcpT)}
                                </Badge>
                              ))}
                              {item.latest_version ? (
                                <Badge variant="outline" className="rounded-[6px] text-3xs">
                                  v{item.latest_version}
                                </Badge>
                              ) : null}
                              {item.verified ? (
                                <Badge className="rounded-[6px] text-3xs">
                                  {t("badges.verified")}
                                </Badge>
                              ) : null}
                              {typeof item.downloads === "number" ? (
                                <Badge variant="outline" className="rounded-[6px] text-3xs">
                                  {t("badges.uses", { count: item.downloads })}
                                </Badge>
                              ) : null}
                            </div>
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem
                            onClick={() => {
                              setSelection({
                                kind: "market",
                                id: item.server_id,
                              })
                            }}
                          >
                            {t("actions.viewDetails")}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  })
                )}
              </div>
            </TabsContent>
          </Tabs>
        </section>

        <section className="min-h-0 rounded-[10px] bg-muted/40 border-0 p-4 overflow-auto">
          {selection?.kind === "draft" ? (
            <div className="space-y-4">
              <div className="flex items-center gap-1.5">
                <h2 className="text-base font-semibold">
                  {t("local.draftTitle")}
                </h2>
                <span
                  title={t("local.draftDescription")}
                  aria-label={t("local.draftDescription")}
                  className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground/80 hover:text-foreground"
                >
                  <Info aria-hidden className="size-3.5" />
                </span>
              </div>

              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">
                  {t("local.suggestedLabel")}
                </div>
                {SUGGESTED_SERVERS.map((suggested) => (
                  <div key={suggested.key} className="space-y-1.5">
                    {/* Off once the spec has been written in: "start from" is
                        for a form nobody has started, and a button that threw
                        away a spec someone had typed — with no undo and no
                        warning — would be a bad trade for saving them a
                        paste. The id is left alone for the same reason. */}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={draftSpecText.trim() !== DEFAULT_DRAFT_SPEC}
                      onClick={() => {
                        if (!draftServerId.trim())
                          setDraftServerId(suggested.id)
                        setDraftSpecText(
                          JSON.stringify(suggested.spec, null, 2)
                        )
                      }}
                    >
                      {suggested.label}
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      {t(suggested.note)}
                    </p>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">
                  {t("local.serverIdLabel")}
                </div>
                <Input
                  value={draftServerId}
                  onChange={(event) => setDraftServerId(event.target.value)}
                  placeholder={t("local.serverIdPlaceholder")}
                />
              </div>

              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">
                  {t("local.enabledApps")}
                </div>
                <div className="flex flex-wrap gap-2">
                  {APP_OPTIONS.map((app) => (
                    <McpAppCheckPill
                      key={app.value}
                      label={app.label}
                      checked={draftAppsDraft[app.value]}
                      onCheckedChange={(checked) => {
                        setDraftAppsDraft((prev) => ({
                          ...prev,
                          [app.value]: checked,
                        }))
                      }}
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{t("local.configJson")}</span>
                  <span
                    title={t("local.typeHint")}
                    aria-label={t("local.typeHint")}
                    className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/80 hover:text-foreground"
                  >
                    <Info aria-hidden className="size-3" />
                  </span>
                </div>
                <Textarea
                  value={draftSpecText}
                  onChange={(event) => setDraftSpecText(event.target.value)}
                  className="min-h-[22.5rem] font-mono text-xs"
                />
              </div>

              {draftEnvOnRemote ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("local.envOnRemoteWarning")}
                </div>
              ) : null}

              {draftOpencodeSse ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("errors.opencodeSseUnsupported")}
                </div>
              ) : null}

              {/* Creating writes through the same command, which refuses while
                  any agent's config is unreadable — an id that already exists
                  in the unread one would be assigned away from it. */}
              {scanDegraded ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("local.saveBlockedByUnreadableSource")}
                </div>
              ) : null}

              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => setSelection(null)}
                  disabled={Boolean(runningAction?.startsWith("create:"))}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  onClick={() => {
                    saveDraft().catch((err) => {
                      console.error("[Settings] create local MCP failed:", err)
                    })
                  }}
                  disabled={
                    scanDegraded ||
                    Boolean(runningAction?.startsWith("create:"))
                  }
                >
                  {runningAction?.startsWith("create:") ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t("actions.creating")}
                    </>
                  ) : (
                    t("actions.create")
                  )}
                </Button>
              </div>
            </div>
          ) : null}

          {selection?.kind === "local" && selectedLocal ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold break-all">
                  {selectedLocal.id}
                </h2>
                <span
                  title={t("local.description")}
                  aria-label={t("local.description")}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/80 hover:text-foreground"
                >
                  <Info aria-hidden className="size-3.5" />
                </span>
              </div>

              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">
                  {t("local.enabledApps")}
                </div>
                <div className="flex flex-wrap gap-2">
                  {APP_OPTIONS.map((app) => (
                    <McpAppCheckPill
                      key={app.value}
                      label={app.label}
                      checked={localAppsDraft[app.value]}
                      onCheckedChange={(checked) => {
                        setLocalAppsDraft((prev) => ({
                          ...prev,
                          [app.value]: checked,
                        }))
                      }}
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{t("local.configJson")}</span>
                  <span
                    title={t("local.typeHint")}
                    aria-label={t("local.typeHint")}
                    className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/80 hover:text-foreground"
                  >
                    <Info aria-hidden className="size-3" />
                  </span>
                </div>
                <Textarea
                  value={localSpecText}
                  onChange={(event) => setLocalSpecText(event.target.value)}
                  className="min-h-[22.5rem] font-mono text-xs"
                />
              </div>

              {localEnvOnRemote ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("local.envOnRemoteWarning")}
                </div>
              ) : null}

              {localOpencodeSse ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("errors.opencodeSseUnsupported")}
                </div>
              ) : null}

              {/* The checkboxes above were seeded from a scan that could not
                  read every agent, so an agent that holds this server may be
                  showing as unchecked — and saving means "remove it from every
                  unchecked agent". The backend refuses such a save too; this
                  keeps the user from composing one whose stale draft would
                  still be accepted once they repair the file out of band. */}
              {scanDegraded ? (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  {t("local.saveBlockedByUnreadableSource")}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex items-center gap-2">
                  {confirmUninstallId === selectedLocal.id ? (
                    <>
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => {
                          setConfirmUninstallId(null)
                          uninstallServer(selectedLocal.id).catch((err) => {
                            console.error("[Settings] uninstall MCP failed:", err)
                          })
                        }}
                        disabled={runningAction === `uninstall:${selectedLocal.id}`}
                      >
                        {runningAction === `uninstall:${selectedLocal.id}` ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {t("actions.uninstalling")}
                          </>
                        ) : (
                          `${t("actions.uninstall")}?`
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmUninstallId(null)}
                      >
                        ✕
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => setConfirmUninstallId(selectedLocal.id)}
                      disabled={runningAction === `uninstall:${selectedLocal.id}`}
                    >
                      {t("actions.uninstall")}
                    </Button>
                  )}
                </div>
                <Button
                  onClick={() => {
                    saveLocalServer().catch((err) => {
                      console.error("[Settings] save local MCP failed:", err)
                    })
                  }}
                  disabled={
                    scanDegraded || runningAction === `save:${selectedLocal.id}`
                  }
                >
                  {runningAction === `save:${selectedLocal.id}` ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t("actions.saving")}
                    </>
                  ) : (
                    t("actions.save")
                  )}
                </Button>
              </div>
            </div>
          ) : null}

          {selection?.kind === "market" ? (
            <div className="space-y-4">
              {marketDetailLoading ? (
                <div className="h-40 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("market.loadingDetail")}
                </div>
              ) : marketDetailError ? (
                <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-400">
                  {t("market.detailLoadFailed", { message: marketDetailError })}
                </div>
              ) : marketDetail ? (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="h-12 w-12 overflow-hidden rounded-lg border-0 bg-muted/40 shrink-0">
                        <McpServerIcon
                          iconUrl={marketDetail.icon_url}
                          name={marketDetail.name}
                          serverId={marketDetail.server_id}
                        />
                      </div>
                      <div className="min-w-0">
                        <h2 className="text-base font-semibold break-words">
                          {marketDetail.name}
                        </h2>
                        <p className="text-xs text-muted-foreground break-all mt-1">
                          {marketDetail.server_id}
                        </p>
                      </div>
                    </div>
                    <Button onClick={openInstallDialog}>
                      {t("actions.install")}
                    </Button>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {marketDetail.verified ? (
                      <Badge>{t("badges.verified")}</Badge>
                    ) : null}
                    {marketDetail.remote ? (
                      <Badge variant="secondary">{t("badges.remote")}</Badge>
                    ) : null}
                    {marketDetail.homepage ? (
                      <Badge variant="outline">{t("badges.hasHomepage")}</Badge>
                    ) : null}
                    {marketDetail.protocols.map((protocol) => (
                      <Badge key={`detail-${protocol}`} variant="secondary">
                        {protocolBadgeLabel(protocol, mcpT)}
                      </Badge>
                    ))}
                    {marketDetail.latest_version ? (
                      <Badge variant="outline">
                        v{marketDetail.latest_version}
                      </Badge>
                    ) : null}
                    {typeof marketDetail.downloads === "number" ? (
                      <Badge variant="outline">
                        {t("badges.uses", { count: marketDetail.downloads })}
                      </Badge>
                    ) : null}
                  </div>

                  <p className="text-sm text-muted-foreground leading-6">
                    {marketDetail.description}
                  </p>

                  {marketDetail.homepage ? (
                    <BrowserLink
                      href={marketDetail.homepage}
                      className="text-xs text-primary underline break-all"
                    >
                      {marketDetail.homepage}
                    </BrowserLink>
                  ) : null}

                  <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
                    {marketDetail.owner ? (
                      <div className="inline-flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {t("market.owner", { owner: marketDetail.owner })}
                      </div>
                    ) : null}
                    {marketDetail.namespace ? (
                      <div className="inline-flex items-center gap-1.5">
                        <TerminalSquare className="h-3.5 w-3.5" />
                        {t("market.namespace", {
                          namespace: marketDetail.namespace,
                        })}
                      </div>
                    ) : null}
                    {marketDetail.is_deployed != null ? (
                      <div className="inline-flex items-center gap-1.5">
                        <Globe className="h-3.5 w-3.5" />
                        {marketDetail.is_deployed
                          ? t("badges.deployed")
                          : t("badges.notDeployed")}
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs text-muted-foreground">
                      {t("market.defaultInstallProtocol")}
                    </div>
                    <Select
                      value={selectedInstallOption?.id ?? ""}
                      onValueChange={switchInstallOption}
                    >
                      <SelectTrigger>
                        <SelectValue
                          placeholder={t("installDialog.selectProtocol")}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {marketDetail.install_options.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {protocolBadgeLabel(option.protocol, mcpT)} ·{" "}
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="text-2xs text-muted-foreground">
                      {t("market.currentOptionParameterCount", {
                        count: selectedInstallOption?.parameters.length ?? 0,
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs text-muted-foreground">
                      {t("market.installConfigDescription")}
                    </div>
                    <Textarea
                      value={marketSpecText}
                      onChange={(event) => {
                        setMarketSpecText(event.target.value)
                        setMarketSpecDirty(true)
                      }}
                      className="min-h-[22.5rem] font-mono text-xs"
                    />
                  </div>
                </>
              ) : (
                <div className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                  {t("market.selectLeftToView")}
                </div>
              )}
            </div>
          ) : null}

          {!selection ? (
            <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
              {t("selectLeftMcp")}
            </div>
          ) : null}
        </section>
      </div>
    </>
  )
}
