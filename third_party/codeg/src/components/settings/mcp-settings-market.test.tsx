import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";

import { AppToaster } from "@/components/ui/app-toaster";
import enMessages from "@/i18n/messages/en.json";
import {
  mcpGetMarketplaceServerDetail,
  mcpListMarketplaces,
  mcpScanLocal,
  mcpSearchMarketplace,
} from "@/lib/api";
import type { McpMarketplaceItem } from "@/lib/types";
import { McpSettings } from "./mcp-settings";

vi.mock("@/lib/api", () => ({
  mcpGetMarketplaceServerDetail: vi.fn(),
  mcpListMarketplaces: vi.fn(),
  mcpScanLocal: vi.fn(),
  mcpSearchMarketplace: vi.fn(),
  mcpInstallFromMarketplace: vi.fn(),
  mcpRemoveServer: vi.fn(),
  mcpUpsertLocalServer: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const first: McpMarketplaceItem = {
  provider_id: "official_registry",
  server_id: "org.example/first",
  name: "First server",
  description: "",
  homepage: null,
  remote: false,
  verified: false,
  icon_url: null,
  latest_version: null,
  protocols: [],
  owner: null,
  namespace: null,
  downloads: null,
  score: null,
  is_deployed: null,
};
const second = {
  ...first,
  server_id: "org.example/second",
  name: "Second server",
  icon_url: "https://example.com/icon.svg",
};
const third = {
  ...first,
  server_id: "org.example/third",
  name: "Third server",
  icon_url: "https://example.com/broken.svg",
};

it("keeps catalogue rows during refresh and failure, retries, and resolves marketplace icons", async () => {
  vi.mocked(mcpScanLocal).mockResolvedValue({ servers: [], warnings: [] });
  vi.mocked(mcpListMarketplaces).mockResolvedValue([
    { id: "official_registry", name: "Official MCP Registry", description: "" },
  ]);
  vi.mocked(mcpGetMarketplaceServerDetail).mockResolvedValue({
    ...first,
    default_option_id: null,
    install_options: [],
    spec: {},
  });
  let rejectRefresh!: (reason: Error) => void;
  vi.mocked(mcpSearchMarketplace)
    .mockResolvedValueOnce([first, second, third])
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectRefresh = reject;
        }),
    )
    .mockResolvedValueOnce([first]);
  render(
    <NextIntlClientProvider locale="en" messages={enMessages} timeZone="UTC">
      <McpSettings />
      <AppToaster closeButton />
    </NextIntlClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("tab", { name: "MCP Marketplace" }));
  const market = within(
    screen.getByRole("tabpanel", { name: "MCP Marketplace" }),
  );
  const firstRow = await market.findByRole("button", { name: /First server/ });
  const secondRow = market.getByRole("button", { name: /Second server/ });
  const thirdRow = market.getByRole("button", { name: /Third server/ });
  expect(firstRow.querySelector("svg")).toBeInTheDocument();
  expect(firstRow).not.toHaveTextContent(/\bMCP\b/);
  const loadedImage = within(secondRow).getByRole("img");
  expect(loadedImage).toHaveAttribute("src", second.icon_url);
  Object.defineProperties(loadedImage, {
    naturalWidth: { value: 24 },
    naturalHeight: { value: 24 },
  });
  fireEvent.load(loadedImage);
  expect(loadedImage).toHaveClass("opacity-100");
  expect(secondRow.querySelector("svg")).toBeNull();
  fireEvent.error(within(thirdRow).getByRole("img"));
  expect(within(thirdRow).queryByRole("img")).toBeNull();
  expect(thirdRow.querySelector("svg")).toBeInTheDocument();

  await user.click(market.getByRole("button", { name: "Refresh" }));
  expect(secondRow).toBeInTheDocument();
  await act(async () => rejectRefresh(new Error("Registry connection failed")));
  const error = await screen.findByText(/Registry connection failed/);
  expect(error.closest("[data-sonner-toaster]")).toHaveAttribute(
    "data-y-position",
    "bottom",
  );
  expect(error.closest("[data-sonner-toaster]")).toHaveAttribute(
    "data-x-position",
    "right",
  );
  expect(secondRow).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(mcpSearchMarketplace).toHaveBeenCalledTimes(3);
  expect(vi.mocked(mcpSearchMarketplace).mock.calls[2]).toEqual(
    vi.mocked(mcpSearchMarketplace).mock.calls[1],
  );
  await waitFor(() => expect(secondRow).not.toBeInTheDocument());
  expect(firstRow).toBeInTheDocument();
  expect(mcpScanLocal).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole("tab", { name: "Local MCP" }));
  const local = within(screen.getByRole("tabpanel", { name: "Local MCP" }));
  await user.click(local.getByRole("button", { name: "Refresh" }));
  expect(mcpScanLocal).toHaveBeenCalledTimes(2);
  expect(mcpSearchMarketplace).toHaveBeenCalledTimes(3);
});

