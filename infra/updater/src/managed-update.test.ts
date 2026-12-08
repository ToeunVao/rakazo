import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deferred } from "@rakazo/core/test-async";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandResult, UpdaterCommandRunner } from "./command-runner.js";
import { createUpdaterApp } from "./index.js";
import type { UpdaterConfig } from "./updater-logic.js";

const TOKEN = "managed-update-test-token-0123456789abcdef";
const OLD_SHA = "1111111111111111111111111111111111111111";
const NEW_SHA = "2222222222222222222222222222222222222222";
const OLD_TAG = `sha-${OLD_SHA}`;
const NEW_TAG = `sha-${NEW_SHA}`;
const LS_REMOTE_TAGS = `${NEW_SHA}\trefs/tags/v1.1.0\n${OLD_SHA}\trefs/tags/v1.0.0\n`;

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeFixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rakazo-managed-updater-"));
  tempDirs.push(dir);
  const envFile = path.join(dir, ".env");
  await writeFile(
    envFile,
    `RAKAZO_IMAGE_TAG=${OLD_TAG}\nPOSTGRES_USER=rakazo\nPOSTGRES_DB=rakazo\nPOSTGRES_APP_PASSWORD=test-pass\n`,
    "utf8",
  );
  const config: UpdaterConfig = {
    deployDir: dir,
    composeFiles: [
      path.join(dir, "infra/compose/docker-compose.prod.yml"),
      path.join(dir, "infra/compose/docker-compose.prod.docker.yml"),
    ],
    updateServices: ["api", "worker", "web", "supervisor"],
    envFile,
    projectName: "seda-staging",
    image: "ghcr.io/toeunvao/rakazo/app",
    token: TOKEN,
    host: "127.0.0.1",
    port: 7092,
    autoUpdateIntervalMs: 0,
    autoUpdateDisabledReason: null,
    updateRepo: "https://github.com/ToeunVao/rakazo",
    updateChannel: "stable",
    backupDir: path.join(dir, "backups"),
    stateFile: path.join(dir, ".rakazo-updater-state.json"),
  };
  return { dir, envFile, config };
}

