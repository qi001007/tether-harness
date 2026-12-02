"use client"

import { lazy, Suspense, useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  isContextSettingsPanel,
  TETHER_CONTEXT_SETTINGS,
  type ContextSettingsPanel,
} from "@/lib/tether-settings-routing"

const sections = {
  experts: [lazy(() => import("./experts-settings").then((m) => ({ default: m.ExpertsBody }))), "experts"],
  science: [lazy(() => import("./science-settings").then((m) => ({ default: m.ScienceBody }))), "science"],
  "office-tools": [lazy(() => import("./office-tools-settings").then((m) => ({ default: m.OfficeToolsBody }))), "office_tools"],
  "computer-use": [lazy(() => import("./computer-use-settings").then((m) => ({ default: m.ComputerUseSettings }))), "computer_use"],
  "version-control": [lazy(() => import("./version-control-settings").then((m) => ({ default: m.VersionControlSettings }))), "version_control"],
} as const

export function WorkspaceContextSettings() {
  const [panel, setPanel] = useState<ContextSettingsPanel | null>(null)
  useEffect(() => {
    const url = new URL(window.location.href)
    const initial = url.searchParams.get("tether_context_settings")
    if (isContextSettingsPanel(initial)) {
      setPanel(initial)
      url.searchParams.delete("tether_context_settings")
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash)
    }
    const handle = (event: Event) => {
      const { detail } = event as CustomEvent
      if (!isContextSettingsPanel(detail)) return
      event.preventDefault()
      setPanel(detail)
    }
    window.addEventListener(TETHER_CONTEXT_SETTINGS, handle)
    return () => window.removeEventListener(TETHER_CONTEXT_SETTINGS, handle)
  }, [])
  if (!panel) return null
  const [Section, title] = sections[panel]
  return (
    <Dialog open onOpenChange={(open) => { if (!open) setPanel(null) }}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] max-w-5xl overflow-y-auto">
        <ContextSettingsTitle title={title} />
        <Suspense>
          <Section />
        </Suspense>
      </DialogContent>
    </Dialog>
  )
}

function ContextSettingsTitle({ title }: { title: (typeof sections)[ContextSettingsPanel][1] }) {
  const t = useTranslations("SettingsShell.nav")
  return <DialogTitle>{t(title)}</DialogTitle>
}