const localServer = (id: string) => ({
  id,
  spec: { type: "stdio", command: "node" },
  apps: [],
});

it("keeps the local list when marketplace providers fail, shows the shared toast, and retries from the market refresh button", async () => {
  vi.mocked(mcpScanLocal).mockResolvedValue({
    servers: [localServer("local-a")],
    warnings: [],
  });
  vi.mocked(mcpListMarketplaces)
    .mockRejectedValueOnce(new Error("Registry unreachable"))
    .mockResolvedValue([
      { id: "official_registry", name: "Official MCP Registry", description: "" },
    ]);
  vi.mocked(mcpGetMarketplaceServerDetail).mockResolvedValue({
    ...first,
    default_option_id: null,
    install_options: [],
    spec: {},
  });
  vi.mocked(mcpSearchMarketplace).mockResolvedValue([first]);
  render(
    <NextIntlClientProvider locale="en" messages={enMessages} timeZone="UTC">
      <McpSettings />
      <AppToaster closeButton />
    </NextIntlClientProvider>,
  );
  const user = userEvent.setup();

  // The local scan resolved even though the provider list did not.
  expect((await screen.findAllByText("local-a")).length).toBeGreaterThan(0);

  // The provider failure is reported through the shared bottom-right toast
  // with a retry action, not an inline banner that pushes the list down.
  const error = await screen.findByText(/Registry unreachable/);
  const toaster = error.closest("[data-sonner-toaster]");
  expect(toaster).toHaveAttribute("data-y-position", "bottom");
  expect(toaster).toHaveAttribute("data-x-position", "right");
  expect(
    within(toaster as HTMLElement).getByRole("button", { name: "Retry" }),
  ).toBeInTheDocument();

  await user.click(screen.getByRole("tab", { name: "MCP Marketplace" }));
  const market = within(
    screen.getByRole("tabpanel", { name: "MCP Marketplace" }),
  );
  expect(market.queryByText(/Registry unreachable/)).toBeNull();

  // The top refresh button stays clickable — only an in-flight load disables
  // it — and retries the provider list before returning to normal search.
  const refresh = market.getByRole("button", { name: "Refresh" });
  expect(refresh).toBeEnabled();
  expect(mcpSearchMarketplace).not.toHaveBeenCalled();

  await user.click(refresh);
  expect(
    await market.findByRole("button", { name: /First server/ }),
  ).toBeInTheDocument();
  expect(mcpSearchMarketplace).toHaveBeenCalledTimes(1);
  expect(mcpListMarketplaces).toHaveBeenCalledTimes(2);
  expect(mcpScanLocal).toHaveBeenCalledTimes(1);
});

it("keeps marketplace providers when the local scan fails and clears the local error on refresh", async () => {
  vi.mocked(mcpScanLocal)
    .mockRejectedValueOnce(new Error("Local read failed"))
    .mockResolvedValue({
      servers: [localServer("local-b")],
      warnings: [],
    });
  vi.mocked(mcpListMarketplaces).mockResolvedValue([
    { id: "official_registry", name: "Official MCP Registry", description: "" },
  ]);
  vi.mocked(mcpGetMarketplaceServerDetail).mockResolvedValue({
    ...first,
    default_option_id: null,
    install_options: [],
    spec: {},
  });
  vi.mocked(mcpSearchMarketplace).mockResolvedValue([first]);
  render(
    <NextIntlClientProvider locale="en" messages={enMessages} timeZone="UTC">
      <McpSettings />
      <AppToaster closeButton />
    </NextIntlClientProvider>,
  );
  const user = userEvent.setup();

  expect(await screen.findByText(/Local read failed/)).toBeInTheDocument();

  // The provider list resolved even though the local scan did not, so the
  // marketplace still loads its catalogue.
  await user.click(screen.getByRole("tab", { name: "MCP Marketplace" }));
  const market = within(
    screen.getByRole("tabpanel", { name: "MCP Marketplace" }),
  );
  expect(
    await market.findByRole("button", { name: /First server/ }),
  ).toBeInTheDocument();
  expect(market.queryByText(/Local read failed/)).toBeNull();

  // Back on the local tab the error stays until a successful refresh clears it.
  await user.click(screen.getByRole("tab", { name: "Local MCP" }));
  const localAgain = within(
    await screen.findByRole("tabpanel", { name: "Local MCP" }),
  );
  expect(localAgain.getByText(/Local read failed/)).toBeInTheDocument();
  await user.click(localAgain.getByRole("button", { name: "Refresh" }));
  expect(await localAgain.findByText("local-b")).toBeInTheDocument();
  await waitFor(() =>
    expect(localAgain.queryByText(/Local read failed/)).toBeNull(),
  );
  expect(mcpScanLocal).toHaveBeenCalledTimes(2);
});
