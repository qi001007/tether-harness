"use client"

import { useEffect, useEffectEvent, useId, useRef, useState } from "react"
import {
  Bug,
  GitFork,
  ListChecks,
  MessageSquare,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  readWorkModes,
  saveWorkModes,
  type WorkMode,
} from "@/lib/tether-work-modes"
import { cn } from "@/lib/utils"

const SUPER_ID = "super"
const BUILTIN_MODE_IDS = new Set([
  "default",
  "plan",
  "debug",
  "subagent",
  SUPER_ID,
])
const WORKERS_STORAGE_PREFIX = "tether.work-modes.workers"

const COPY = {
  zh: {
    mode: "工作模式",
    settings: "编辑工作模式",
    editTitle: "工作模式",
    name: "名称",
    instructions: "系统提示词",
    instructionsPlaceholder: "可选",
    add: "新增模式",
    remove: "删除",
    workers: "执行者",
    masterHint: "主控为当前选中的 Agent",
    noWorkers: "暂无可用 Agent",
    customName: "自定义模式",
  },
  en: {
    mode: "Work mode",
    settings: "Edit work modes",
    editTitle: "Work modes",
    name: "Name",
    instructions: "System instructions",
    instructionsPlaceholder: "Optional",
    add: "Add mode",
    remove: "Delete",
    workers: "Workers",
    masterHint: "The selected agent stays in control",
    noWorkers: "No agents available",
    customName: "Custom mode",
  },
} as const

type WorkModePickerProps = {
  value: WorkMode
  onChange: (mode: WorkMode) => void
  agents: { id: string; name: string }[]
  projectKey: string
  zh: boolean
}

function workersStorageKey(projectKey: string) {
  return `${WORKERS_STORAGE_PREFIX}:${projectKey}`
}

function readStoredWorkers(projectKey: string): string[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(workersStorageKey(projectKey))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return Array.from(
      new Set(parsed.filter((id): id is string => typeof id === "string"))
    )
  } catch {
    return []
  }
}

function writeStoredWorkers(projectKey: string, workers: string[]) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(
      workersStorageKey(projectKey),
      JSON.stringify(workers)
    )
  } catch {
    // Keep the in-memory selection when storage is unavailable.
  }
}

function ModeGlyph({ id, className }: { id: string; className?: string }) {
  switch (id) {
    case "default":
      return <MessageSquare aria-hidden className={className} />
    case "plan":
      return <ListChecks aria-hidden className={className} />
    case "debug":
      return <Bug aria-hidden className={className} />
    case "subagent":
      return <GitFork aria-hidden className={className} />
    case SUPER_ID:
      return <Users aria-hidden className={className} />
    default:
      return <SlidersHorizontal aria-hidden className={className} />
  }
}

