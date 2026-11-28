"use client"

import { CircleAlert, KeyRound, SlidersHorizontal } from "lucide-react"
import { useTranslations } from "next-intl"
import { useOptionalWorkbenchRoute } from "@/contexts/workbench-route-context"

const DEEPSEEK_PROVIDER_ERROR_RE =
  /deepseek-account|deepseek-official|no adapter registered for provider|no API key for provider route|DEEPSEEK_API_KEY/i

/**
 * A turn that FAILED, in the agent's own words ("stream disconnected before
 * completion: …", "API Error: 503 …"), as one muted line where the reply would
 * have been — never as a reply bubble, which would put the error in the
 * model's mouth. Live it is the failure the adapter reported; reopened, the
 * record the agent wrote of it.
 */
export function TurnErrorPart({ message }: { message: string }) {
  const t = useTranslations("Folder.chat.messageList")
  const workbenchRoute = useOptionalWorkbenchRoute()
  const isDeepSeekProviderError = DEEPSEEK_PROVIDER_ERROR_RE.test(message)

  return (
    <div role="note" data-testid="turn-error" className="space-y-1.5">
      <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <CircleAlert className="mt-px size-3.5 shrink-0 text-destructive/70" />
        <p className="min-w-0 whitespace-pre-wrap wrap-break-word">
          {t("turnFailed", { message })}
        </p>
      </div>
      {isDeepSeekProviderError && workbenchRoute && (
        <div className="flex flex-wrap items-center gap-1.5 pl-5 text-xs">
          <button
            type="button"
            onClick={() =>
              workbenchRoute.openAgentsHome({
                agentType: "deepseek",
                configTab: "agent",
              })
            }
            className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-foreground/90 transition-colors hover:bg-muted"
          >
            <KeyRound className="size-3" />
            配置 DeepSeek Key
          </button>
          <button
            type="button"
            onClick={() =>
              workbenchRoute.openAgentsHome({
                agentType: "deepseek",
                configTab: "providers",
              })
            }
            className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-foreground/90 transition-colors hover:bg-muted"
          >
            <SlidersHorizontal className="size-3" />
            模型配置
          </button>
        </div>
      )}
    </div>
  )
}
