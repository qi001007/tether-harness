import { tetherPickMode } from "@/lib/tether-folder-pick"
import { randomUUID } from "@/lib/utils"

/**
 * Restores DeepSeek (DSH) sessions that already had a project folder in
 * Tether, instead of letting the upstream importer create a duplicate one.
 *
 * The normal import path (`import_selected_sessions`) resolves a session's
 * folder from its transcript cwd; when the stored folder was soft-deleted it
 * reopens it, but a path that no longer matches creates a second project. The
 * Tether Node owns the conversation table and can relink those sessions to
 * their original folder, so this asks the host to run that before the plain
 * import, and the caller drops the handled sessions from the import batch.
 *
 * Transport mirrors the established host bridges (magpie / pick-folder):
 * - iframe: `window.parent.postMessage`, answered on the same frame.
 * - Electron `<webview>`: a same-document hash the host observes
 *   (`did-navigate-in-page`), answered by dispatching a window message inside
 *   the guest.
 *
 * Only enabled when the host advertises `sessionRestoreBridge` in
 * `tether:host-capabilities`; a host that never sends it (standalone Codeg, or
 * an older Tether build) is left on the upstream path.
 */

const REQUEST_TYPE = "tether:session-restore"
const CAPABILITY_REQUEST_TYPE = "tether:host-capabilities-request"
const RESULT_TYPE = "tether:session-restore-result"
const REQUEST_TIMEOUT_MS = 15_000
const MAX_SESSION_IDS = 5000
const MAX_ID_LENGTH = 512
const RESTORE_CHUNK = 200

export interface TetherRestoredSession {
  externalId: string
  folderId: number
  path: string
}

export type TetherRestoreOutcome =
  | { status: "restored"; restored: TetherRestoredSession[] }
  | { status: "unsupported" }

type CapabilityWindow = Window & {
  __tetherHostCapabilities?: { sessionRestoreBridge?: unknown }
}

let hostCapability: boolean | null = null
let listening = false

function onCapabilitiesMessage(event: MessageEvent) {
  const data = event?.data as
    | { type?: unknown; sessionRestoreBridge?: unknown }
    | undefined
  if (!data || data.type !== "tether:host-capabilities") return
  const mode = tetherPickMode()
  if (mode === "iframe" ? event.source !== window.parent : event.source !== window) {
    return
  }
  if (typeof data.sessionRestoreBridge === "boolean") {
    hostCapability = data.sessionRestoreBridge
  }
}

function ensureListening() {
  if (listening || typeof window === "undefined") return
  listening = true
  window.addEventListener("message", onCapabilitiesMessage)
  // The host's capability push is a one-shot message that can land before this
  // chunk is evaluated. In an iframe there is no injected global to read later,
  // so ask the parent to send it again.
  if (tetherPickMode() === "iframe") {
    try {
      window.parent.postMessage({ type: CAPABILITY_REQUEST_TYPE }, "*")
    } catch (_) {
      /* the parent may not be reachable yet */
    }
  }
}

function injectedCapability(): unknown {
  if (typeof window === "undefined") return undefined
  return (window as CapabilityWindow).__tetherHostCapabilities?.sessionRestoreBridge
}

/** True only when the host says it can relink sessions for this workspace. */
export function hasTetherSessionRestoreBridge(): boolean {
  if (typeof window === "undefined") return false
  ensureListening()
  if (tetherPickMode() === "") return false
  if (hostCapability === false) return false
  return injectedCapability() === true || hostCapability === true
}

function sanitizeSessionIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const value of raw) {
    if (typeof value !== "string") continue
    const id = value.trim()
    if (!id || id.length > MAX_ID_LENGTH || id.includes("\0") || seen.has(id)) {
      continue
    }
    seen.add(id)
    ids.push(id)
    if (ids.length >= MAX_SESSION_IDS) break
  }
  return ids
}

function sanitizeRestored(raw: unknown): TetherRestoredSession[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const restored: TetherRestoredSession[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    const externalId =
      typeof record.externalId === "string" ? record.externalId.trim() : ""
    const path = typeof record.path === "string" ? record.path.trim() : ""
    if (
      !externalId ||
      externalId.length > MAX_ID_LENGTH ||
      !path ||
      seen.has(externalId)
    ) {
      continue
    }
    const folderId = Number(record.folderId)
    seen.add(externalId)
    restored.push({
      externalId,
      folderId: Number.isFinite(folderId) ? folderId : 0,
      path,
    })
  }
  return restored
}

async function requestChunk(sessionIds: string[]): Promise<TetherRestoreOutcome> {
  const mode = tetherPickMode()
  if (!mode) return { status: "unsupported" }
  const id = randomUUID()
  return new Promise<TetherRestoreOutcome>((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      window.removeEventListener("message", onMessage)
      window.clearTimeout(timer)
    }
    const onMessage = (event: MessageEvent) => {
      const data = event?.data as
        | {
            type?: unknown
            id?: unknown
            ok?: unknown
            restored?: unknown
            error?: unknown
          }
        | undefined
      if (!data || data.type !== RESULT_TYPE || data.id !== id) return
      if (
        mode === "iframe"
          ? event.source !== window.parent
          : event.source !== window
      ) {
        return
      }
      settled = true
      cleanup()
      if (data.ok === false) {
        const error = data.error as { code?: unknown; message?: unknown }
        if (error && error.code === "unsupported") {
          resolve({ status: "unsupported" })
          return
        }
        reject(
          new Error(
            typeof error?.message === "string"
              ? error.message
              : "Tether session restore failed"
          )
        )
        return
      }
      resolve({ status: "restored", restored: sanitizeRestored(data.restored) })
    }
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      // A timeout is an unconfirmed failure: the caller must not retry the
      // write automatically, because the host may already have restored.
      reject(new Error("Tether session restore bridge timed out"))
    }, REQUEST_TIMEOUT_MS)

    window.addEventListener("message", onMessage)
    try {
      if (mode === "iframe") {
        window.parent.postMessage(
          { type: REQUEST_TYPE, id, sessionIds },
          "*"
        )
        return
      }
      const params = new URLSearchParams({
        tether_action: "session_restore",
        request_id: id,
        payload: JSON.stringify({ sessionIds }),
      })
      window.location.hash = params.toString()
    } catch (err) {
      settled = true
      cleanup()
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Ask the host to restore the given sessions, chunked so neither an overlong
 * hash nor a single oversized request can carry the whole batch at once.
 *
 * Returns `unsupported` only when the very first chunk is rejected as an
 * unknown operation (an older Node); once anything was restored, a later
 * `unsupported` becomes a hard error so the caller never silently re-imports
 * sessions the host already handled.
 */
export async function restoreTetherLinkedSessions(
  sessionIds: string[]
): Promise<TetherRestoreOutcome> {
  const ids = sanitizeSessionIds(sessionIds)
  if (ids.length === 0) return { status: "restored", restored: [] }
  const restored: TetherRestoredSession[] = []
  const seen = new Set<string>()
  for (let index = 0; index < ids.length; index += RESTORE_CHUNK) {
    const chunk = ids.slice(index, index + RESTORE_CHUNK)
    const outcome = await requestChunk(chunk)
    if (outcome.status === "unsupported") {
      if (restored.length === 0) return outcome
      throw new Error("Tether session restore bridge became unavailable")
    }
    for (const item of outcome.restored) {
      if (seen.has(item.externalId)) continue
      seen.add(item.externalId)
      restored.push(item)
    }
  }
  return { status: "restored", restored }
}

// Register eagerly so the capability probe sent during page load is answered
// before the user ever reaches the import, which may be much later.
if (typeof window !== "undefined") ensureListening()