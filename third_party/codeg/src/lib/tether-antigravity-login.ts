import type { AntigravityLoginOutcome, AntigravityLoginStart } from "@/lib/api"
import { getServerBaseUrl, getTransport } from "@/lib/transport"

type Challenge = Extract<AntigravityLoginStart, { alreadySignedIn: false }>

declare global {
  interface Window {
    __tetherAntigravityBrowser?: {
      open(request: { authorization: string; redirectUri: string }): Promise<boolean>
    }
  }
}

export function tetherAntigravityLoginScope() {
  const transport = getTransport()
  const endpoint = getServerBaseUrl()
  return {
    isCurrent: () => transport === getTransport() && endpoint === getServerBaseUrl(),
    platform: () => transport.call<string>("acp_current_platform", {}),
    start: (methodId: string) => transport.call<AntigravityLoginStart>(
      "acp_antigravity_login_start", { methodId }, { timeoutMs: 180_000 }
    ),
    finish: (handle: string, redirect: string) => transport.call<AntigravityLoginOutcome>(
      "acp_antigravity_login_finish", { handle, redirect }, { timeoutMs: 240_000 }
    ),
    cancel: (handle: string) => transport.call<void>("acp_antigravity_login_cancel", { handle }),
  }
}

function boundChallenge(challenge: Challenge): { redirect: URL; state: string } | null {
  try {
    const authorization = new URL(challenge.authUrl)
    const redirect = new URL(challenge.redirectUri)
    const state = authorization.searchParams.get("state")
    if (authorization.origin !== "https://accounts.google.com"
        || !["/o/oauth2/auth", "/o/oauth2/v2/auth"].includes(authorization.pathname)
        || authorization.username || authorization.password || authorization.hash
        || authorization.searchParams.getAll("client_id").length !== 1
        || !authorization.searchParams.get("client_id")?.endsWith(".apps.googleusercontent.com")
        || authorization.searchParams.getAll("response_type").length !== 1
        || authorization.searchParams.get("response_type") !== "code"
        || authorization.searchParams.getAll("redirect_uri").length !== 1
        || authorization.searchParams.get("redirect_uri") !== redirect.href
        || authorization.searchParams.getAll("state").length !== 1 || !state
        || redirect.protocol !== "http:" || redirect.hostname !== "127.0.0.1"
        || !redirect.port || redirect.pathname !== "/" || redirect.search || redirect.hash
        || redirect.username || redirect.password) return null
    return { redirect, state }
  } catch (_) { return null }
}

export function isBoundAntigravityChallenge(challenge: Challenge): boolean {
  return boundChallenge(challenge) !== null
}

export function antigravityCallback(challenge: Challenge, input: string): string | null {
  const allowed = boundChallenge(challenge)
  if (!allowed || input.length > 8192) return null
  try {
    const pasted = new URL(input.trim())
    if (pasted.origin !== allowed.redirect.origin || pasted.pathname !== allowed.redirect.pathname
        || pasted.username || pasted.password || pasted.hash
        || pasted.searchParams.getAll("state").length !== 1
        || pasted.searchParams.get("state") !== allowed.state) return null
    const codes = pasted.searchParams.getAll("code")
    const errors = pasted.searchParams.getAll("error")
    if (codes.length === 1 && codes[0] && codes[0].length <= 2048 && errors.length === 0) {
      allowed.redirect.searchParams.set("code", codes[0])
    } else if (errors.length === 1 && errors[0] === "access_denied" && codes.length === 0) {
      allowed.redirect.searchParams.set("error", "access_denied")
    } else return null
    allowed.redirect.searchParams.set("state", allowed.state)
    return allowed.redirect.href
  } catch (_) { return null }
}
