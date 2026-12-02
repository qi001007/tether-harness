"use client"

import { Suspense, useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { legacySettingsDestination } from "@/lib/tether-settings-routing"

function RedirectSettings({ section }: { section: "agents" | "general" }) {
  const router = useRouter()
  const params = useSearchParams()
  useEffect(() => {
    router.replace(legacySettingsDestination(section, params.toString()))
  }, [params, router, section])
  return null
}

export function LegacySettingsRoute({ section }: { section: "agents" | "general" }) {
  return (
    <Suspense>
      <RedirectSettings section={section} />
    </Suspense>
  )
}
