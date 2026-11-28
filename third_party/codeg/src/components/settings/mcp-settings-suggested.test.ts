import { describe, expect, it } from "vitest"

import {
  SUGGESTED_SERVERS,
  redactMcpSpecForDisplay,
  restoreRedactedMcpSpec,
  specSummary,
} from "./mcp-settings"

/**
 * The one thing about a suggested server that is worth a test.
 *
 * A suggestion is codeg naming a package for someone who is adding a browser
 * tool by hand — which is exactly the person who cannot tell the official
 * `chrome-devtools-mcp` from the lookalikes the registry carries under the
 * same name and description with a different owner. So the package string is
 * not a detail to be tidied later: it is the whole value of offering the
 * button, and a well-meant edit to it is a supply-chain change.
 */
describe("suggested MCP servers", () => {
  it("names the official chrome-devtools package, exactly", () => {
    const chrome = SUGGESTED_SERVERS.find((s) => s.key === "chromeDevtools")
    expect(chrome).toBeDefined()
    expect(chrome!.spec.command).toBe("npx")
    expect(chrome!.spec.args).toEqual(["-y", "chrome-devtools-mcp@latest"])
    expect(chrome!.spec.type).toBe("stdio")
  })

  /** Every entry has to carry the sentence that says what it is and is not —
   *  a suggestion without one is an endorsement. */
  it("every suggestion explains itself", () => {
    expect(SUGGESTED_SERVERS.length).toBeGreaterThan(0)
    for (const suggested of SUGGESTED_SERVERS) {
      expect(suggested.note).toMatch(/^local\./)
      expect(suggested.id.trim()).not.toBe("")
      expect(suggested.label.trim()).not.toBe("")
    }
  })

  it("redacts env and header secrets in display JSON while restoring untouched secrets on save", () => {
    const rawSpec = {
      type: "http",
      url: "https://example.com/mcp",
      headers: {
        Authorization: "Bearer sk-real-secret-token-12345",
        "X-Custom": "plain-header",
      },
      env: {
        API_KEY: "super-secret-key",
        PUBLIC_MODE: "enabled",
      },
    }
    const display = redactMcpSpecForDisplay(rawSpec) as typeof rawSpec
    const serialized = JSON.stringify(display)
    expect(serialized).not.toContain("sk-real-secret-token-12345")
    expect(serialized).not.toContain("super-secret-key")
    expect(display.headers.Authorization).toBe("••••••••")
    expect(display.env.API_KEY).toBe("••••••••")

    // Editing another field preserves masked secrets; explicitly replacing a secret saves the new value.
    const edited = {
      ...display,
      headers: { ...display.headers, "X-Custom": "updated-header" },
      env: { ...display.env, API_KEY: "new-explicit-key" },
    }
    const restored = restoreRedactedMcpSpec(edited, rawSpec) as typeof rawSpec
    expect(restored.headers.Authorization).toBe("Bearer sk-real-secret-token-12345")
    expect(restored.headers["X-Custom"]).toBe("updated-header")
    expect(restored.env.API_KEY).toBe("new-explicit-key")
  })

  it("redacts URL query credentials, ?key=/--key args, and partial URL edits restore cleanly on save", () => {
    const urlSpec = {
      type: "http",
      url: "https://user:basic-pw@example.com/mcp?token=example-secret&key=second-secret&workspace=main",
    }
    const maskedUrlSpec = redactMcpSpecForDisplay(urlSpec) as typeof urlSpec
    expect(maskedUrlSpec.url).toBe(
      "https://user:••••••••@example.com/mcp?token=••••••••&key=••••••••&workspace=main"
    )
    expect(maskedUrlSpec.url).not.toContain("example-secret")
    expect(maskedUrlSpec.url).not.toContain("second-secret")
    expect(maskedUrlSpec.url).not.toContain("basic-pw")
    const summaryUrl = specSummary(urlSpec, ((k: string) => k) as never)
    expect(summaryUrl).not.toContain("example-secret")
    expect(summaryUrl).not.toContain("second-secret")
    expect(summaryUrl).toContain("••••••••")
    // Editing non-secret query parameter preserves masked token, key, and basic auth password on save.
    const partiallyEdited = {
      ...maskedUrlSpec,
      url: "https://user:••••••••@example.com/mcp?token=••••••••&key=••••••••&workspace=other",
    }
    const restoredPartial = restoreRedactedMcpSpec(
      partiallyEdited,
      urlSpec
    ) as typeof urlSpec
    expect(restoredPartial.url).toBe(
      "https://user:basic-pw@example.com/mcp?token=example-secret&key=second-secret&workspace=other"
    )

    const stdioSpec = {
      type: "stdio",
      command: "npx",
      args: [
        "-y",
        "pkg",
        "--api-key=cli-secret-one",
        "--token",
        "cli-secret-two",
        "--key",
        "cli-secret-three",
      ],
    }
    const maskedStdio = redactMcpSpecForDisplay(stdioSpec) as typeof stdioSpec
    const serializedStdio = JSON.stringify(maskedStdio)
    expect(serializedStdio).not.toContain("cli-secret-one")
    expect(serializedStdio).not.toContain("cli-secret-two")
    expect(serializedStdio).not.toContain("cli-secret-three")
    expect(maskedStdio.args).toEqual([
      "-y",
      "pkg",
      "--api-key=••••••••",
      "--token",
      "••••••••",
      "--key",
      "••••••••",
    ])
    const summaryStdio = specSummary(stdioSpec, ((k: string) => k) as never)
    expect(summaryStdio).not.toContain("cli-secret-one")
    expect(summaryStdio).not.toContain("cli-secret-two")
    expect(summaryStdio).not.toContain("cli-secret-three")
    expect(summaryStdio).toContain("••••••••")

    const editedStdio = {
      ...maskedStdio,
      args: [
        "-y",
        "pkg@latest",
        maskedStdio.args[2],
        "--token",
        maskedStdio.args[4],
        "--key",
        maskedStdio.args[6],
      ],
    }
    const restoredStdio = restoreRedactedMcpSpec(
      editedStdio,
      stdioSpec
    ) as typeof stdioSpec
    expect(restoredStdio.args).toEqual([
      "-y",
      "pkg@latest",
      "--api-key=cli-secret-one",
      "--token",
      "cli-secret-two",
      "--key",
      "cli-secret-three",
    ])
  })

  it("preserves basic-auth '$&' special chars, duplicate query params, and secrets across prepended CLI args", () => {
    const specialUrl = {
      type: "http",
      url: "https://user:p$&w@host.local/mcp?token=first-secret&token=second-secret&workspace=main",
    }
    const maskedSpecial = redactMcpSpecForDisplay(specialUrl) as typeof specialUrl
    expect(maskedSpecial.url).toBe(
      "https://user:••••••••@host.local/mcp?token=••••••••&token=••••••••&workspace=main"
    )
    const editedSpecial = {
      ...maskedSpecial,
      url: maskedSpecial.url.replace("workspace=main", "workspace=other"),
    }
    const restoredSpecial = restoreRedactedMcpSpec(
      editedSpecial,
      specialUrl
    ) as typeof specialUrl
    expect(restoredSpecial.url).toBe(
      "https://user:p$&w@host.local/mcp?token=first-secret&token=second-secret&workspace=other"
    )

    const origArgsSpec = {
      type: "stdio",
      command: "npx",
      args: ["--token", "demo-secret", "--api-key=inline-secret"],
    }
    const maskedArgsSpec = redactMcpSpecForDisplay(
      origArgsSpec
    ) as typeof origArgsSpec
    const insertedSpec = {
      ...maskedArgsSpec,
      args: ["-y", "new-pkg", ...maskedArgsSpec.args],
    }
    const restoredInserted = restoreRedactedMcpSpec(
      insertedSpec,
      origArgsSpec
    ) as typeof origArgsSpec
    expect(restoredInserted.args).toEqual([
      "-y",
      "new-pkg",
      "--token",
      "demo-secret",
      "--api-key=inline-secret",
    ])

    // Public URL before secret URL + editing first of two duplicate --token flags
    const mixedArgsSpec = {
      type: "stdio",
      command: "node",
      args: [
        "https://example.com/public",
        "https://host.local/mcp?token=secret",
        "--token",
        "first",
        "--token",
        "second",
      ],
    }
    const maskedMixed = redactMcpSpecForDisplay(
      mixedArgsSpec
    ) as typeof mixedArgsSpec
    expect(maskedMixed.args[1]).toBe("https://host.local/mcp?token=••••••••")
    const editedMixed = {
      ...maskedMixed,
      args: [
        maskedMixed.args[0],
        maskedMixed.args[1],
        "--token",
        "new-value",
        "--token",
        maskedMixed.args[5],
      ],
    }
    const restoredMixed = restoreRedactedMcpSpec(
      editedMixed,
      mixedArgsSpec
    ) as typeof mixedArgsSpec
    expect(restoredMixed.args).toEqual([
      "https://example.com/public",
      "https://host.local/mcp?token=secret",
      "--token",
      "new-value",
      "--token",
      "second",
    ])

    // Reordering same-origin URLs restores each URL's own secret; renamed or added URLs never receive another URL's token
    const twoUrlSpec = {
      type: "stdio",
      command: "node",
      args: [
        "https://alpha.local/mcp?token=alpha-secret",
        "https://beta.local/mcp?token=beta-secret",
      ],
    }
    const maskedTwoUrls = redactMcpSpecForDisplay(twoUrlSpec) as typeof twoUrlSpec
    const reorderedTwoUrls = restoreRedactedMcpSpec(
      {
        ...maskedTwoUrls,
        args: [maskedTwoUrls.args[1], maskedTwoUrls.args[0]],
      },
      twoUrlSpec
    ) as typeof twoUrlSpec
    expect(reorderedTwoUrls.args).toEqual([
      "https://beta.local/mcp?token=beta-secret",
      "https://alpha.local/mcp?token=alpha-secret",
    ])

    const editedOriginsAndAdded = restoreRedactedMcpSpec(
      {
        ...maskedTwoUrls,
        args: [
          "https://beta-renamed.local/mcp?token=••••••••",
          "https://alpha-renamed.local/mcp?token=••••••••",
          "https://new-host.local/mcp?token=••••••••",
        ],
      },
      twoUrlSpec
    ) as typeof twoUrlSpec
    expect(editedOriginsAndAdded.args).toEqual([
      "https://beta-renamed.local/mcp?token=••••••••",
      "https://alpha-renamed.local/mcp?token=••••••••",
      "https://new-host.local/mcp?token=••••••••",
    ])

    // Top-level spec.url origin change must also never copy old credentials onto a different host
    const topUrlSpec = {
      type: "http",
      url: "https://user:basic-pw@example.com/mcp?token=example-secret",
    }
    const hostChangedTopUrl = restoreRedactedMcpSpec(
      {
        ...topUrlSpec,
        url: "https://user:••••••••@other-host.local/mcp?token=••••••••",
      },
      topUrlSpec
    ) as typeof topUrlSpec
    expect(hostChangedTopUrl.url).toBe(
      "https://user:••••••••@other-host.local/mcp?token=••••••••"
    )

    // Same-origin+path URLs differing by query params: swap preserves own tokens,
    // keeping one + adding a new same-path URL never leaks old token, and 1-to-1 query edit works
    const samePathSpec = {
      type: "stdio",
      command: "node",
      args: [
        "https://host.local/mcp?ws=a&token=tokA",
        "https://host.local/mcp?ws=b&token=tokB",
      ],
    }
    const maskedSamePath = redactMcpSpecForDisplay(
      samePathSpec
    ) as typeof samePathSpec
    const swappedSamePath = restoreRedactedMcpSpec(
      {
        ...maskedSamePath,
        args: [maskedSamePath.args[1], maskedSamePath.args[0]],
      },
      samePathSpec
    ) as typeof samePathSpec
    expect(swappedSamePath.args).toEqual([
      "https://host.local/mcp?ws=b&token=tokB",
      "https://host.local/mcp?ws=a&token=tokA",
    ])

    const singleSamePath = {
      type: "stdio",
      command: "node",
      args: ["https://host.local/mcp?ws=a&token=tokA"],
    }
    const maskedSingleSamePath = redactMcpSpecForDisplay(
      singleSamePath
    ) as typeof singleSamePath
    const keptAndAddedBefore = restoreRedactedMcpSpec(
      {
        ...maskedSingleSamePath,
        args: [
          "https://host.local/mcp?ws=b&token=••••••••",
          maskedSingleSamePath.args[0],
        ],
      },
      singleSamePath
    ) as typeof singleSamePath
    expect(keptAndAddedBefore.args).toEqual([
      "https://host.local/mcp?ws=b&token=••••••••",
      "https://host.local/mcp?ws=a&token=tokA",
    ])

    // Deleting ws=b and adding ws=c on the same path while keeping ws=a must never inject tokB into ws=c
    const deletedAndReplaced = restoreRedactedMcpSpec(
      {
        ...maskedSamePath,
        args: [
          maskedSamePath.args[0],
          "https://host.local/mcp?ws=c&token=••••••••",
        ],
      },
      samePathSpec
    ) as typeof samePathSpec
    expect(deletedAndReplaced.args).toEqual([
      "https://host.local/mcp?ws=a&token=tokA",
      "https://host.local/mcp?ws=c&token=••••••••",
    ])
  })
})
