import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ImportSelectedResult, SelectedSessionKey } from "@/lib/types"

/**
 * `importSelectedSessions` normally forwards every selection to the Node. In
 * Tether it must first relink DeepSeek sessions to their original project, so
 * restoring a soft-deleted session does not make the upstream importer create a
 * duplicate folder. These tests pin the batch split, the merged tally, and the
 * one case allowed to fall back (an older Node that does not know the fs op).
 */

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  enabled: false,
  restore: vi.fn(),
}))

vi.mock("@/lib/transport", () => ({
  getTransport: () => ({ call: mocks.call }),
  getShellTransport: () => ({ call: vi.fn() }),
  isDesktop: () => false,
  isRemoteDesktopMode: () => false,
  getActiveRemoteConnectionId: () => null,
  notifyRemoteDesktopUnauthorized: vi.fn(),
}))

vi.mock("@/lib/tether-session-restore", () => ({
  hasTetherSessionRestoreBridge: () => mocks.enabled,
  restoreTetherLinkedSessions: mocks.restore,
}))

import { importSelectedSessions } from "./api"

function selection(agentType: SelectedSessionKey["agentType"], externalId: string) {
  return { agentType, externalId }
}

function emptyImport(
  overrides: Partial<ImportSelectedResult> = {}
): ImportSelectedResult {
  return {
    imported: 0,
    updated: 0,
    skipped: 0,
    restored: 0,
    not_found: 0,
    failed: 0,
    created_folders: 0,
    folders: [],
    errors: [],
    ...overrides,
  }
}

beforeEach(() => {
  mocks.call.mockReset()
  mocks.restore.mockReset()
  mocks.enabled = false
})

describe("importSelectedSessions without the host bridge", () => {
  it("sends the untouched batch when the host advertises no bridge", async () => {
    const selections = [selection("deepseek", "s1"), selection("claude_code", "c1")]
    mocks.call.mockResolvedValue(emptyImport({ imported: 2 }))

    const result = await importSelectedSessions(selections)

    expect(mocks.restore).not.toHaveBeenCalled()
    expect(mocks.call).toHaveBeenCalledWith("import_selected_sessions", {
      selections,
    })
    expect(result.imported).toBe(2)
  })
})

describe("importSelectedSessions with the host bridge", () => {
  it("asks only for DeepSeek ids and imports the rest", async () => {
    const selections = [
      selection("deepseek", "d1"),
      selection("deepseek", "d2"),
      selection("claude_code", "c1"),
    ]
    mocks.enabled = true
    mocks.restore.mockResolvedValue({
      status: "restored",
      restored: [{ externalId: "d1", folderId: 7, path: "/work/app" }],
    })
    mocks.call.mockResolvedValue(
      emptyImport({ imported: 2, updated: 1, folders: [] })
    )

    const result = await importSelectedSessions(selections)

    expect(mocks.restore).toHaveBeenCalledWith(["d1", "d2"])
    expect(mocks.call).toHaveBeenCalledWith("import_selected_sessions", {
      selections: [selection("deepseek", "d2"), selection("claude_code", "c1")],
    })
    // The restored session is folded into the upstream tally instead of being
    // imported again.
    expect(result.imported).toBe(2)
    expect(result.updated).toBe(1)
    expect(result.restored).toBe(1)
    expect(result.folders).toEqual([
      {
        path: "/work/app",
        folder_id: 7,
        created: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        restored: 1,
      },
    ])
  })

  it("merges restored and imported tallies for the same folder", async () => {
    mocks.enabled = true
    mocks.restore.mockResolvedValue({
      status: "restored",
      restored: [{ externalId: "d1", folderId: 7, path: "/work/app" }],
    })
    mocks.call.mockResolvedValue(
      emptyImport({
        imported: 1,
        folders: [
          {
            path: "/work/app",
            folder_id: 7,
            created: false,
            imported: 1,
            updated: 0,
            skipped: 0,
            restored: 0,
          },
        ],
      })
    )

    const result = await importSelectedSessions([
      selection("deepseek", "d1"),
      selection("deepseek", "d2"),
    ])

    expect(mocks.call).toHaveBeenCalledWith("import_selected_sessions", {
      selections: [selection("deepseek", "d2")],
    })
    // One folder row, not two: the restored tally folds into the imported one.
    expect(result.folders).toHaveLength(1)
    expect(result.folders[0]).toMatchObject({
      folder_id: 7,
      imported: 1,
      restored: 1,
    })
    expect(result.imported).toBe(1)
    expect(result.restored).toBe(1)
  })

  it("skips the upstream import when every selection was restored", async () => {
    mocks.enabled = true
    mocks.restore.mockResolvedValue({
      status: "restored",
      restored: [{ externalId: "d1", folderId: 7, path: "/work/app" }],
    })

    const result = await importSelectedSessions([selection("deepseek", "d1")])

    expect(mocks.call).not.toHaveBeenCalled()
    expect(result.restored).toBe(1)
    expect(result.imported).toBe(0)
    expect(result.folders[0]).toMatchObject({ folder_id: 7, restored: 1 })
  })

  it("falls back to the full batch only when the Node does not know the op", async () => {
    const selections = [selection("deepseek", "d1")]
    mocks.enabled = true
    mocks.restore.mockResolvedValue({ status: "unsupported" })
    mocks.call.mockResolvedValue(emptyImport({ imported: 1 }))

    const result = await importSelectedSessions(selections)

    expect(mocks.call).toHaveBeenCalledWith("import_selected_sessions", {
      selections,
    })
    expect(result.imported).toBe(1)
  })

  it("does not re-import anything when the restore fails unconfirmed", async () => {
    const selections = [selection("deepseek", "d1")]
    mocks.enabled = true
    mocks.restore.mockRejectedValue(new Error("bridge timed out"))

    await expect(importSelectedSessions(selections)).rejects.toThrow(
      /timed out/
    )
    // The write may have landed; a second upstream import would duplicate it.
    expect(mocks.call).not.toHaveBeenCalled()
  })

  it("merges an upstream failure without retrying the restored batch", async () => {
    const selections = [selection("deepseek", "d1"), selection("claude_code", "c1")]
    mocks.enabled = true
    mocks.restore.mockResolvedValue({
      status: "restored",
      restored: [{ externalId: "d1", folderId: 7, path: "/work/app" }],
    })
    mocks.call.mockResolvedValue(
      emptyImport({ imported: 1, failed: 1, errors: ["boom"] })
    )

    const result = await importSelectedSessions(selections)

    expect(mocks.call).toHaveBeenCalledTimes(1)
    expect(result.restored).toBe(1)
    expect(result.failed).toBe(1)
  })
})