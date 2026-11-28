/**
 * The tab view's agent pickers lock once the tab is bound to a conversation
 * row — a saved conversation keeps the agent it was created with — and never
 * because the agent is still connecting: a draft can be switched while its
 * first agent spawns, and `connect()` replaces the abandoned attempt with the
 * agent picked last.
 *
 * `ConversationTabView` is too heavy to render here (see
 * tab-first-show-auto-connect.test.tsx), so this pins the wiring in its source.
 * The canvas card's picker is covered by a render test of its own
 * (canvas-conversation-surface.test.tsx).
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("ConversationTabView agent pickers", () => {
  const panel = readFileSync(
    resolve(
      process.cwd(),
      "src/components/conversations/conversation-detail-panel.tsx"
    ),
    "utf8"
  )
  const pickers = panel.match(/<AgentSelector\b[\s\S]*?\/>/g) ?? []

  it("removes legacy inline AgentSelector strips in favor of the unified Agent chip", () => {
    expect(pickers).toHaveLength(0)
    expect(panel).toContain("openAgentsHome(")
  })

  it("keeps unbound draft routing bound safely to active conversation tabs", () => {
    expect(panel).toContain("dbConversationId != null")
  })
})
