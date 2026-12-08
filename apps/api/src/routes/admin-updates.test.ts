import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createAdminUpdatesService } from "./admin-updates.js";

const OWNER_ID = "user-owner";
const OTHER_ADMIN_ID = "user-other-admin";
const REGULAR_USER_ID = "user-regular";
const NEW_SHA = "2222222222222222222222222222222222222222";
const OLD_SHA = "1111111111111111111111111111111111111111";

function makeDeps(overrides: Partial<RouterDeps["env"]> = {}) {
  const users: Record<string, { email: string; emailVerified: boolean }> = {
    [OWNER_ID]: { email: "owner@example.com", emailVerified: true },
    [OTHER_ADMIN_ID]: { email: "other@example.com", emailVerified: true },
    [REGULAR_USER_ID]: { email: "member@example.com", emailVerified: true },
  };
  const securityEventCreate = vi.fn().mockResolvedValue({ id: "sec-1" });
  const deps = {
    prisma: {
      user: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null),
      },
      deploymentSettings: {
        findUnique: vi.fn(async () => ({ ownerUserId: OWNER_ID })),
      },
      securityEvent: { create: securityEventCreate },
    },
    env: {
      adminEmails: ["owner@example.com", "other@example.com"],
      gitSha: OLD_SHA,
      updaterUrl: "http://updater:7092",
      updaterToken: "secret-updater-token",
      updateRepo: "https://github.com/ToeunVao/rakazo",
      updateChannel: "stable",
      ...overrides,
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as RouterDeps;
  return { deps, securityEventCreate };
}

