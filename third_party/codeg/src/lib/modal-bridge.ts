export interface ConfirmModalOptions {
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: "default" | "destructive"
}

export interface PromptModalOptions {
  title: string
  description?: string
  placeholder?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
}

export type ActiveModalRequest =
  | {
      id: number
      kind: "confirm"
      options: ConfirmModalOptions
      resolve: (confirmed: boolean) => void
    }
  | {
      id: number
      kind: "prompt"
      options: PromptModalOptions
      resolve: (value: string | null) => void
    }

export interface ModalBridgeSnapshot {
  active: ActiveModalRequest | null
  open: boolean
}

const EXIT_ANIMATION_MS = 160

let nextRequestId = 1
let hostCount = 0
let exitTimer: ReturnType<typeof setTimeout> | null = null
const queue: ActiveModalRequest[] = []
const listeners = new Set<() => void>()

let snapshot: ModalBridgeSnapshot = {
  active: null,
  open: false,
}

function notify() {
  for (const listener of [...listeners]) listener()
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function clearExitTimer() {
  if (exitTimer !== null) {
    clearTimeout(exitTimer)
    exitTimer = null
  }
}

function advanceQueue() {
  clearExitTimer()
  const next = queue.shift() ?? null
  snapshot = next ? { active: next, open: true } : { active: null, open: false }
  notify()
}

function enqueueRequest(request: ActiveModalRequest) {
  if (!snapshot.active || !snapshot.open) {
    clearExitTimer()
    snapshot = { active: request, open: true }
    notify()
    return
  }
  queue.push(request)
}

export function subscribeModalBridge(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getModalBridgeSnapshot(): ModalBridgeSnapshot {
  return snapshot
}

function cancelPendingRequest(request: ActiveModalRequest) {
  if (request.kind === "confirm") {
    request.resolve(false)
  } else {
    request.resolve(null)
  }
}

export function registerModalHost(): () => void {
  hostCount += 1
  return () => {
    hostCount = Math.max(0, hostCount - 1)
    if (hostCount === 0) {
      clearExitTimer()
      if (snapshot.active) {
        const active = snapshot.active
        snapshot = { active: null, open: false }
        cancelPendingRequest(active)
      }
      while (queue.length > 0) {
        cancelPendingRequest(queue.shift()!)
      }
      notify()
    }
  }
}

export function resolveActiveModal(result: boolean | string | null) {
  const current = snapshot.active
  if (!current || !snapshot.open) return

  if (current.kind === "confirm") {
    current.resolve(Boolean(result))
  } else {
    current.resolve(typeof result === "string" ? result : null)
  }

  snapshot = { active: current, open: false }
  notify()

  clearExitTimer()
  if (prefersReducedMotion()) {
    advanceQueue()
  } else {
    exitTimer = setTimeout(() => {
      exitTimer = null
      advanceQueue()
    }, EXIT_ANIMATION_MS)
  }
}

export function requestConfirm(options: ConfirmModalOptions): Promise<boolean> {
  if (hostCount === 0) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    enqueueRequest({
      id: nextRequestId++,
      kind: "confirm",
      options,
      resolve,
    })
  })
}

export function requestPrompt(
  options: PromptModalOptions
): Promise<string | null> {
  if (hostCount === 0) {
    return Promise.resolve(null)
  }
  return new Promise<string | null>((resolve) => {
    enqueueRequest({
      id: nextRequestId++,
      kind: "prompt",
      options,
      resolve,
    })
  })
}

export function resetModalBridgeForTests() {
  clearExitTimer()
  if (snapshot.active) {
    const active = snapshot.active
    snapshot = { active: null, open: false }
    cancelPendingRequest(active)
  }
  while (queue.length > 0) {
    cancelPendingRequest(queue.shift()!)
  }
  notify()
}
