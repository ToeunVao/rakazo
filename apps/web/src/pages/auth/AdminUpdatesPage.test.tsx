// @vitest-environment jsdom
import type { AdminServerUpdatesStatus } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/WindowChrome", () => ({ WindowChrome: () => null }));
vi.mock("../../components/PageLoading", () => ({ PageLoading: () => null }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { locale: "en" },
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const rpcMocks = vi.hoisted(() => ({
  me: vi.fn(),
  status: vi.fn(),
  start: vi.fn(),
}));

vi.mock("../../lib/query/query", async () => {
  const actual =
    await vi.importActual<typeof import("../../lib/query/query")>("../../lib/query/query");
  const queries = {
    me: {
      queryOptions: () => ({ queryKey: ["me"], queryFn: () => rpcMocks.me() }),
    },
    adminUpdates: {
      status: {
        queryKey: () => ["adminUpdates", "status"],
        queryOptions: () => ({
          queryKey: ["adminUpdates", "status"],
          queryFn: () => rpcMocks.status(),
        }),
      },
    },
  };
  return {
    ...actual,
    useSpaceQueries: () => queries,
    useSave: (options: {
      save: (
        input: void,
        rpc: { adminUpdates: { start: typeof rpcMocks.start } },
      ) => Promise<unknown>;
    }) => ({
      run: () => void options.save(undefined, { adminUpdates: { start: rpcMocks.start } }),
      pending: false,
      error: null,
      reset: () => undefined,
    }),
  };
});

import { AdminUpdatesPage } from "./AdminUpdatesPage";

const BASE_STATUS: AdminServerUpdatesStatus = {
  configured: true,
  unavailableReason: null,
  installedVersion: "1.0.0",
  installedTag: "sha-1111111111111111111111111111111111111111",
  installedCommit: "1111111111111111111111111111111111111111",
  latestRelease: {
    tag: "v1.1.0",
    name: "SEDA Bot v1.1.0",
    commit: "2222222222222222222222222222222222222222",
    imageTag: "sha-2222222222222222222222222222222222222222",
    publishedAt: "2026-12-07T17:00:00.000Z",
    notes: "Adds one-click server updates and backup safety.",
    url: "https://github.com/ToeunVao/rakazo/releases/tag/v1.1.0",
  },
  updateAvailable: true,
  running: false,
  lastUpdate: {
    id: "upd-prev",
    status: "succeeded",
    startedAt: "2026-12-06T12:00:00.000Z",
    finishedAt: "2026-12-06T12:01:30.000Z",
    startedBy: { userId: "owner-1", email: "owner@example.com" },
    fromVersion: "v0.9.0",
    toVersion: "v1.0.0",
    fromTag: "sha-0000000",
    toTag: "sha-1111111",
    fromCommit: null,
    toCommit: null,
    backupPath: "/srv/rakazo/backups/pre-update.dump",
    rolledBack: false,
    rollbackSkippedReason: null,
    message: "Updated to v1.0.0.",
    error: null,
    steps: [],
  },
};

describe("AdminUpdatesPage", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    rpcMocks.me.mockReset();
    rpcMocks.status.mockReset();
    rpcMocks.start.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/admin/updates"]}>
            <Routes>
              <Route path="/admin/updates" element={<AdminUpdatesPage />} />
              <Route path="/app" element={<div data-testid="app-redirect">App</div>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
  }

  it("shows installed version, latest release, notes, last update, and triggers one-click update", async () => {
    rpcMocks.me.mockResolvedValue({ isAdmin: true });
    rpcMocks.status.mockResolvedValue(BASE_STATUS);
    rpcMocks.start.mockResolvedValue({ queued: true, status: BASE_STATUS.lastUpdate });

    await renderPage();

    await vi.waitFor(() => {
      expect(container.textContent).toContain("1.0.0");
      expect(container.textContent).toContain("v1.1.0");
      expect(container.textContent).toContain("Adds one-click server updates and backup safety.");
      expect(container.textContent).toContain("owner@example.com");
    });

    const updateButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Update now"),
    );
    expect(updateButton).toBeTruthy();
    expect(updateButton?.disabled).toBe(false);

    await act(async () => {
      updateButton?.click();
    });
    expect(rpcMocks.start).toHaveBeenCalledWith({});
  });

  it("redirects non-admin users away from /admin/updates", async () => {
    rpcMocks.me.mockResolvedValue({ isAdmin: false });
    await renderPage();
    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="app-redirect"]')).not.toBeNull();
    });
    expect(rpcMocks.status).not.toHaveBeenCalled();
  });

  it("recovers updated status when the browser comes back online after an API restart", async () => {
    rpcMocks.me.mockResolvedValue({ isAdmin: true });
    rpcMocks.status
      .mockResolvedValueOnce({ ...BASE_STATUS, running: true, updateAvailable: false })
      .mockResolvedValueOnce({
        ...BASE_STATUS,
        installedVersion: "1.1.0",
        running: false,
        updateAvailable: false,
        lastUpdate: {
          ...BASE_STATUS.lastUpdate!,
          toVersion: "v1.1.0",
          message: "Updated to v1.1.0.",
        },
      });

    await renderPage();
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Updating…");
    });

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Updated to v1.1.0.");
    });
  });
});
