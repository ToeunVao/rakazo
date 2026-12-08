import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AdminServerUpdateActor, AdminServerUpdateResult } from "@rakazo/contracts";
import { AdminServerUpdateActorSchema, AdminServerUpdateResultSchema } from "@rakazo/contracts";
import {
  commitImageTag,
  composeUpArgv,
  IMAGE_TAG_ENV,
  imageRef,
  OFFICIAL_REPO_URL,
  PREVIOUS_IMAGE_TAG_ENV,
  parseLsRemoteReleases,
  selectLatestRelease,
} from "@rakazo/core";
import type { Logger } from "@rakazo/logging";
import { bestEffort } from "@rakazo/logging";
import type { CommandResult, UpdaterCommandRunner } from "./command-runner.js";
import { runDockerFileToStdin, runDockerStdoutToFile, runHostCommand } from "./command-runner.js";
import { pruneUpdateImages } from "./runtime-state.js";
import type { UpdaterConfig } from "./updater-logic.js";
import {
  missingSecretAssignments,
  readEnvAssignment,
  readTagState,
  UpdateRefused,
} from "./updater-logic.js";

const STEP_TIMEOUT_MS: Record<string, number> = {
  resolve: 30_000,
  pull: 600_000,
  inspect: 30_000,
  backup: 600_000,
  recreate: 5_400_000,
  recover: 5_400_000,
};

export interface ManagedUpdateDeps {
  config: UpdaterConfig;
  run: UpdaterCommandRunner;
  logger?: Logger;
  readEnvFile: () => Promise<string>;
  writeEnvAssignments: (assignments: Record<string, string>) => Promise<void>;
  isBusy: () => boolean;
  setBusy: (busy: boolean) => void;
  /** Optional hook to write a backup file during pg_dump (overridable in unit tests). */
  backupDatabase?: (input: {
    composeBaseArgs: string[];
    postgresUser: string;
    postgresDb: string;
    outputPath: string;
  }) => Promise<CommandResult>;
}

export interface ManagedUpdateState {
  running: boolean;
  currentTag: string;
  previousTag: string | null;
  image: string;
  updateRepo: string;
  updateChannel: "stable";
  lastUpdate: AdminServerUpdateResult | null;
}

function composeBaseArgs(config: UpdaterConfig): string[] {
  const args = ["compose", "--project-name", config.projectName, "--env-file", config.envFile];
  for (const file of config.composeFiles) {
    args.push("--file", file);
  }
  return args;
}

function safeFileSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
}

function stripImageDigest(tag: string): string {
  const idx = tag.indexOf("@sha256:");
  return idx >= 0 ? tag.slice(0, idx) : tag;
}