export function WorkModePicker({
  value,
  onChange,
  agents,
  projectKey,
  zh,
}: WorkModePickerProps) {
  const text = zh ? COPY.zh : COPY.en
  const [modes, setModes] = useState<WorkMode[]>(() => readWorkModes(zh))
  const [workerOverride, setWorkerOverride] = useState<{
    projectKey: string
    workers: string[]
  } | null>(null)
  const [editing, setEditing] = useState(false)
  const panelId = useId()
  const pendingFocusRef = useRef<string | null>(null)

  const selected =
    modes.find((mode) => mode.id === value.id) ?? modes[0] ?? value
  const selectedId = modes.some((mode) => mode.id === selected.id)
    ? selected.id
    : ""
  const workers =
    workerOverride?.projectKey === projectKey
      ? workerOverride.workers
      : readStoredWorkers(projectKey)

  const reportProjectWorkers = useEffectEvent(() => {
    if (selected.id !== SUPER_ID) return
    const superMode = modes.find((mode) => mode.id === SUPER_ID)
    if (superMode) {
      onChange({ ...superMode, workers: readStoredWorkers(projectKey) })
    }
  })

  useEffect(() => {
    reportProjectWorkers()
  }, [projectKey])

  useEffect(() => {
    // Locale switches re-read localized built-ins and saved overrides.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setModes(readWorkModes(zh))
  }, [zh])

  const labelFor = (mode: WorkMode) => mode.name.trim() || mode.id

  const mergeWorkers = (mode: WorkMode, nextWorkers = workers): WorkMode =>
    mode.id === SUPER_ID ? { ...mode, workers: [...nextWorkers] } : mode

  const commit = (next: WorkMode[]) => {
    setModes(next)
    saveWorkModes(next)
  }

  const updateMode = (id: string, patch: Partial<WorkMode>) => {
    const next = modes.map((mode) =>
      mode.id === id ? { ...mode, ...patch } : mode
    )
    commit(next)
    if (id === selected.id) {
      const updated = next.find((mode) => mode.id === id)
      if (updated) onChange(mergeWorkers(updated))
    }
  }

  const addMode = () => {
    const id = `custom-${Date.now().toString(36)}`
    pendingFocusRef.current = id
    const added = { id, name: text.customName, instructions: "" }
    commit([...modes, added])
    onChange(added)
  }

  const removeMode = (id: string) => {
    if (BUILTIN_MODE_IDS.has(id)) return
    const next = modes.filter((mode) => mode.id !== id)
    commit(next)
    if (id === selected.id) {
      const fallback = next[0]
      if (fallback) onChange(mergeWorkers(fallback))
    }
  }

  const toggleWorker = (agentId: string, checked: boolean) => {
    const nextWorkers = checked
      ? Array.from(new Set([...workers, agentId]))
      : workers.filter((id) => id !== agentId)
    setWorkerOverride({ projectKey, workers: nextWorkers })
    writeStoredWorkers(projectKey, nextWorkers)
    if (selected.id === SUPER_ID) {
      const superMode = modes.find((mode) => mode.id === SUPER_ID)
      if (superMode) onChange(mergeWorkers(superMode, nextWorkers))
    }
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <div className="inline-flex max-w-full flex-wrap items-center gap-1.5">
        <div
          role="radiogroup"
          aria-label={text.mode}
          className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-[10px] bg-background/60 p-1"
        >
          {modes.map((mode) => {
            const active = mode.id === selectedId
            return (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={labelFor(mode)}
                onClick={() => onChange(mergeWorkers(mode))}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition-colors",
                  active
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <ModeGlyph id={mode.id} className="size-3.5 shrink-0" />
                <span className="max-w-[9rem] truncate">{labelFor(mode)}</span>
              </button>
            )
          })}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={text.settings}
          title={text.settings}
          aria-controls={panelId}
          aria-expanded={editing}
          onClick={() => setEditing((prev) => !prev)}
          className="size-8 rounded-[6px] text-muted-foreground hover:text-foreground"
        >
          <Settings2 aria-hidden className="size-3.5" />
        </Button>
      </div>

      {editing ? (
        <div
          id={panelId}
          role="group"
          aria-label={text.editTitle}
          className="grid w-full min-w-0 gap-4 rounded-[10px] bg-background/70 p-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <ModeGlyph id={selected.id} className="size-4 text-muted-foreground" />
            <Input
              key={selected.id}
              ref={(node) => {
                if (node && pendingFocusRef.current === selected.id) {
                  pendingFocusRef.current = null
                  node.focus({ preventScroll: true })
                  node.select()
                }
              }}
              value={selected.name}
              aria-label={text.name}
              onChange={event => updateMode(selected.id, { name: event.target.value })}
              className="h-8 w-auto min-w-24 flex-1"
            />
            <Button type="button" variant="ghost" size="sm" onClick={addMode}>
              <Plus aria-hidden className="size-4" />{text.add}
            </Button>
            {!BUILTIN_MODE_IDS.has(selected.id) && (
              <Button type="button" variant="ghost" size="icon-sm" aria-label={text.remove}
                onClick={() => removeMode(selected.id)}>
                <Trash2 aria-hidden className="size-4" />
              </Button>
            )}
          </div>
          <label className="grid min-w-0 gap-2 text-xs font-medium text-muted-foreground">
            {text.instructions}
            <Textarea
              value={selected.instructions}
              onChange={event => updateMode(selected.id, { instructions: event.target.value })}
              placeholder={text.instructionsPlaceholder}
              className={cn("field-sizing-fixed min-w-0 resize-y rounded-[6px] bg-background px-4 py-3 text-sm leading-6 font-normal text-foreground",
                selected.id === SUPER_ID ? "h-[clamp(18rem,40vh,32rem)]" : "h-40")}
            />
          </label>
          {selected.id === SUPER_ID && (
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">{text.workers}</legend>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-x-4 gap-y-2">
                {agents.map(agent => (
                  <label key={agent.id} className="flex min-w-0 items-center gap-2 text-xs">
                    <Checkbox checked={workers.includes(agent.id)} aria-label={agent.name || agent.id}
                      onCheckedChange={state => toggleWorker(agent.id, state === true)} />
                    <span className="truncate">{agent.name || agent.id}</span>
                  </label>
                ))}
                {!agents.length && <span className="text-xs text-muted-foreground">{text.noWorkers}</span>}
              </div>
            </fieldset>
          )}
        </div>
      ) : null}
    </div>
  )
}