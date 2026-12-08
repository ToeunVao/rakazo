import type {
  AdminServerRelease,
  AdminServerUpdateResult,
  AdminServerUpdatesStartOutput,
  AdminServerUpdatesStatus,
} from "@rakazo/contracts";
import {
  AdminServerUpdateResultSchema,
  AdminServerUpdatesStartOutputSchema,
} from "@rakazo/contracts";
import { ClientError, commitImageTag, OFFICIAL_REPO_URL, repoIdentity } from "@rakazo/core";
import { runAsSystem } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import * as z from "zod";
import { isAdmin } from "../auth/admins.js";
import type { RouterDeps } from "../router.js";

const UPDATER_TIMEOUT_MS = 10_000;
const RELEASE_CACHE_TTL_MS = 5 * 60 * 1_000;
const RELEASE_FETCH_TIMEOUT_MS = 5_000;

const UpdaterManagedStateSchema = z.object({
  running: z.boolean(),
  currentTag: z.string(),
  previousTag: z.string().nullable(),
  image: z.string(),
  updateRepo: z.string(),
  updateChannel: z.string(),
  lastUpdate: AdminServerUpdateResultSchema.nullable(),
});

const GitHubReleasePayloadSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
  published_at: z.string().nullable().optional(),
  target_commitish: z.string().nullable().optional(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
});

function parseGitHubOwnerRepo(repoUrl: string): string | null {
  const identity = repoIdentity(repoUrl);
  if (!identity || !identity.startsWith("github.com/")) return null;
  const slug = identity.slice("github.com/".length);
  const parts = slug.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return `${parts[0]}/${parts[1]}`;
}

export async function requireServerOwner(deps: RouterDeps, userId: string): Promise<void> {
  const admin = await isAdmin(deps, userId);
  if (!admin) {
    throw new ClientError("FORBIDDEN", "Server owner access is required.");
  }
  let settings: { ownerUserId: string | null } | null = null;
  if (deps.prisma.deploymentSettings?.findUnique) {
    settings = await runAsSystem("verify server owner for updates", () =>
      deps.prisma.deploymentSettings.findUnique({
        where: { id: "default" },
        select: { ownerUserId: true },
      }),
    );
  }
  if (settings?.ownerUserId && settings.ownerUserId !== userId) {
    throw new ClientError("FORBIDDEN", "Server owner access is required.");
  }
}

export interface AdminUpdatesServiceOptions {
  fetch?: typeof globalThis.fetch;
  installedVersion?: string;
}

function stripImageDigest(tag: string | null): string | null {
  if (!tag) return null;
  const idx = tag.indexOf("@sha256:");
  return idx >= 0 ? tag.slice(0, idx) : tag;
}

