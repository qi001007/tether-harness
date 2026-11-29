import { cn } from "@/lib/utils"

function resolveBrandStyle(key: string): {
  kind:
    | "github"
    | "git"
    | "database"
    | "browser"
    | "files"
    | "chat"
    | "cloud"
    | "search"
    | "memory"
    | "design"
    | "default"
  tone: string
} {
  if (key.includes("github") || key.includes("gitlab")) {
    return { kind: "github", tone: "bg-slate-500/12 text-slate-700 dark:text-slate-200" }
  }
  if (/\bgit\b|git-/.test(key)) {
    return { kind: "git", tone: "bg-orange-500/12 text-orange-600 dark:text-orange-400" }
  }
  if (
    /postgres|sqlite|mysql|supabase|redis|mongo|prisma|sql|database|\bdb\b/.test(key)
  ) {
    return { kind: "database", tone: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400" }
  }
  if (
    /browser|chrome|playwright|puppeteer|fetch|http|firecrawl|crawl|web/.test(key)
  ) {
    return { kind: "browser", tone: "bg-sky-500/12 text-sky-600 dark:text-sky-400" }
  }
  if (/file|fs\b|filesystem|folder|drive|obsidian|notion|doc/.test(key)) {
    return { kind: "files", tone: "bg-amber-500/12 text-amber-600 dark:text-amber-400" }
  }
  if (/slack|discord|lark|feishu|mail|gmail|telegram|message/.test(key)) {
    return { kind: "chat", tone: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400" }
  }
  if (/docker|k8s|kubernetes|aws|cloudflare|vercel|netlify|cloud/.test(key)) {
    return { kind: "cloud", tone: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-400" }
  }
  if (/figma|design|canvas|ui\b|excalidraw/.test(key)) {
    return { kind: "design", tone: "bg-pink-500/12 text-pink-600 dark:text-pink-400" }
  }
  if (/memory|context|sequential|think|brain/.test(key)) {
    return { kind: "memory", tone: "bg-violet-500/12 text-violet-600 dark:text-violet-400" }
  }
  if (/search|pubmed|arxiv|brave|tavily|exa|wiki/.test(key)) {
    return { kind: "search", tone: "bg-blue-500/12 text-blue-600 dark:text-blue-400" }
  }
  return { kind: "default", tone: "bg-primary/10 text-primary" }
}

/**
 * Vector SVG icon fallback for MCP servers & Marketplace cards when `iconUrl`
 * is missing or fails to load — replaces plain `"MCP"` text monograms.
 */
export function McpBrandIcon({
  name,
  serverId,
  className,
}: {
  name: string
  serverId?: string
  className?: string
}) {
  const key = `${name} ${serverId ?? ""}`.toLowerCase()
  const { kind, tone } = resolveBrandStyle(key)

  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-full w-full items-center justify-center rounded-md",
        tone,
        className
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[60%] w-[60%]"
      >
        {kind === "github" && (
          <>
            <path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
          </>
        )}
        {kind === "git" && (
          <>
            <circle cx="6" cy="6" r="2.5" />
            <circle cx="18" cy="6" r="2.5" />
            <circle cx="6" cy="18" r="2.5" />
            <path d="M6 8.5v7M18 8.5a6.5 6.5 0 0 1-6.5 6.5H8.5" />
          </>
        )}
        {kind === "database" && (
          <>
            <ellipse cx="12" cy="5.5" rx="7.5" ry="2.5" />
            <path d="M4.5 5.5v13c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5v-13" />
            <path d="M4.5 12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5" />
          </>
        )}
        {kind === "browser" && (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18" />
          </>
        )}
        {kind === "files" && (
          <>
            <path d="M20 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2Z" />
            <path d="M8 13h8" />
          </>
        )}
        {kind === "chat" && (
          <>
            <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" />
            <path d="M8 9h8M8 13h5" />
          </>
        )}
        {kind === "cloud" && (
          <path d="M6.5 19h11a4.5 4.5 0 0 0 .8-8.9A6 6 0 0 0 6.8 8.3 4 4 0 0 0 6.5 19Z" />
        )}
        {kind === "design" && (
          <>
            <rect x="3" y="3" width="8" height="8" rx="2" />
            <rect x="13" y="3" width="8" height="8" rx="4" />
            <rect x="3" y="13" width="8" height="8" rx="2" />
            <path d="M13 17h8M17 13v8" />
          </>
        )}
        {kind === "memory" && (
          <>
            <rect x="5" y="5" width="14" height="14" rx="3" />
            <path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
          </>
        )}
        {kind === "search" && (
          <>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </>
        )}
        {kind === "default" && (
          <>
            <path d="M12 22v-5" />
            <path d="M9 8V2M15 8V2" />
            <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
          </>
        )}
      </svg>
    </div>
  )
}
