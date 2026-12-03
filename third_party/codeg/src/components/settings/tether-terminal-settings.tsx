"use client"

import { useEffect, useState } from "react"
import { getSystemTerminalSettings, updateSystemTerminalSettings } from "@/lib/api"
import type { SystemTerminalSettings } from "@/lib/types"
import { SettingCard, SettingRow } from "@/components/shared/setting-card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

const shells = [
  ["system", "系统默认"], ["pwsh", "PowerShell 7"], ["powershell", "Windows PowerShell"],
  ["cmd", "CMD"], ["bash", "Bash"], ["zsh", "Zsh"], ["custom", "自定义路径"],
] as const
const isCustom = (shell: string | null) => !!shell && !shells.some(([id]) => id === shell)

export function TetherTerminalSettings({ previous }: { previous: Partial<SystemTerminalSettings> }) {
  const [saved, setSaved] = useState<SystemTerminalSettings | null>(null)
  const [custom, setCustom] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    void getSystemTerminalSettings().then((settings) => {
      if (!active) return
      setSaved(settings)
      setCustom(isCustom(settings.default_shell) ? settings.default_shell : null)
      setError("")
    }, () => { if (active) setError("无法读取目标终端设置。") })
    return () => { active = false }
  }, [retry])

  const save = async (patch: Partial<SystemTerminalSettings>) => {
    if (!saved || busy) return
    setBusy(true)
    setError("")
    try {
      const next = { ...saved, ...patch }
      await updateSystemTerminalSettings(next)
      const receipt = await getSystemTerminalSettings()
      setSaved(receipt)
      setCustom(isCustom(receipt.default_shell) ? receipt.default_shell : null)
      if (receipt.default_shell !== next.default_shell ||
          receipt.colorize_command_output !== next.colorize_command_output) setError("目标的设置与保存值不同。")
    } catch {
      setError("未能确认目标已保存，请重试。")
    } finally {
      setBusy(false)
    }
  }

  if (!saved) return error ? <div role="alert" className="space-x-2 text-sm">
    <span>{error}</span><Button size="sm" variant="outline" onClick={() => setRetry(retry + 1)}>重试</Button>
  </div> : <p role="status" className="text-sm text-muted-foreground">正在读取目标设置…</p>

  const previousDiffers = Object.entries(previous).some(([key, value]) => saved[key as keyof SystemTerminalSettings] !== value)
  return (
    <div className="space-y-3">
      <SettingCard>
        <SettingRow title="默认终端 Shell" control={
          <Select value={custom !== null ? "custom" : saved.default_shell || "system"} disabled={busy}
            onValueChange={(value) => value === "custom" ? setCustom(saved.default_shell || "") :
              void save({ default_shell: value === "system" ? null : value })}>
            <SelectTrigger aria-label="默认终端 Shell"><SelectValue /></SelectTrigger>
            <SelectContent>{shells.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>
        }>
          {custom !== null && <div className="flex gap-2">
            <Input aria-label="终端 Shell 可执行文件路径" placeholder="可执行文件绝对路径"
              value={custom} onChange={(event) => setCustom(event.target.value)} disabled={busy} />
            <Button size="sm" variant="outline"
              disabled={busy || !/^(?:[A-Za-z]:[\\/]|[\\]{2}|\/)[^\r\n\0]+$/.test(custom.trim())}
              onClick={() => void save({ default_shell: custom.trim() })}>保存</Button>
          </div>}
        </SettingRow>
        <SettingRow title="命令输出着色" control={
          <Switch aria-label="命令输出着色" disabled={busy} checked={saved.colorize_command_output}
            onCheckedChange={(enabled) => void save({ colorize_command_output: enabled })} />
        } />
      </SettingCard>
      {previousDiffers && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => void save(previous)}>应用旧版设置</Button>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