function gitAuthEnv(repoUrl: string, token?: string): Record<string, string> | undefined {
  if (!token || !repoUrl.startsWith("https://github.com/")) return undefined;
  const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

function registryHostForImage(image: string): string | null {
  const first = image.split("/")[0] ?? "";
  if (image.includes("/") && (first.includes(".") || first.includes(":"))) {
    return first;
  }
  return null;
}

async function withRegistryDockerConfig<T>(
  image: string,
  user: string | undefined,
  token: string | undefined,
  work: (env?: Record<string, string>) => Promise<T>,
): Promise<T> {
  const host = registryHostForImage(image);
  if (!token || !host) {
    return work(undefined);
  }
  const dir = path.join(tmpdir(), `rakazo-docker-auth-${randomUUID()}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const auth = Buffer.from(`${user || "x-access-token"}:${token}`, "utf8").toString("base64");
  await writeFile(path.join(dir, "config.json"), JSON.stringify({ auths: { [host]: { auth } } }), {
    mode: 0o600,
  });
  try {
    return await work({ DOCKER_CONFIG: dir });
  } finally {
    await bestEffort("remove ephemeral docker auth dir", rm(dir, { recursive: true, force: true }));
  }
}

type DigestCheckResult = { ok: true; digest: string | null } | { ok: false; reason: string };

const DEFAULT_MIN_FREE_BYTES = 512 * 1024 * 1024;

function extractRepoDigest(imageName: string, inspectStdout: string): DigestCheckResult {
  const trimmed = inspectStdout.trim();
  if (!trimmed) return { ok: true, digest: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: "Image digest metadata was malformed." };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { ok: true, digest: null };
  }
  const prefix = `${imageName}@`;
  const exact = parsed.find(
    (entry): entry is string => typeof entry === "string" && entry.startsWith(prefix),
  );
  if (!exact) {
    return {
      ok: false,
      reason: `Pulled image digest does not belong to trusted repository ${imageName}.`,
    };
  }
  const digest = exact.slice(prefix.length);
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    return { ok: false, reason: `Pulled image digest "${digest}" is not a valid sha256 digest.` };
  }
  return { ok: true, digest };
}

/**
 * Checks whether the failed compose output indicates an irreversible / incompatible schema state
 * where rolling back only the application image would be unsafe. Rakazo's standard migration flow
 * keeps first-pass migrations backward-compatible with the previous release and holds destructive
 * drops back as `-- deferred`, so rollback of the app image is safe unless an explicit schema
 * incompatibility marker is present.
 */
function schemaSupportsAppRollback(errorOutput: string): {
  allowed: boolean;
  reason: string | null;
} {
  if (/irreversible migration|schema rollback blocked|cannot roll back schema/i.test(errorOutput)) {
    return {
      allowed: false,
      reason:
        "The migration reported a non-backward-compatible schema change; automatic application-image rollback was skipped.",
    };
  }
  return { allowed: true, reason: null };
}

const UPDATER_IMAGE_TAG_ENV = "RAKAZO_UPDATER_IMAGE_TAG";
const PREVIOUS_UPDATER_IMAGE_TAG_ENV = "RAKAZO_PREVIOUS_UPDATER_IMAGE_TAG";

interface DeploymentLockRecord {
  updateId: string;
  pid: number;
  startedAt: string;
  fromTag: string;
  previousUpdaterTag: string | null;
  configSnapshotDir: string | null;
}

interface ComposeConfigSnapshot {
  dir: string;
  files: Array<{ source: string; backup: string }>;
}

export function createManagedUpdater(deps: ManagedUpdateDeps) {
  const { config, run, logger } = deps;
  const updateRepo = config.updateRepo ?? OFFICIAL_REPO_URL;
  const updateChannel = config.updateChannel ?? "stable";
  const backupDir = config.backupDir ?? path.posix.join(config.deployDir, "backups");
  const stateFile =
    config.stateFile ?? path.posix.join(config.deployDir, ".rakazo-updater-state.json");
  const lockFile = `${stateFile}.lock`;

  let lastUpdate: AdminServerUpdateResult | null = null;
  let activePromise: Promise<AdminServerUpdateResult> | null = null;
  let stateLoaded = false;

  async function acquireDeploymentLock(payload: DeploymentLockRecord): Promise<boolean> {
    try {
      await mkdir(path.posix.dirname(lockFile), { recursive: true });
      const handle = await open(lockFile, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(payload, null, 2), { encoding: "utf8" });
        await handle.sync();
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return false;
      }
      logger?.warn("failed to create deployment lockfile", {
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  }

  async function releaseDeploymentLock(): Promise<void> {
    await bestEffort("remove deployment lockfile", unlink(lockFile));
  }

  async function snapshotComposeConfig(updateId: string): Promise<ComposeConfigSnapshot | null> {
    const snapshotDir = path.posix.join(backupDir, "config-snapshots", safeFileSegment(updateId));
    const files: Array<{ source: string; backup: string }> = [];
    try {
      await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
      const candidates = [config.envFile, ...config.composeFiles];
      for (let i = 0; i < candidates.length; i += 1) {
        const rawPath = candidates[i];
        if (!rawPath) continue;
        const resolved = path.isAbsolute(rawPath)
          ? rawPath
          : path.posix.join(config.deployDir, rawPath);
        try {
          await stat(resolved);
        } catch {
          continue;
        }
        const backupPath = path.posix.join(
          snapshotDir,
          `${i}-${safeFileSegment(path.posix.basename(resolved))}`,
        );
        await copyFile(resolved, backupPath);
        files.push({ source: resolved, backup: backupPath });
      }
      return files.length > 0 ? { dir: snapshotDir, files } : null;
    } catch (error) {
      logger?.warn("failed to snapshot compose configuration", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async function restoreComposeConfig(snapshot: ComposeConfigSnapshot | null): Promise<boolean> {
    if (!snapshot) return true;
    let allRestored = true;
    for (const entry of snapshot.files) {
      try {
        await copyFile(entry.backup, entry.source);
      } catch (error) {
        allRestored = false;
        logger?.warn("failed to restore compose configuration file", {
          source: entry.source,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return allRestored;
  }

  async function readPersistedState(): Promise<AdminServerUpdateResult | null> {
    try {
      const raw = await readFile(stateFile, "utf8");
      const parsed = AdminServerUpdateResultSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      return parsed.data;
    } catch {
      return null;
    }
  }

  async function writePersistedState(record: AdminServerUpdateResult): Promise<void> {
    lastUpdate = record;
    const tempPath = `${stateFile}.tmp-${randomUUID()}`;
    try {
      await mkdir(path.posix.dirname(stateFile), { recursive: true });
      const handle = await open(tempPath, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(record, null, 2), { encoding: "utf8" });
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tempPath, stateFile);
    } catch (error) {
      await bestEffort("remove temporary updater state file", unlink(tempPath));
      logger?.warn("failed to persist updater state", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function loadInitialState(): Promise<AdminServerUpdateResult | null> {
    if (stateLoaded) return lastUpdate;
    stateLoaded = true;
    let staleLockDetected = false;
    if (!deps.isBusy()) {
      try {
        await stat(lockFile);
        staleLockDetected = true;
        await releaseDeploymentLock();
      } catch {
        // No stale lockfile present.
      }
    }
    const persisted = await readPersistedState();
    if (!persisted) return null;
    if (!deps.isBusy() && (persisted.status === "queued" || persisted.status === "running")) {
      const recovered: AdminServerUpdateResult = {
        ...persisted,
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: "Updater restarted before the update completed.",
        message: staleLockDetected
          ? "The previous update was interrupted when the updater restarted. Stale deployment lock was cleared; verify running service digests before retrying."
          : "The previous update was interrupted when the updater restarted.",
      };
      await writePersistedState(recovered);
      return recovered;
    }
    lastUpdate = persisted;
    return lastUpdate;
  }

  async function getState(): Promise<ManagedUpdateState> {
    const persisted = await loadInitialState();
    const envContents = await deps.readEnvFile();
    const tags = readTagState(envContents);
    return {
      running: deps.isBusy(),
      currentTag: tags.currentTag,
      previousTag: tags.previousTag,
      image: config.image,
      updateRepo,
      updateChannel,
      lastUpdate: persisted,
    };
  }

  async function defaultBackupDatabase(input: {
    composeBaseArgs: string[];
    postgresUser: string;
    postgresDb: string;
    outputPath: string;
  }): Promise<CommandResult> {
    await mkdir(path.posix.dirname(input.outputPath), { recursive: true });
    const dumpArgs = [
      ...input.composeBaseArgs,
      "exec",
      "-T",
      "postgres",
      "pg_dump",
      "-Fc",
      "-U",
      input.postgresUser,
      input.postgresDb,
    ];
    const dumpOptions = {
      cwd: config.deployDir,
      timeoutMs: STEP_TIMEOUT_MS.backup ?? 600_000,
      env: { COMPOSE_PROJECT_NAME: config.projectName },
    };
    if (run === runHostCommand) {
      return runDockerStdoutToFile(dumpArgs, input.outputPath, dumpOptions);
    }
    const dumpResult = await run("docker", dumpArgs, dumpOptions);
    if (!dumpResult.ok) return dumpResult;
    if (dumpResult.stdout.length === 0) {
      return {
        ok: false,
        exitCode: 1,
        stdout: "",
        output: "PostgreSQL backup produced an empty dump file.",
      };
    }
    await writeFile(input.outputPath, dumpResult.stdout, { mode: 0o600 });
    const info = await stat(input.outputPath);
    if (info.size <= 0) {
      return {
        ok: false,
        exitCode: 1,
        stdout: "",
        output: "PostgreSQL backup file is empty after write.",
      };
    }
    return {
      ok: true,
      exitCode: 0,
      stdout: input.outputPath,
      output: `Backup written to ${input.outputPath} (${info.size} bytes).`,
    };
  }

  async function executeManagedUpdate(
    record: AdminServerUpdateResult,
  ): Promise<AdminServerUpdateResult> {
    const baseArgs = composeBaseArgs(config);
    const composeTarget = {
      composeFiles: config.composeFiles,
      envFiles: [config.envFile],
      projectName: config.projectName,
      services: config.updateServices,
    };

    const runStep = async (
      id: string,
      label: string,
      command: "git" | "docker",
      args: string[],
      env?: Record<string, string>,
    ): Promise<CommandResult> => {
      const result = await run(command, args, {
        cwd: config.deployDir,
        timeoutMs: STEP_TIMEOUT_MS[id] ?? 120_000,
        env: command === "docker" ? { COMPOSE_PROJECT_NAME: config.projectName, ...env } : env,
      });
      record.steps.push({
        id,
        label,
        ok: result.ok,
        exitCode: result.exitCode,
        output: result.output,
      });
      await writePersistedState(record);
      return result;
    };

    try {
      record.status = "running";
      record.message = "Checking latest approved release.";
      await writePersistedState(record);

      const envContents = await deps.readEnvFile();
      const tags = readTagState(envContents);
      record.fromTag = tags.currentTag;
      record.fromVersion = tags.currentTag;

      // 1. Resolve latest approved release tag from fixed operator repository.
      const listed = await runStep(
        "resolve",
        "Resolve latest approved release",
        "git",
        ["ls-remote", "--tags", "--", updateRepo],
        gitAuthEnv(updateRepo, config.updateGithubToken),
      );
      if (!listed.ok) {
        record.status = "failed";
        record.error = `Could not read releases from ${updateRepo}.`;
        record.message = `${record.error} No services were changed.`;
        return record;
      }
      const releases = parseLsRemoteReleases(listed.stdout);
      const latest = selectLatestRelease(releases);
      if (latest === null) {
        record.status = "failed";
        record.error = `No approved release tags were found in ${updateRepo}.`;
        record.message = `${record.error} No services were changed.`;
        return record;
      }

      const targetTag = commitImageTag(latest.commit);
      record.toVersion = latest.tag;
      record.toTag = targetTag;
      record.toCommit = latest.commit;

      if (stripImageDigest(tags.currentTag) === targetTag) {
        record.status = "succeeded";
        record.message = `Already running ${latest.tag} (${tags.currentTag}); nothing was changed.`;
        return record;
      }

      // 1b. Preflight disk space check before pulling images or writing PostgreSQL backups.
      const minFreeBytes = config.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
      if (minFreeBytes > 0) {
        let freeBytes = 0;
        try {
          const fsStats = await statfs(config.deployDir);
          freeBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
        } catch {
          freeBytes = 0;
        }
        if (freeBytes < minFreeBytes) {
          record.status = "failed";
          record.error = `Insufficient disk space in ${config.deployDir} (${Math.floor(freeBytes / (1024 * 1024))} MiB free, ${Math.ceil(minFreeBytes / (1024 * 1024))} MiB required).`;
          record.message = `${record.error} Running services were left untouched.`;
          return record;
        }
      }

      // 2. Verify and pull candidate image BEFORE changing any running service or .env.
      record.message = `Pulling candidate image ${targetTag} for ${latest.tag}.`;
      await writePersistedState(record);
      const pullResult = await withRegistryDockerConfig(
        config.image,
        config.registryUser,
        config.registryToken,
        (registryEnv) =>
          runStep(
            "pull",
            `Pull candidate image ${targetTag}`,
            "docker",
            [...baseArgs, "pull", ...config.updateServices],
            { [IMAGE_TAG_ENV]: targetTag, ...registryEnv },
          ),
      );
      if (!pullResult.ok) {
        record.status = "failed";
        record.error = `Candidate image ${imageRef(config.image, targetTag)} is unavailable or could not be pulled.`;
        record.message = `${record.error} Running services were left untouched.`;
        return record;
      }

      // Pin candidate image to its immutable RepoDigest and reject untrusted/mismatched digests.
      let pinnedTag = targetTag;
      const digestInspect = await run(
        "docker",
        [
          "image",
          "inspect",
          "--format",
          "{{json .RepoDigests}}",
          imageRef(config.image, targetTag),
        ],
        { cwd: config.deployDir, timeoutMs: STEP_TIMEOUT_MS.inspect ?? 30_000 },
      );
      if (digestInspect.ok) {
        const digestCheck = extractRepoDigest(config.image, digestInspect.stdout);
        if (!digestCheck.ok) {
          record.status = "failed";
          record.error = digestCheck.reason;
          record.message = `${record.error} Running services were left untouched.`;
          return record;
        }
        if (digestCheck.digest) {
          pinnedTag = `${targetTag}@${digestCheck.digest}`;
          record.toTag = pinnedTag;
          await writePersistedState(record);
        }
      }

      // 3. Check that the previous image is retained locally and capture its exact digest before mutating anything.
      const prevInspect = await runStep(
        "inspect",
        `Verify previous image ${tags.currentTag} is cached locally`,
        "docker",
        [
          "image",
          "inspect",
          "--format",
          "{{json .RepoDigests}}",
          imageRef(config.image, tags.currentTag),
        ],
      );
      const previousImageCached = prevInspect.ok;
      let previousAppPin = tags.currentTag;
      if (prevInspect.ok && !tags.currentTag.includes("@sha256:")) {
        const prevDigest = extractRepoDigest(config.image, prevInspect.stdout);
        if (prevDigest.ok && prevDigest.digest) {
          previousAppPin = `${tags.currentTag}@${prevDigest.digest}`;
        }
      }
      const previousUpdaterTag = readEnvAssignment(envContents, UPDATER_IMAGE_TAG_ENV) || null;

      // 4. Create and verify a PostgreSQL backup BEFORE running migrations or recreating containers.
      record.message = "Creating pre-update PostgreSQL backup.";
      await writePersistedState(record);
      const pgUser = readEnvAssignment(envContents, "POSTGRES_USER") || "rakazo";
      const pgDb = readEnvAssignment(envContents, "POSTGRES_DB") || "rakazo";
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupPath = path.posix.join(
        backupDir,
        `pre-update-${stamp}-${safeFileSegment(stripImageDigest(tags.currentTag))}-to-${safeFileSegment(latest.tag)}.dump`,
      );
      const backupFn = deps.backupDatabase ?? defaultBackupDatabase;
      const backupResult = await backupFn({
        composeBaseArgs: baseArgs,
        postgresUser: pgUser,
        postgresDb: pgDb,
        outputPath: backupPath,
      });
      record.steps.push({
        id: "backup",
        label: "Create pre-update PostgreSQL backup",
        ok: backupResult.ok,
        exitCode: backupResult.exitCode,
        output: backupResult.output,
      });
      if (!backupResult.ok) {
        record.status = "failed";
        record.error = "Pre-update PostgreSQL backup failed.";
        record.message = `${record.error} Update aborted before migrations or service changes.`;
        await writePersistedState(record);
        return record;
      }

      // Validate backup integrity (PGDMP custom-format magic header + pg_restore --list on host runs).
      let backupValid = false;
      let backupVerifyOutput = "Backup file is missing or corrupted.";
      try {
        const handle = await open(backupPath, "r");
        try {
          const header = Buffer.alloc(5);
          const { bytesRead } = await handle.read(header, 0, 5, 0);
          backupValid = bytesRead === 5 && header.toString("ascii") === "PGDMP";
          if (!backupValid) {
            backupVerifyOutput = "PostgreSQL backup failed PGDMP custom-archive header validation.";
          } else {
            backupVerifyOutput = "Verified PGDMP custom-format backup header.";
          }
        } finally {
          await handle.close();
        }
      } catch (error) {
        backupVerifyOutput =
          error instanceof Error ? error.message : "Could not read backup file for verification.";
      }
      if (backupValid && run === runHostCommand) {
        const listResult = await runDockerFileToStdin(
          [...baseArgs, "exec", "-T", "postgres", "pg_restore", "--list"],
          backupPath,
          {
            cwd: config.deployDir,
            timeoutMs: STEP_TIMEOUT_MS.backup ?? 600_000,
            env: { COMPOSE_PROJECT_NAME: config.projectName },
          },
        );
        backupValid = listResult.ok;
        backupVerifyOutput = listResult.ok
          ? "Verified PostgreSQL backup archive via pg_restore --list."
          : `Backup archive failed pg_restore --list verification: ${listResult.output}`;
      }
      record.steps.push({
        id: "verify-backup",
        label: "Verify pre-update PostgreSQL backup integrity",
        ok: backupValid,
        exitCode: backupValid ? 0 : 1,
        output: backupVerifyOutput,
      });
      if (!backupValid) {
        record.status = "failed";
        record.error = "Pre-update PostgreSQL backup failed integrity verification.";
        record.message = `${record.error} Update aborted before migrations or service changes.`;
        await writePersistedState(record);
        return record;
      }
      record.backupPath = backupPath;
      await writePersistedState(record);

      // 4b. Snapshot previous Compose configuration and .env so rollback restores exact files.
      const composeSnapshot = await snapshotComposeConfig(record.id);

      // 5. Persist target tag (digest-pinned when pulled from a registry) and retain previous tag in .env.
      const revertAssignments: Record<string, string> = {
        [IMAGE_TAG_ENV]: previousAppPin,
        [PREVIOUS_IMAGE_TAG_ENV]: tags.previousTag ?? previousAppPin,
      };
      if (previousUpdaterTag) {
        revertAssignments[UPDATER_IMAGE_TAG_ENV] = previousUpdaterTag;
      }
      const nextAssignments: Record<string, string> = {
        ...missingSecretAssignments(envContents),
        [IMAGE_TAG_ENV]: pinnedTag,
        [PREVIOUS_IMAGE_TAG_ENV]: previousAppPin,
      };
      if (previousUpdaterTag) {
        nextAssignments[PREVIOUS_UPDATER_IMAGE_TAG_ENV] = previousUpdaterTag;
      }
      await deps.writeEnvAssignments(nextAssignments);

      // 6. Run Rakazo migrations (preserving -- deferred) and recreate services with --wait.
      record.message = `Applying migrations and rolling out ${latest.tag}.`;
      await writePersistedState(record);
      const up = composeUpArgv(composeTarget);
      const recreateResult = await runStep(
        "recreate",
        `Migrate and recreate ${config.updateServices.join(", ")}`,
        "docker",
        up.args,
        { [IMAGE_TAG_ENV]: pinnedTag, GIT_SHA: latest.commit },
      );

      let uniformVersionsOk = recreateResult.ok;
      let rolloutFailureOutput = recreateResult.output;
      if (recreateResult.ok && run === runHostCommand) {
        const expectedImageRes = await run(
          "docker",
          ["image", "inspect", "--format", "{{.Id}}", imageRef(config.image, pinnedTag)],
          { cwd: config.deployDir, timeoutMs: STEP_TIMEOUT_MS.inspect ?? 30_000 },
        );
        const expectedImageId = expectedImageRes.ok ? expectedImageRes.stdout.trim() : "";
        const observedIds = new Map<string, string>();
        for (const service of config.updateServices) {
          const cidRes = await run("docker", [...baseArgs, "ps", "-q", service], {
            cwd: config.deployDir,
            timeoutMs: STEP_TIMEOUT_MS.inspect ?? 30_000,
            env: { COMPOSE_PROJECT_NAME: config.projectName },
          });
          const cid = cidRes.ok ? cidRes.stdout.trim().split(/\s+/)[0] : "";
          if (!cid) {
            observedIds.set(service, "missing");
            continue;
          }
          const imgRes = await run("docker", ["inspect", "--format", "{{.Image}}", cid], {
            cwd: config.deployDir,
            timeoutMs: STEP_TIMEOUT_MS.inspect ?? 30_000,
          });
          observedIds.set(service, imgRes.ok ? imgRes.stdout.trim() : "unknown");
        }
        const uniqueIds = new Set(observedIds.values());
        const mismatch =
          uniqueIds.size !== 1 ||
          uniqueIds.has("missing") ||
          uniqueIds.has("unknown") ||
          (expectedImageId.length > 0 && !uniqueIds.has(expectedImageId));
        const summary = [...observedIds.entries()].map(([svc, id]) => `${svc}=${id}`).join(", ");
        record.steps.push({
          id: "verify-versions",
          label: "Verify all services run the exact candidate image digest",
          ok: !mismatch,
          exitCode: mismatch ? 1 : 0,
          output: mismatch
            ? `Mixed or unexpected service versions detected (${summary}; expected=${expectedImageId}).`
            : `All services verified on uniform image (${summary}).`,
        });
        await writePersistedState(record);
        if (mismatch) {
          uniformVersionsOk = false;
          rolloutFailureOutput = `Mixed service versions detected after rollout: ${summary}`;
        }
      }

      if (uniformVersionsOk) {
        record.status = "succeeded";
        record.message = `Updated to ${latest.tag} (${pinnedTag}). Backup saved at ${backupPath}.`;
        await bestEffort(
          "prune obsolete update images",
          deps.readEnvFile().then((env) => pruneUpdateImages(config, env, run)),
        );
        return record;
      }

      // 7. Rollout failed: inspect detached container logs before deciding whether app rollback is safe.
      if (!recreateResult.ok && run === runHostCommand) {
        const logsRes = await run(
          "docker",
          [...baseArgs, "logs", "--no-color", "--tail", "80", ...config.updateServices],
          {
            cwd: config.deployDir,
            timeoutMs: STEP_TIMEOUT_MS.inspect ?? 30_000,
            env: { COMPOSE_PROJECT_NAME: config.projectName },
          },
        );
        if (logsRes.output) {
          rolloutFailureOutput = `${rolloutFailureOutput}\n${logsRes.output}`;
        }
      }
      // Restore previous Compose config + .env pins (app & updater) and roll back ONLY if schema supports it.
      // Never automatically restore a database snapshot over live data.
      await bestEffort(
        "restore previous compose configuration",
        restoreComposeConfig(composeSnapshot),
      );
      await bestEffort(
        "restore previous image tags in .env",
        deps.writeEnvAssignments(revertAssignments),
      );
      const schemaCheck = schemaSupportsAppRollback(rolloutFailureOutput);
      if (!previousImageCached) {
        record.status = "failed";
        record.error = `Rollout of ${latest.tag} failed.`;
        record.rollbackSkippedReason = `Previous image ${previousAppPin} was not cached locally; automatic image rollback was skipped.`;
        record.message = `${record.error} ${record.rollbackSkippedReason} Pre-update backup remains at ${backupPath} and was not automatically restored.`;
        return record;
      }
      if (!schemaCheck.allowed) {
        record.status = "failed";
        record.error = `Rollout of ${latest.tag} failed.`;
        record.rollbackSkippedReason = schemaCheck.reason;
        record.message = `${record.error} ${schemaCheck.reason} Pre-update backup remains at ${backupPath} and was not automatically restored.`;
        return record;
      }

      record.message = `Rollout failed; rolling back application image to ${previousAppPin}.`;
      await writePersistedState(record);
      const recoverEnv: Record<string, string> = { [IMAGE_TAG_ENV]: previousAppPin };
      if (previousUpdaterTag) {
        recoverEnv[UPDATER_IMAGE_TAG_ENV] = previousUpdaterTag;
      }
      const recoverResult = await runStep(
        "recover",
        `Roll back application image to ${previousAppPin}`,
        "docker",
        up.args,
        recoverEnv,
      );
      if (recoverResult.ok) {
        record.status = "rolled_back";
        record.rolledBack = true;
        record.error = `Rollout of ${latest.tag} failed health checks.`;
        record.message = `Rollout of ${latest.tag} failed; rolled back application image to ${previousAppPin}. Database backup remains at ${backupPath} (not automatically restored).`;
      } else {
        record.status = "failed";
        record.rolledBack = false;
        record.error = `Rollout of ${latest.tag} failed and automatic rollback to ${previousAppPin} also failed.`;
        record.message = `${record.error} Manual intervention is required. Database backup remains at ${backupPath} (not automatically restored).`;
      }
      return record;
    } catch (error) {
      record.status = "failed";
      record.error = error instanceof Error ? error.message : String(error);
      record.message = `Update failed unexpectedly: ${record.error}`;
      return record;
    } finally {
      record.finishedAt = new Date().toISOString();
      deps.setBusy(false);
      activePromise = null;
      await releaseDeploymentLock();
      await writePersistedState(record);
    }
  }

  async function queueUpdate(rawBody: unknown): Promise<{
    queued: true;
    status: AdminServerUpdateResult;
  }> {
    await loadInitialState();
    if (deps.isBusy()) {
      throw new UpdateRefused("An update is already in progress.");
    }
    const bodyObj = (rawBody ?? {}) as Record<string, unknown>;
    // Reject any attempt to pass repo, branch, image, command, or deploy path.
    const allowedKeys = new Set(["triggeredBy"]);
    for (const key of Object.keys(bodyObj)) {
      if (!allowedKeys.has(key)) {
        throw new UpdateRefused(`Unexpected parameter "${key}" is not allowed.`);
      }
    }
    const actorParsed = AdminServerUpdateActorSchema.safeParse(bodyObj.triggeredBy);
    if (!actorParsed.success) {
      throw new UpdateRefused("triggeredBy userId and email are required.");
    }
    const startedBy: AdminServerUpdateActor = actorParsed.data;
    const envContents = await deps.readEnvFile();
    const tags = readTagState(envContents);
    const updateId = randomUUID();
    const startedAt = new Date().toISOString();
    const lockAcquired = await acquireDeploymentLock({
      updateId,
      pid: process.pid,
      startedAt,
      fromTag: tags.currentTag,
      previousUpdaterTag: readEnvAssignment(envContents, UPDATER_IMAGE_TAG_ENV) || null,
      configSnapshotDir: path.posix.join(backupDir, "config-snapshots", safeFileSegment(updateId)),
    });
    if (!lockAcquired) {
      throw new UpdateRefused("An update lock is already held by another deployment.");
    }

    deps.setBusy(true);
    const initial: AdminServerUpdateResult = {
      id: updateId,
      status: "queued",
      startedAt,
      finishedAt: null,
      startedBy,
      fromVersion: tags.currentTag,
      toVersion: null,
      fromTag: tags.currentTag,
      toTag: null,
      fromCommit: null,
      toCommit: null,
      backupPath: null,
      rolledBack: false,
      rollbackSkippedReason: null,
      message: "Update queued.",
      error: null,
      steps: [],
    };
    await writePersistedState(initial);

    activePromise = executeManagedUpdate(initial);
    return { queued: true, status: { ...initial } };
  }

  return {
    getState,
    queueUpdate,
    waitForActive: () => activePromise,
  };
}
