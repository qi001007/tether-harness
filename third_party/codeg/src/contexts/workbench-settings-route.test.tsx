import { act, fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { WorkbenchRouteProvider, useWorkbenchRoute } from "./workbench-route-context"
import { WorkspaceContextSettings } from "@/components/settings/workspace-context-settings"
import en from "@/i18n/messages/en.json"
import { legacySettingsDestination, requestAgentConfiguration, requestContextSettings } from "@/lib/tether-settings-routing"

vi.mock("@/components/settings/office-tools-settings", () => ({
  OfficeToolsBody: () => <p>Office tools form</p>,
}))

function Route() {
  const route = useWorkbenchRoute()
  return (
    <>
      <output>{[route.routeId, route.requestedAgentType, route.requestedConfigTab].join("/")}</output>
      <button type="button" onClick={route.openConversations}>Back to sessions</button>
    </>
  )
}

afterEach(() => window.history.replaceState(null, "", "/"))

it("routes an in-workbench Agent-settings request and returns to the existing session surface", () => {
  render(<WorkbenchRouteProvider><Route /></WorkbenchRouteProvider>)
  act(() => requestAgentConfiguration("custom:fixture"))
  expect(screen.getByRole("status")).toHaveTextContent("agents/custom:fixture/configuration")
  act(() => screen.getByRole("button", { name: "Back to sessions" }).click())
  expect(screen.getByRole("status")).toHaveTextContent("conversations//")
})

it("imports the exact legacy agent from its URL and keeps the remote connection", () => {
  window.history.replaceState(null, "", legacySettingsDestination("agents", "agent=qoder&remoteConnectionId=11"))
  render(<WorkbenchRouteProvider><Route /></WorkbenchRouteProvider>)
  expect(screen.getByRole("status")).toHaveTextContent("agents/qoder/configuration")
  expect(new URLSearchParams(window.location.search).get("remoteConnectionId")).toBe("11")
  expect(new URLSearchParams(window.location.search).has("tether_config")).toBe(false)
  expect(legacySettingsDestination("general", "remoteConnectionId=11")).toBe("/workspace?remoteConnectionId=11&tether_system_settings=1")
})

it("opens contextual tools in the existing workbench and closes back to it", async () => {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <WorkbenchRouteProvider><Route /><WorkspaceContextSettings /></WorkbenchRouteProvider>
    </NextIntlClientProvider>
  )
  act(() => requestContextSettings("office-tools"))
  const dialog = await screen.findByRole("dialog", { name: "Office Tools" })
  expect(await screen.findByText("Office tools form")).toBeInTheDocument()
  fireEvent.keyDown(dialog, { key: "Escape" })
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.getByRole("status")).toHaveTextContent("conversations//")
})
