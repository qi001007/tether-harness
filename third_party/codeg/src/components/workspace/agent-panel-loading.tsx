import { cn } from "@/lib/utils"

/** Keeps a neutral set of rows in the layout while an Agent panel loads. */
export function AgentPanelLoading({
  label,
  compact = false,
  className,
}: {
  label: string
  compact?: boolean
  className?: string
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn("space-y-3 rounded-[10px] p-4", className)}
    >
      <div aria-hidden className="h-3 w-32 max-w-full rounded bg-foreground/10" />
      {!compact && (
        <>
          <div aria-hidden className="h-8 w-full rounded-[6px] bg-foreground/5" />
          <div aria-hidden className="h-8 w-4/5 rounded-[6px] bg-foreground/5" />
        </>
      )}
    </div>
  )
}