export function createAdminUpdatesService(
  deps: RouterDeps,
  options: AdminUpdatesServiceOptions = {},
) {
  const fetcher = options.fetch ?? globalThis.fetch;
  const installedVersion = options.installedVersion ?? process.env.npm_package_version ?? "1.0.0";
  let cachedRelease: { repo: string; fetchedAt: number; value: AdminServerRelease | null } | null =
    null;

  function updaterConfig() {
    const url = deps.env?.updaterUrl?.replace(/\/+$/, "");
    const token = deps.env?.updaterToken;
    const repo = deps.env?.updateRepo || OFFICIAL_REPO_URL;
    const githubToken = deps.env?.updateGithubToken;
    return { url, token, repo, githubToken };
  }

  async function fetchLatestApprovedRelease(
    repoUrl: string,
    githubToken?: string,
  ): Promise<AdminServerRelease | null> {
    const slug = parseGitHubOwnerRepo(repoUrl);
    if (!slug) return null;
    const now = Date.now();
    if (
      cachedRelease &&
      cachedRelease.repo === slug &&
      now - cachedRelease.fetchedAt < RELEASE_CACHE_TTL_MS
    ) {
      return cachedRelease.value;
    }
    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": "seda-bot-server-updater",
      };
      if (githubToken) {
        headers.Authorization = `Bearer ${githubToken}`;
      }
      const response = await fetcher(`https://api.github.com/repos/${slug}/releases/latest`, {
        headers,
        signal: AbortSignal.timeout(RELEASE_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        cachedRelease = { repo: slug, fetchedAt: now, value: null };
        return null;
      }
      const parsed = GitHubReleasePayloadSchema.safeParse(await response.json());
      if (!parsed.success || parsed.data.draft || parsed.data.prerelease) {
        cachedRelease = { repo: slug, fetchedAt: now, value: null };
        return null;
      }
      const commit =
        parsed.data.target_commitish && /^[0-9a-f]{40}$/i.test(parsed.data.target_commitish)
          ? parsed.data.target_commitish
          : null;
      const release: AdminServerRelease = {
        tag: parsed.data.tag_name,
        name: parsed.data.name?.trim() || parsed.data.tag_name,
        commit,
        imageTag: commit ? commitImageTag(commit) : null,
        publishedAt: parsed.data.published_at ?? null,
        notes: parsed.data.body?.trim() ? parsed.data.body.trim().slice(0, 20_000) : null,
        url: parsed.data.html_url ?? null,
      };
      cachedRelease = { repo: slug, fetchedAt: now, value: release };
      return release;
    } catch {
      return cachedRelease?.repo === slug ? cachedRelease.value : null;
    }
  }

  async function readUpdaterState(url: string, token: string) {
    const response = await fetcher(`${url}/managed/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(UPDATER_TIMEOUT_MS),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Updater status returned HTTP ${response.status}: ${text}`);
    }
    const parsed = UpdaterManagedStateSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("Updater returned an unexpected status payload.");
    }
    return parsed.data;
  }

  async function status(userId: string): Promise<AdminServerUpdatesStatus> {
    await requireServerOwner(deps, userId);
    const { url, token, repo, githubToken } = updaterConfig();
    const installedCommit = deps.env?.gitSha ?? null;

    if (!url || !token) {
      const latestRelease = await fetchLatestApprovedRelease(repo, githubToken);
      return {
        configured: false,
        unavailableReason:
          "Server updates are not enabled on this host. Configure RAKAZO_UPDATER_URL and RAKAZO_UPDATER_TOKEN with the updater sidecar.",
        installedVersion,
        installedTag: installedCommit ? commitImageTag(installedCommit) : null,
        installedCommit,
        latestRelease,
        updateAvailable: false,
        running: false,
        lastUpdate: null,
      };
    }

    let state: z.infer<typeof UpdaterManagedStateSchema> | null = null;
    let unavailableReason: string | null = null;
    try {
      state = await readUpdaterState(url, token);
    } catch (error) {
      unavailableReason =
        error instanceof Error ? error.message : "Could not reach the private updater service.";
    }

    const effectiveRepo = state?.updateRepo || repo;
    const latestRelease = await fetchLatestApprovedRelease(effectiveRepo, githubToken);
    const installedTag =
      state?.currentTag ?? (installedCommit ? commitImageTag(installedCommit) : null);
    const installedBaseTag = stripImageDigest(installedTag);

    let updateAvailable = false;
    if (latestRelease && state && !state.running) {
      if (latestRelease.imageTag && installedBaseTag) {
        updateAvailable = latestRelease.imageTag !== installedBaseTag;
      } else if (latestRelease.commit && installedCommit) {
        updateAvailable = latestRelease.commit !== installedCommit;
      } else if (latestRelease.tag) {
        updateAvailable = latestRelease.tag !== `v${installedVersion}`;
      }
    }

    return {
      configured: state !== null,
      unavailableReason,
      installedVersion,
      installedTag,
      installedCommit,
      latestRelease,
      updateAvailable,
      running: state?.running ?? false,
      lastUpdate: state?.lastUpdate ?? null,
    };
  }

  async function start(actor: {
    userId: string;
    email: string;
  }): Promise<AdminServerUpdatesStartOutput> {
    await requireServerOwner(deps, actor.userId);
    const { url, token } = updaterConfig();
    if (!url || !token) {
      throw new ClientError("BAD_REQUEST", "Server updates are not configured on this host.");
    }

    let response: Response;
    try {
      response = await fetcher(`${url}/managed/start`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          triggeredBy: { userId: actor.userId, email: actor.email },
        }),
        signal: AbortSignal.timeout(UPDATER_TIMEOUT_MS),
      });
    } catch {
      throw new ClientError("BAD_REQUEST", "Could not reach the private updater service.");
    }

    if (response.status === 409) {
      throw new ClientError("CONFLICT", "An update is already in progress.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ClientError("FORBIDDEN", "Updater authentication failed.");
    }
    if (!response.ok) {
      let errorMessage = `Updater rejected the request (HTTP ${response.status}).`;
      try {
        const payload = (await response.json()) as { error?: string } | null;
        if (payload?.error) errorMessage = payload.error;
      } catch {
        // Non-JSON response body; keep HTTP status message.
      }
      throw new ClientError("BAD_REQUEST", errorMessage);
    }

    const parsed = AdminServerUpdatesStartOutputSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("Updater returned an invalid start response.");
    }

    const runResult: AdminServerUpdateResult = parsed.data.status;
    getLogger().info("server update queued", {
      "update.id": runResult.id,
      "update.actor_id": actor.userId,
      "update.from_tag": runResult.fromTag,
    });
    if (deps.prisma.securityEvent?.create) {
      bestEffort(
        "record server update security event",
        runAsSystem("record server update queued event", () =>
          deps.prisma.securityEvent.create({
            data: {
              type: "server_update.queued",
              userId: actor.userId,
              detail: {
                updateId: runResult.id,
                startedByEmail: actor.email,
                fromTag: runResult.fromTag,
                toTag: runResult.toTag,
              },
            },
          }),
        ),
      );
    }

    return parsed.data;
  }

  return { status, start };
}
