"use client"

import { toast } from "sonner"
import { extractAppCommandError, toErrorMessage } from "@/lib/app-error"
import { tetherPickMode } from "@/lib/tether-folder-pick"
import { getTransport, isDesktop, isRemoteDesktopMode } from "@/lib/transport"
import type {
  AppCommandError,
  MessageTurn,
  PromptDraft,
  SessionConfigOptionInfo,
} from "@/lib/types"
import { randomUUID } from "@/lib/utils"

export function usesNativeDeepSeek(): boolean {
  return !isDesktop() || isRemoteDesktopMode()
}

interface NativeDshSession {
  sessionId: string
  workspaceId: string
  projectPath: string
  agentPreset: unknown
}

interface NativeDshCreation {
  session: NativeDshSession
  conversationId: number | null
  warning: AppCommandError | null
}

interface NativeDshHistory {
  sessionId: string
  cursor: number
  turns: MessageTurn[] | null
  planActive?: boolean | null
  archived?: boolean
}

// The Tether host owns the node token and the device/base target. The guest
// only names one of the bounded native commands and its arguments; it never
// sees a credential or an arbitrary API surface. Electron webviews use the
// preload bridge (a URL/hash channel could not carry prompt text safely),
// iframes use `postMessage` to the host, and standalone CodeG keeps the
// in-process transport.
const NATIVE_DSH_REQUEST = "tether:native-dsh"
const NATIVE_DSH_REPLY = "tether:native-dsh-reply"
const NATIVE_DSH_TIMEOUT_MS = 60_000

type NativeDshRequest = {
  id: string
  command: string
  args: Record<string, unknown>
}
type NativeDshReply = { id: string } & (
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string; status: number } }
)
type NativeDshBridge = {
  send: (request: NativeDshRequest) => void
  onReply: (listener: (reply: NativeDshReply) => void) => () => void
}
declare global {
  interface Window {
    __tetherNativeDshBridge?: NativeDshBridge
  }
}

function iframeNativeDshBridge(): NativeDshBridge | undefined {
  if (tetherPickMode() !== "iframe") return undefined
  const parent = window.parent
  let origin = window.location.ancestorOrigins?.[0]
  if (!origin && document.referrer) {
    const referrerOrigin = new URL(document.referrer).origin
    // After token bootstrap the referrer can be the previous CodeG document.
    if (referrerOrigin !== window.location.origin && referrerOrigin !== "null") origin = referrerOrigin
  }
  return {
    send: (request) => parent.postMessage({ type: NATIVE_DSH_REQUEST, ...request }, origin || "*"),
    onReply: (listener) => {
      const receive = (event: MessageEvent) => {
        if (event.source === parent && (!origin || event.origin === origin)
          && event.data?.type === NATIVE_DSH_REPLY) listener(event.data)
      }
      window.addEventListener("message", receive)
      return () => window.removeEventListener("message", receive)
    },
  }
}

function nativeDshBridge(): NativeDshBridge | undefined {
  if (typeof window === "undefined") return undefined
  return window.__tetherNativeDshBridge ?? iframeNativeDshBridge()
}