describe("adminUpdates API service", () => {
  it("enforces server-owner authorization for both status and start", async () => {
    const { deps } = makeDeps();
    const service = createAdminUpdatesService(deps, { fetch: vi.fn() as never });

    await expect(service.status(REGULAR_USER_ID)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      service.start({ userId: REGULAR_USER_ID, email: "member@example.com" }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    // Verified admin who is not the designated deploymentSettings.ownerUserId is also rejected
    await expect(service.status(OTHER_ADMIN_ID)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      service.start({ userId: OTHER_ADMIN_ID, email: "other@example.com" }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
  });

  it("queues an update, maps duplicate clicks to conflict, and recovers status after API restart", async () => {
    const { deps, securityEventCreate } = makeDeps();
    const persistedRun = {
      id: "upd-1",
      status: "succeeded" as const,
      startedAt: "2026-12-07T18:00:00.000Z",
      finishedAt: "2026-12-07T18:01:00.000Z",
      startedBy: { userId: OWNER_ID, email: "owner@example.com" },
      fromVersion: `sha-${OLD_SHA}`,
      toVersion: "v1.1.0",
      fromTag: `sha-${OLD_SHA}`,
      toTag: `sha-${NEW_SHA}`,
      fromCommit: OLD_SHA,
      toCommit: NEW_SHA,
      backupPath: "/srv/rakazo/backups/pre-update.dump",
      rolledBack: false,
      rollbackSkippedReason: null,
      message: "Updated to v1.1.0.",
      error: null,
      steps: [],
    };

    let startCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/managed/status")) {
        return new Response(
          JSON.stringify({
            running: false,
            currentTag: startCalls > 0 ? `sha-${NEW_SHA}` : `sha-${OLD_SHA}`,
            previousTag: startCalls > 0 ? `sha-${OLD_SHA}` : null,
            image: "ghcr.io/toeunvao/rakazo/app",
            updateRepo: "https://github.com/ToeunVao/rakazo",
            updateChannel: "stable",
            lastUpdate: startCalls > 0 ? persistedRun : null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/managed/start")) {
        startCalls += 1;
        if (startCalls === 2) {
          return new Response(JSON.stringify({ error: "An update is already in progress." }), {
            status: 409,
          });
        }
        return new Response(
          JSON.stringify({
            queued: true,
            status: { ...persistedRun, status: "queued", finishedAt: null },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.github.com/repos/toeunvao/rakazo/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v1.1.0",
            name: "SEDA Bot v1.1.0",
            body: "Includes one-click server updates.",
            html_url: "https://github.com/ToeunVao/rakazo/releases/tag/v1.1.0",
            published_at: "2026-12-07T17:00:00.000Z",
            target_commitish: NEW_SHA,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const serviceBeforeRestart = createAdminUpdatesService(deps, {
      fetch: mockFetch as never,
      installedVersion: "1.0.0",
    });

    const initial = await serviceBeforeRestart.status(OWNER_ID);
    expect(initial.configured).toBe(true);
    expect(initial.updateAvailable).toBe(true);
    expect(initial.latestRelease?.tag).toBe("v1.1.0");
    expect(initial.latestRelease?.notes).toContain("one-click server updates");

    const started = await serviceBeforeRestart.start({
      userId: OWNER_ID,
      email: "owner@example.com",
    });
    expect(started.queued).toBe(true);
    expect(securityEventCreate).toHaveBeenCalledOnce();

    // Duplicate click -> conflict
    await expect(
      serviceBeforeRestart.start({ userId: OWNER_ID, email: "owner@example.com" }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    // Simulate API restart with a fresh service instance recovering state from updater
    const serviceAfterRestart = createAdminUpdatesService(deps, {
      fetch: mockFetch as never,
      installedVersion: "1.1.0",
    });
    const recovered = await serviceAfterRestart.status(OWNER_ID);
    expect(recovered.running).toBe(false);
    expect(recovered.updateAvailable).toBe(false);
    expect(recovered.lastUpdate?.status).toBe("succeeded");
    expect(recovered.lastUpdate?.startedBy?.email).toBe("owner@example.com");
  });

  it("authenticates private GitHub release discovery server-side and strips digests when comparing tags", async () => {
    const { deps } = makeDeps();
    deps.env = {
      ...deps.env!,
      updateRepo: "https://github.com/ToeunVao/seda-bot",
      updateGithubToken: "ghp_private_server_only_token",
    };
    const digest = `sha256:${"c".repeat(64)}`;
    let seenAuthHeader: string | null = null;
    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/managed/status")) {
        return new Response(
          JSON.stringify({
            running: false,
            currentTag: `sha-${NEW_SHA}@${digest}`,
            previousTag: `sha-${OLD_SHA}`,
            image: "ghcr.io/toeunvao/seda-bot/app",
            updateRepo: "https://github.com/ToeunVao/seda-bot",
            updateChannel: "stable",
            lastUpdate: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.github.com/repos/toeunvao/seda-bot/releases/latest")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenAuthHeader = headers.Authorization ?? null;
        if (seenAuthHeader !== "Bearer ghp_private_server_only_token") {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(
          JSON.stringify({
            tag_name: "v1.1.0",
            name: "SEDA Bot v1.1.0",
            body: "Private release notes.",
            html_url: "https://github.com/ToeunVao/seda-bot/releases/tag/v1.1.0",
            published_at: "2026-12-07T17:00:00.000Z",
            target_commitish: NEW_SHA,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const service = createAdminUpdatesService(deps, {
      fetch: mockFetch as never,
      installedVersion: "1.1.0",
    });
    const result = await service.status(OWNER_ID);
    expect(seenAuthHeader).toBe("Bearer ghp_private_server_only_token");
    expect(result.latestRelease?.tag).toBe("v1.1.0");
    expect(result.updateAvailable).toBe(false);
    expect(JSON.stringify(result)).not.toContain("ghp_private_server_only_token");
  });

  it("handles invalid, expired, or revoked GitHub tokens cleanly without leaking credentials", async () => {
    for (const statusCode of [401, 403, 404]) {
      const { deps } = makeDeps();
      deps.env = {
        ...deps.env!,
        updateRepo: "https://github.com/ToeunVao/seda-bot",
        updateGithubToken: "ghp_revoked_token_secret",
      };
      const mockFetch = vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/managed/status")) {
          return new Response(
            JSON.stringify({
              running: false,
              currentTag: `sha-${OLD_SHA}`,
              previousTag: null,
              image: "ghcr.io/toeunvao/seda-bot/app",
              updateRepo: "https://github.com/ToeunVao/seda-bot",
              updateChannel: "stable",
              lastUpdate: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: statusCode });
      });

      const service = createAdminUpdatesService(deps, {
        fetch: mockFetch as never,
        installedVersion: "1.0.0",
      });
      const result = await service.status(OWNER_ID);
      expect(result.configured).toBe(true);
      expect(result.latestRelease).toBeNull();
      expect(result.updateAvailable).toBe(false);
      expect(JSON.stringify(result)).not.toContain("ghp_revoked_token_secret");
    }
  });
});
