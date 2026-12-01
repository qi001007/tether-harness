"use client"

import { Suspense } from "react"
import { useTranslations } from "next-intl"
import { AcpAgentSettings } from "@/components/settings/acp-agent-settings"

export default function SettingsAgentsPage() {
  const t = useTranslations("SettingsPages")

  return (
    <Suspense
      fallback={
        <div className="p-3 text-sm text-muted-foreground md:p-4">
          {t("agentsLoading")}
        </div>
      }
    >
      <AcpAgentSettings />
    </Suspense>
  )
}