function requestNativeDsh<T>(
  bridge: NativeDshBridge,
  command: string,
  args: Record<string, unknown>
): Promise<T> {
  const id = randomUUID()
  return new Promise<T>((resolve, reject) => {
    let unsubscribe: (() => void) | undefined
    const cleanup = () => {
      clearTimeout(timeout)
      unsubscribe?.()
    }
    const timeout = setTimeout(() => {
      cleanup()
      reject({ code: "network_error", message: "Native DeepSeek request timed out", status: 0 })
    }, NATIVE_DSH_TIMEOUT_MS)
    try {
      unsubscribe = bridge.onReply((reply) => {
        if (reply?.id !== id) return
        cleanup()
        if (reply.ok) resolve(reply.data as T)
        else reject(reply.error)
      })
      bridge.send({ id, command, args })
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

async function nativeCall<T>(
  command: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  try {
    const bridge = nativeDshBridge()
    if (bridge) return await requestNativeDsh<T>(bridge, command, args)
    return await getTransport().call<T>(command, args)
  } catch (error) {
    const appError = extractAppCommandError(error)
    // Codeg 0.42 web servers without the adapter return not_implemented for
    // unknown commands. Never route this request into the old ACP API.
    if (
      appError?.code === "not_implemented" ||
      (appError?.code === "network_error" &&
        /^HTTP (404|405|501)$/.test(appError.message))
    ) {
      throw {
        code: "upgrade_required",
        message:
          "Upgrade the target node to use native DeepSeek conversations.",
      }
    }
    throw error
  }
}

export function connectWithWorkMode(args: Record<string, unknown>) {
  return nativeCall<string>("native_work_mode_connect", args)
}

export function nativeDshError(error: unknown, locale: string): string {
  const appError = extractAppCommandError(error)
  if (appError?.code === "upgrade_required" && locale.startsWith("zh")) {
    return "请升级目标节点以使用 DeepSeek 原生会话。"
  }
  return appError?.message ?? toErrorMessage(error)
}

export function nativeDshCapabilities() {
  return nativeCall<{ nativeSessions: number }>("native_dsh_capabilities")
}

export function isNativeDshConversation(conversation: {
  agent_type: string
  source?: string | null
}): boolean {
  return conversation.agent_type === "deepseek" &&
    (conversation.source === "dsh-native" ||
      conversation.source === "dsh-native-unassigned")
}

const NATIVE_DSH_ARCHIVED = "codeg:native-dsh-archived"
export const NATIVE_DSH_INDEX_POLL_MS = 5_000
export const NATIVE_DSH_INDEX_DIAGNOSTICS = "native-dsh://index-diagnostics"

export type NativeDshIndexIssue = {
  workspacePath: string
  reason: "unresolved_path" | "unregistered_path" | "ambiguous_path"
  count: number
}

export function nativeDshIndexFeedback() {
  const id = "native-dsh-index-diagnostics"
  let previous = ""
  return (issues: NativeDshIndexIssue[]) => {
    const signature = issues.length ? JSON.stringify(issues) : ""
    if (signature === previous) return
    previous = signature
    if (!signature) {
      toast.dismiss(id)
      return
    }
    const zh = document.documentElement.lang.startsWith("zh")
    const reasons = {
      unresolved_path: zh ? "目标机无法解析真实目录" : "The target cannot resolve the directory",
      unregistered_path: zh ? "真实目录没有对应的 CodeG 项目" : "No CodeG project matches the directory",
      ambiguous_path: zh ? "多个项目指向同一目录，真实路径无唯一登记项" :
        "Several projects point to the directory without a unique real-path entry",
    }
    toast.warning(zh ? "原生 DSH 工作区暂未索引" : "Native DSH workspaces could not be indexed", {
      id,
      closeButton: true,
      description: issues.map(({ workspacePath, reason, count }) =>
        zh ? `${workspacePath}（${count} 个会话，${reasons[reason]}）` :
          `${workspacePath} (${count} sessions, ${reasons[reason]})`
      ).join(" · "),
      duration: Infinity,
    })
  }
}

export function onNativeDshGuestActivity(callback: (active: boolean) => void) {
  const listener = (event: MessageEvent) => {
    if (event.source !== window && event.source !== window.parent) return
    if (event.data?.type === "tether:codeg-guest-activity" &&
        typeof event.data.active === "boolean") {
      callback(event.data.active)
    }
  }
  window.addEventListener("message", listener)
  if (window.parent !== window) {
    window.parent.postMessage({ type: "tether:codeg-guest-activity-request" }, "*")
  } else if ((window as Window & { __tetherNativeDshActive?: boolean }).__tetherNativeDshActive === true) {
    callback(true)
  }
  return () => window.removeEventListener("message", listener)
}

export async function archiveNativeDshConversation(conversationId: number) {
  await nativeCall<void>("native_dsh_archive", { conversationId })
  window.dispatchEvent(new CustomEvent(NATIVE_DSH_ARCHIVED, { detail: conversationId }))
}

export function onNativeDshArchived(callback: (conversationId: number) => void) {
  const listener = (event: Event) => callback((event as CustomEvent<number>).detail)
  window.addEventListener(NATIVE_DSH_ARCHIVED, listener)
  return () => window.removeEventListener(NATIVE_DSH_ARCHIVED, listener)
}

export function createNativeDshConversation(folderId: number) {
  return nativeCall<NativeDshCreation>("native_dsh_create", { folderId })
}

export function prepareStructuredDshConversation(folderId: number) {
  return nativeCall<NativeDshCreation>("native_dsh_prepare", { folderId })
}

export function hasNativeDshBridge(): boolean {
  return !!nativeDshBridge()
}

export function forkNativeDshConversation(conversationId: number, folderId: number, turnId: string) {
  return nativeCall<{
    session: Pick<NativeDshSession, "sessionId" | "workspaceId" | "projectPath">
    conversationId: number
  }>("native_dsh_fork", {
    conversationId,
    folderId,
    turnId,
  })
}

// A new empty DeepSeek draft must become exactly one native session. Keying the
// in-flight promise by (tab, project) makes the create idempotent across
// re-renders, StrictMode's double effect, remounts and the first send, so all
// of them observe the same conversation id. A rejected create is evicted so a
// later send can retry.
const draftCreations = new Map<string, Promise<NativeDshCreation>>()

export function createNativeDshDraftOnce(tabId: string, folderId: number) {
  const key = `${tabId}:${folderId}`
  const existing = draftCreations.get(key)
  if (existing) return existing
  const pending = createNativeDshConversation(folderId)
  draftCreations.set(key, pending)
  pending.catch(() => {
    if (draftCreations.get(key) === pending) draftCreations.delete(key)
  })
  return pending
}

export function readNativeDshHistory(
  conversationId: number,
  afterSeq: number,
  recheckArchive = false
) {
  return nativeCall<NativeDshHistory>("native_dsh_history", {
    conversationId,
    afterSeq,
    ...(recheckArchive && { recheckArchive }),
  })
}

export function promptNativeDsh(
  conversationId: number,
  text: string,
  requestId: string
) {
  return nativeCall<unknown>("native_dsh_prompt", {
    conversationId,
    text,
    requestId,
  })
}

export function nativeDshPromptText(draft: PromptDraft): string | null {
  if (draft.blocks.some((block) => block.type !== "text")) return null
  return draft.blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
}

export interface NativeModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

interface NativeModelChoice {
  id: string
  name: string
  description?: string
}

export interface NativeModelCatalog {
  default: NativeModelSelection
  groups: {
    id: string
    name: string
    models: (NativeModelChoice & {
      reasoning?: { efforts: NativeModelChoice[]; defaultEffort?: string }
    })[]
  }[]
}

export interface NativeDshSettings {
  catalog?: NativeModelCatalog | null
  modelSelection?: {
    next: NativeModelSelection | null
    lastUsed: NativeModelSelection | null
  } | null
  plan?: boolean
}

export function readNativeDshSettings(folderId: number, conversationId?: number) {
  return nativeCall<NativeDshSettings>("native_dsh_settings", { folderId, conversationId })
}

export function selectNativeDshModel(conversationId: number, selection: NativeModelSelection) {
  return nativeCall<{ selected: NativeModelSelection }>("native_dsh_settings", {
    conversationId,
    selection,
  })
}

export function setNativeDshPlan(conversationId: number, planActive: boolean) {
  return nativeCall<unknown>("native_dsh_settings", { conversationId, planActive })
}

export function isNativeDshSettingsUnavailable(error: unknown): boolean {
  return extractAppCommandError(error)?.code === "upgrade_required"
}

const modelKey = (provider: string, model: string) => JSON.stringify([provider, model])

export function nativeDshConfigOptions(
  catalog: NativeModelCatalog | null | undefined,
  selected: NativeModelSelection | null | undefined,
  planActive: boolean | null,
  zh: boolean
): SessionConfigOptionInfo[] {
  const options: SessionConfigOptionInfo[] = []
  if (catalog?.groups.length && selected) {
    options.push({
      id: "model", category: "model", name: zh ? "模型" : "Model",
      kind: {
        type: "select", current_value: modelKey(selected.provider, selected.model),
        options: [],
        groups: catalog.groups.map((group) => ({
          group: group.id, name: group.name,
          options: group.models.map((model) => ({
            value: modelKey(group.id, model.id), name: model.name, description: model.description,
          })),
        })),
      },
    })
    const reasoning = catalog.groups.find((group) => group.id === selected.provider)
      ?.models.find((model) => model.id === selected.model)?.reasoning
    if (reasoning?.efforts.length) {
      options.push({
        id: "reasoning", category: "thought_level", name: zh ? "推理强度" : "Reasoning effort",
        kind: {
          type: "select",
          current_value: selected.reasoningEffort ?? reasoning.defaultEffort ?? "",
          groups: [],
          options: reasoning.efforts.map(({ id, name, description }) => ({
            value: id, name, description,
          })),
        },
      })
    }
  }
  if (planActive !== null) {
    options.push({
      id: "mode", category: "mode", name: zh ? "模式" : "Mode",
      kind: {
        type: "select", current_value: planActive ? "plan" : "normal", groups: [],
        options: [
          { value: "normal", name: zh ? "常规" : "Normal" },
          { value: "plan", name: zh ? "计划" : "Plan" },
        ],
      },
    })
  }
  return options
}

export function nativeDshModelChoice(
  catalog: NativeModelCatalog | null | undefined, value: string
): NativeModelSelection | undefined {
  for (const group of catalog?.groups ?? []) {
    const model = group.models.find((item) => modelKey(group.id, item.id) === value)
    if (model) return { provider: group.id, model: model.id }
  }
}