function authHeaders(json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${TOKEN}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

describe("managed one-click server updates", () => {
  it("runs pull -> cache check -> pg_dump backup -> recreate in order and persists status across restarts", async () => {
    const { config, envFile } = await makeFixture();
    const calls: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [];

    const run: UpdaterCommandRunner = async (command, args, options) => {
      calls.push({ command, args, env: options.env });
      if (command === "git" && args[0] === "ls-remote") {
        return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: LS_REMOTE_TAGS };
      }
      if (command === "docker" && args.includes("{{json .RepoDigests}}")) {
        return { ok: true, exitCode: 0, stdout: "[]", output: "[]" };
      }
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "PGDMP-synthetic-backup-bytes", output: "" };
      }
      return { ok: true, exitCode: 0, stdout: "ok", output: "ok" };
    };

    const app = createUpdaterApp(config, { run });
    const startRes = await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({
        triggeredBy: { userId: "owner-1", email: "owner@example.com" },
      }),
    });
    expect(startRes.status).toBe(202);
    const queued = (await startRes.json()) as { queued: boolean; status: { status: string } };
    expect(queued.queued).toBe(true);
    expect(["queued", "running"]).toContain(queued.status.status);

    await app.waitForManagedUpdate();

    // Verify exact step order: ls-remote -> pull -> digest-inspect -> cache-inspect -> pg_dump -> compose up
    const order = calls.map((c) => {
      if (c.command === "git") return "ls-remote";
      if (c.args.includes("pull")) return "pull";
      if (c.args[0] === "image" && c.args.includes("{{json .RepoDigests}}")) {
        return c.args.at(-1)?.includes(OLD_TAG) ? "inspect" : "digest-inspect";
      }
      if (c.args[0] === "image" && c.args[1] === "inspect") return "inspect";
      if (c.args.includes("pg_dump")) return "backup";
      if (c.args.includes("up")) return "recreate";
      return c.args[0] ?? "other";
    });
    expect(order.slice(0, 6)).toEqual([
      "ls-remote",
      "pull",
      "digest-inspect",
      "inspect",
      "backup",
      "recreate",
    ]);

    // Verify .env retained previous tag and pinned new tag
    const updatedEnv = await readFile(envFile, "utf8");
    expect(updatedEnv).toContain(`RAKAZO_IMAGE_TAG=${NEW_TAG}`);
    expect(updatedEnv).toContain(`RAKAZO_IMAGE_TAG_PREVIOUS=${OLD_TAG}`);

    // Simulate API/updater restart: brand-new updater app instance recovers persisted state
    const restartedApp = createUpdaterApp(config, { run });
    const stateRes = await restartedApp.request("/managed/status", { headers: authHeaders() });
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as {
      running: boolean;
      currentTag: string;
      lastUpdate: {
        status: string;
        startedBy: { userId: string; email: string };
        fromTag: string;
        toTag: string;
        toVersion: string;
        backupPath: string;
      };
    };
    expect(state.running).toBe(false);
    expect(state.currentTag).toBe(NEW_TAG);
    expect(state.lastUpdate.status).toBe("succeeded");
    expect(state.lastUpdate.startedBy).toEqual({ userId: "owner-1", email: "owner@example.com" });
    expect(state.lastUpdate.fromTag).toBe(OLD_TAG);
    expect(state.lastUpdate.toTag).toBe(NEW_TAG);
    expect(state.lastUpdate.toVersion).toBe("v1.1.0");
    expect(state.lastUpdate.backupPath).toContain("pre-update-");
    const backupContents = await readFile(state.lastUpdate.backupPath, "utf8");
    expect(backupContents).toBe("PGDMP-synthetic-backup-bytes");
  });

  it("rejects duplicate clicks with 409 Conflict and refuses untrusted caller parameters", async () => {
    const { config } = await makeFixture();
    const holdPull = deferred<CommandResult>();
    const run: UpdaterCommandRunner = async (command, args) => {
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      if (command === "docker" && args.includes("pull")) return holdPull.promise;
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "PGDMP-bytes", output: "" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    };

    const app = createUpdaterApp(config, { run });

    // Reject arbitrary branch/image/command/deployPath parameters
    const badRes = await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({
        triggeredBy: { userId: "owner-1", email: "owner@example.com" },
        branch: "evil",
      }),
    });
    expect(badRes.status).toBe(400);

    // First click queues update; second click while running gets 409 Conflict
    const first = await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    expect(first.status).toBe(202);

    const duplicate = await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    expect(duplicate.status).toBe(409);

    holdPull.resolve({ ok: true, exitCode: 0, stdout: "", output: "" });
    await app.waitForManagedUpdate();
  });

  it("aborts cleanly on missing candidate image without modifying .env or running containers", async () => {
    const { config, envFile } = await makeFixture();
    const run = vi.fn<UpdaterCommandRunner>(async (command, args) => {
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      if (command === "docker" && args.includes("pull")) {
        return { ok: false, exitCode: 1, stdout: "", output: "manifest unknown" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    });

    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();

    const stateRes = await app.request("/managed/status", { headers: authHeaders() });
    const state = (await stateRes.json()) as {
      lastUpdate: { status: string; error: string; backupPath: string | null };
    };
    expect(state.lastUpdate.status).toBe("failed");
    expect(state.lastUpdate.error).toContain("unavailable");
    expect(state.lastUpdate.backupPath).toBeNull();
    expect(await readFile(envFile, "utf8")).toContain(`RAKAZO_IMAGE_TAG=${OLD_TAG}`);
    expect(run.mock.calls.some(([, args]) => args.includes("up"))).toBe(false);
  });

  it("rolls back only the application image on failed health check and never restores the DB backup", async () => {
    const { config, envFile } = await makeFixture();
    let upCalls = 0;
    const calls: string[][] = [];
    const run: UpdaterCommandRunner = async (command, args) => {
      calls.push([command, ...args]);
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "PGDMP-live-backup", output: "" };
      }
      if (command === "docker" && args.includes("up")) {
        upCalls += 1;
        if (upCalls === 1) {
          return {
            ok: false,
            exitCode: 1,
            stdout: "",
            output: "container api is unhealthy",
          };
        }
        return { ok: true, exitCode: 0, stdout: "", output: "restored" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    };

    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();

    const stateRes = await app.request("/managed/status", { headers: authHeaders() });
    const state = (await stateRes.json()) as {
      currentTag: string;
      lastUpdate: { status: string; rolledBack: boolean; backupPath: string };
    };
    expect(state.currentTag).toBe(OLD_TAG);
    expect(state.lastUpdate.status).toBe("rolled_back");
    expect(state.lastUpdate.rolledBack).toBe(true);
    expect(state.lastUpdate.backupPath).toContain("pre-update-");
    expect(await readFile(envFile, "utf8")).toContain(`RAKAZO_IMAGE_TAG=${OLD_TAG}`);
    // Never automatically restore a database snapshot over live data.
    expect(calls.some((argv) => argv.some((a) => a.includes("pg_restore")))).toBe(false);
    expect(upCalls).toBe(2);
  });

  it("authenticates private GitHub discovery and GHCR pull server-side and pins pulled RepoDigest", async () => {
    const { config, envFile } = await makeFixture();
    config.updateRepo = "https://github.com/ToeunVao/seda-bot";
    config.image = "ghcr.io/toeunvao/seda-bot/app";
    config.updateGithubToken = "ghp_private_updater_token";
    config.registryToken = "ghp_private_updater_token";
    const digest = `sha256:${"d".repeat(64)}`;

    let sawGitAuth = false;
    let sawDockerConfig = false;
    let recreatedTag: string | undefined;

    const run: UpdaterCommandRunner = async (command, args, options) => {
      if (command === "git" && args[0] === "ls-remote") {
        sawGitAuth =
          options.env?.GIT_CONFIG_KEY_0 === "http.https://github.com/.extraheader" &&
          Boolean(options.env?.GIT_CONFIG_VALUE_0?.startsWith("AUTHORIZATION: basic "));
        return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      }
      if (command === "docker" && args.includes("pull")) {
        if (options.env?.DOCKER_CONFIG) {
          const cfg = JSON.parse(
            await readFile(`${options.env.DOCKER_CONFIG}/config.json`, "utf8"),
          ) as { auths?: Record<string, { auth?: string }> };
          sawDockerConfig = typeof cfg.auths?.["ghcr.io"]?.auth === "string";
        }
        return { ok: true, exitCode: 0, stdout: "", output: "pulled" };
      }
      if (command === "docker" && args[0] === "image" && args.includes("{{json .RepoDigests}}")) {
        return {
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify([`ghcr.io/toeunvao/seda-bot/app@${digest}`]),
          output: "",
        };
      }
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "PGDMP-private-backup", output: "" };
      }
      if (command === "docker" && args.includes("up")) {
        recreatedTag = options.env?.RAKAZO_IMAGE_TAG;
        return { ok: true, exitCode: 0, stdout: "", output: "healthy" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    };

    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();

    const stateRes = await app.request("/managed/status", { headers: authHeaders() });
    const state = (await stateRes.json()) as {
      currentTag: string;
      lastUpdate: { status: string; toTag: string };
    };
    const expectedPinned = `${NEW_TAG}@${digest}`;
    expect(sawGitAuth).toBe(true);
    expect(sawDockerConfig).toBe(true);
    expect(recreatedTag).toBe(expectedPinned);
    expect(state.currentTag).toBe(expectedPinned);
    expect(state.lastUpdate.status).toBe("succeeded");
    expect(state.lastUpdate.toTag).toBe(expectedPinned);
    expect(await readFile(envFile, "utf8")).toContain(`RAKAZO_IMAGE_TAG=${expectedPinned}`);
    expect(JSON.stringify(state)).not.toContain("ghp_private_updater_token");
  });

  it("fails closed on insufficient disk space before pulling images or writing backups", async () => {
    const { config, envFile } = await makeFixture();
    config.minFreeBytes = Number.MAX_SAFE_INTEGER;
    const run = vi.fn<UpdaterCommandRunner>(async (command) => {
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    });

    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();

    const stateRes = await app.request("/managed/status", { headers: authHeaders() });
    const state = (await stateRes.json()) as {
      lastUpdate: { status: string; error: string; backupPath: string | null };
    };
    expect(state.lastUpdate.status).toBe("failed");
    expect(state.lastUpdate.error).toContain("Insufficient disk space");
    expect(state.lastUpdate.backupPath).toBeNull();
    expect(await readFile(envFile, "utf8")).toContain(`RAKAZO_IMAGE_TAG=${OLD_TAG}`);
    expect(run.mock.calls.some(([cmd]) => cmd === "docker")).toBe(false);
  });

  it("aborts before mutating services when the pulled image digest is from an untrusted repository", async () => {
    const { config, envFile } = await makeFixture();
    const run = vi.fn<UpdaterCommandRunner>(async (command, args) => {
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      if (command === "docker" && args.includes("{{json .RepoDigests}}")) {
        return {
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify([`evil.example/attacker/app@sha256:${"e".repeat(64)}`]),
          output: "",
        };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    });

    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();

    const stateRes = await app.request("/managed/status", { headers: authHeaders() });
    const state = (await stateRes.json()) as {
      lastUpdate: { status: string; error: string };
    };
    expect(state.lastUpdate.status).toBe("failed");
    expect(state.lastUpdate.error).toContain("trusted repository");
    expect(await readFile(envFile, "utf8")).toContain(`RAKAZO_IMAGE_TAG=${OLD_TAG}`);
    expect(run.mock.calls.some(([, args]) => args.includes("up"))).toBe(false);
  });

  it("aborts before mutating services when the PostgreSQL backup is corrupted", async () => {
    const { config, envFile } = await makeFixture();
    const run = vi.fn<UpdaterCommandRunner>(async (command, args) => {
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "TRUNCATED-NOT-PGDMP", output: "" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    });

    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();

    const stateRes = await app.request("/managed/status", { headers: authHeaders() });
    const state = (await stateRes.json()) as {
      lastUpdate: { status: string; error: string };
    };
    expect(state.lastUpdate.status).toBe("failed");
    expect(state.lastUpdate.error).toContain("integrity verification");
    expect(await readFile(envFile, "utf8")).toContain(`RAKAZO_IMAGE_TAG=${OLD_TAG}`);
    expect(run.mock.calls.some(([, args]) => args.includes("up"))).toBe(false);
  });

  it("recovers interrupted running state on updater restart and skips app rollback on incompatible schema failure", async () => {
    const { config } = await makeFixture();
    // 1. Simulate interrupted updater process leaving status: "running" on disk
    await writeFile(
      config.stateFile!,
      JSON.stringify({
        id: "interrupted-run",
        status: "running",
        startedAt: "2026-12-07T18:00:00.000Z",
        finishedAt: null,
        startedBy: { userId: "owner-1", email: "owner@example.com" },
        fromVersion: OLD_TAG,
        toVersion: "v1.1.0",
        fromTag: OLD_TAG,
        toTag: NEW_TAG,
        fromCommit: null,
        toCommit: NEW_SHA,
        backupPath: null,
        rolledBack: false,
        rollbackSkippedReason: null,
        message: "Rolling out",
        error: null,
        steps: [],
      }),
    );
    const restarted = createUpdaterApp(config, {
      run: async () => ({ ok: true, exitCode: 0, stdout: "", output: "" }),
    });
    const recoveredRes = await restarted.request("/managed/status", { headers: authHeaders() });
    const recovered = (await recoveredRes.json()) as {
      running: boolean;
      lastUpdate: { status: string; error: string };
    };
    expect(recovered.running).toBe(false);
    expect(recovered.lastUpdate.status).toBe("failed");
    expect(recovered.lastUpdate.error).toContain("Updater restarted");

    // 2. Incompatible schema failure skips automatic app-image rollback
    let upCalls = 0;
    const run: UpdaterCommandRunner = async (command, args) => {
      if (command === "git") return { ok: true, exitCode: 0, stdout: LS_REMOTE_TAGS, output: "" };
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "PGDMP-schema-backup", output: "" };
      }
      if (command === "docker" && args.includes("up")) {
        upCalls += 1;
        return {
          ok: false,
          exitCode: 1,
          stdout: "",
          output: "irreversible migration failed mid-apply",
        };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    };
    const app = createUpdaterApp(config, { run });
    await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    await app.waitForManagedUpdate();
    const afterSchemaFail = (await (
      await app.request("/managed/status", { headers: authHeaders() })
    ).json()) as {
      lastUpdate: { status: string; rolledBack: boolean; rollbackSkippedReason: string | null };
    };
    expect(afterSchemaFail.lastUpdate.status).toBe("failed");
    expect(afterSchemaFail.lastUpdate.rolledBack).toBe(false);
    expect(afterSchemaFail.lastUpdate.rollbackSkippedReason).toContain("non-backward-compatible");
    expect(upCalls).toBe(1);
  });

  it("restores exact previous app and updater digests plus compose config snapshot on rollback and enforces lockfile", async () => {
    const { dir, envFile, config } = await makeFixture();
    const composeFile = path.join(dir, "docker-compose.prod.yml");
    const composeRef = `services:\n  api:\n    image: $${"{RAKAZO_IMAGE_TAG}"}\n`;
    await writeFile(composeFile, composeRef, "utf8");
    const prevUpdaterPin =
      "sha-old1234@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const prevAppDigest = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const newAppDigest = "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    await writeFile(
      envFile,
      [
        `RAKAZO_IMAGE_TAG=${OLD_TAG}`,
        `RAKAZO_UPDATER_IMAGE_TAG=${prevUpdaterPin}`,
        "POSTGRES_USER=rakazo",
        "POSTGRES_DB=rakazo",
        "",
      ].join("\n"),
      "utf8",
    );
    config.composeFiles = [composeFile];
    config.stateFile = path.join(dir, ".state.json");

    // 1. Existing lockfile rejects concurrent update attempts.
    await writeFile(`${config.stateFile}.lock`, JSON.stringify({ updateId: "other" }), "utf8");
    const lockedApp = createUpdaterApp(config, {
      run: async () => ({ ok: true, exitCode: 0, stdout: "", output: "" }),
    });
    // First call triggers loadInitialState which clears stale lock; re-create lock while running
    await lockedApp.request("/managed/status", { headers: authHeaders() });
    await writeFile(
      `${config.stateFile}.lock`,
      JSON.stringify({ updateId: "external-holder" }),
      "utf8",
    );
    const conflictRes = await lockedApp.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    expect(conflictRes.status).toBe(409);

    // 2. Fresh startup clears stale lock and runs rollback restoring exact previous digests + compose file.
    const recoverEnvs: Array<Record<string, string> | undefined> = [];
    let upCount = 0;
    const run: UpdaterCommandRunner = async (command, args, opts) => {
      if (command === "git" && args[0] === "ls-remote") {
        return { ok: true, exitCode: 0, stdout: `${NEW_SHA}\trefs/tags/v0.2.0\n`, output: "" };
      }
      if (command === "docker" && args[0] === "image" && args.includes("{{json .RepoDigests}}")) {
        const target = args.at(-1) ?? "";
        const digest = target.includes(OLD_TAG) ? prevAppDigest : newAppDigest;
        return {
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify([`${config.image}@${digest}`]),
          output: "",
        };
      }
      if (command === "docker" && args.includes("pg_dump")) {
        return { ok: true, exitCode: 0, stdout: "PGDMP-valid-backup", output: "" };
      }
      if (command === "docker" && args.includes("up")) {
        upCount += 1;
        if (upCount === 1) {
          // Simulate compose file mutation during failed rollout
          await writeFile(composeFile, "services:\n  api:\n    image: mutated\n", "utf8");
          return { ok: false, exitCode: 1, stdout: "", output: "health check failed" };
        }
        recoverEnvs.push(opts?.env);
        return { ok: true, exitCode: 0, stdout: "", output: "" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "" };
    };

    const app = createUpdaterApp(config, { run });
    const startRes = await app.request("/managed/start", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ triggeredBy: { userId: "owner-1", email: "owner@example.com" } }),
    });
    expect(startRes.status).toBe(202);
    await app.waitForManagedUpdate();

    const restoredCompose = await readFile(composeFile, "utf8");
    expect(restoredCompose).toBe(composeRef);
    const restoredEnv = await readFile(envFile, "utf8");
    expect(restoredEnv).toContain(`RAKAZO_IMAGE_TAG=${OLD_TAG}@${prevAppDigest}`);
    expect(restoredEnv).toContain(`RAKAZO_UPDATER_IMAGE_TAG=${prevUpdaterPin}`);
    expect(recoverEnvs[0]?.RAKAZO_IMAGE_TAG).toBe(`${OLD_TAG}@${prevAppDigest}`);
    expect(recoverEnvs[0]?.RAKAZO_UPDATER_IMAGE_TAG).toBe(prevUpdaterPin);
  });
});
