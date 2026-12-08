import * as z from "zod";
import { Id } from "../ids.js";

export const DeploymentSettingsSchema = z.object({
  ownerUserId: Id.nullable(),
  signupsEnabled: z.boolean(),
  signupAllowlist: z.array(z.string()),
  hasDeploymentModelCredential: z.boolean(),
  defaultProvider: z.string().nullable(),
  defaultModel: z.string().nullable(),
  computerHost: z.enum(["docker", "this-mac"]).nullable(),
  canChooseHostComputer: z.boolean(),
  sandboxProvider: z.string(),
});

export const ServerUpdateSourceSchema = z.object({
  repoUrl: z.string().max(400),
  branch: z.string().max(200),
  official: z.boolean(),
});

export const ServerUpdateStepSchema = z.object({
  id: z.string().max(40),
  label: z.string().max(200),
  ok: z.boolean(),
  exitCode: z.number().int().nullable(),
  output: z.string().max(8_001),
});

/** How an update reaches new code: published images, a build on the server, or a git checkout. */
export const ServerUpdateStrategySchema = z.enum(["pull", "build", "checkout"]);

/** `sidecar` is the Compose deployment; `checkout` is a supervised source install. */
export const ServerUpdateModeSchema = z.enum(["sidecar", "checkout", "unavailable"]);

/**
 * What Settings should render for a deployment owner.
 * `sidecar`: Check / Update / Rollback through the updater sidecar.
 * `compose`: Compose install without a reachable sidecar; show host pull/up commands.
 * `source`: git checkout / `pnpm dev`; show terminal commands, never a fake Apply.
 */
export const ServerUpdateInstallKindSchema = z.enum(["sidecar", "compose", "source"]);

export const ServerUpdateRunSchema = z.object({
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  ok: z.boolean(),
  fromCommit: z.string().nullable(),
  toCommit: z.string().nullable(),
  fromTag: z.string().nullable(),
  toTag: z.string().nullable(),
  strategy: ServerUpdateStrategySchema.nullable(),
  repoUrl: z.string().max(400),
  branch: z.string().max(200),
  /**
   * `recreated` means the updater sidecar replaced the containers and no restart is owed.
   * `supervised` means the process exited and its supervisor is bringing it back.
   */
  restart: z.enum(["recreated", "supervised", "manual", "not-required"]),
  restartAdvice: z.string(),
  error: z.string().nullable(),
  steps: z.array(ServerUpdateStepSchema),
});
export type ServerUpdateRun = z.infer<typeof ServerUpdateRunSchema>;

export const ServerUpdateStatusSchema = z.object({
  supported: z.boolean(),
  unsupportedReason: z.string().nullable(),
  installKind: ServerUpdateInstallKindSchema,
  /** Host commands to run when `installKind` is not `sidecar`. Empty when the sidecar applies. */
  manualCommands: z.array(z.string()),
  mode: ServerUpdateModeSchema,
  strategy: ServerUpdateStrategySchema.nullable(),
  strategyNote: z.string().nullable(),
  version: z.string(),
  revision: z.string().nullable(),
  commit: z.string().nullable(),
  branch: z.string().nullable(),
  remoteUrl: z.string().nullable(),
  dirty: z.boolean(),
  dirtyPaths: z.array(z.string()),
  image: z.string().nullable(),
  imageTag: z.string().nullable(),
  previousImageTag: z.string().nullable(),
  canRollback: z.boolean(),
  source: ServerUpdateSourceSchema,
  officialRepoUrl: z.string(),
  restartSupervisor: z.enum(["systemd", "pm2", "declared", "none"]),
  restartAdvice: z.string(),
  running: z.boolean(),
  lastRun: ServerUpdateRunSchema.nullable(),
});

export const ServerUpdateCheckSchema = z.object({
  status: z.enum(["unavailable", "dirty", "up-to-date", "available"]),
  reason: z.string().nullable(),
  changed: z.array(z.string()),
  commit: z.string().nullable(),
  targetCommit: z.string().nullable(),
  targetTag: z.string().nullable(),
  behindBy: z.number().int().nonnegative(),
});

export const ServerUpdateRequestSchema = z.object({
  repoUrl: z.string().max(400).optional(),
  branch: z.string().max(200).optional(),
});

export const AdminServerUpdateActorSchema = z.object({
  userId: z.string().max(128),
  email: z.string().max(320),
});
export type AdminServerUpdateActor = z.infer<typeof AdminServerUpdateActorSchema>;

export const AdminServerUpdateOutcomeSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "rolled_back",
]);
export type AdminServerUpdateOutcome = z.infer<typeof AdminServerUpdateOutcomeSchema>;

export const AdminServerUpdateResultSchema = z.object({
  id: z.string().max(128),
  status: AdminServerUpdateOutcomeSchema,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  startedBy: AdminServerUpdateActorSchema.nullable(),
  fromVersion: z.string().max(128).nullable(),
  toVersion: z.string().max(128).nullable(),
  fromTag: z.string().max(128).nullable(),
  toTag: z.string().max(128).nullable(),
  fromCommit: z.string().max(64).nullable(),
  toCommit: z.string().max(64).nullable(),
  backupPath: z.string().max(512).nullable(),
  rolledBack: z.boolean(),
  rollbackSkippedReason: z.string().max(500).nullable(),
  message: z.string().max(1_000),
  error: z.string().max(1_000).nullable(),
  steps: z.array(ServerUpdateStepSchema),
});
export type AdminServerUpdateResult = z.infer<typeof AdminServerUpdateResultSchema>;

export const AdminServerReleaseSchema = z.object({
  tag: z.string().max(128),
  name: z.string().max(200).nullable(),
  commit: z.string().max(64).nullable(),
  imageTag: z.string().max(128).nullable(),
  publishedAt: z.iso.datetime().nullable(),
  notes: z.string().max(20_000).nullable(),
  url: z.string().max(400).nullable(),
});
export type AdminServerRelease = z.infer<typeof AdminServerReleaseSchema>;

export const AdminServerUpdatesStatusSchema = z.object({
  configured: z.boolean(),
  unavailableReason: z.string().max(500).nullable(),
  installedVersion: z.string().max(128),
  installedTag: z.string().max(128).nullable(),
  installedCommit: z.string().max(64).nullable(),
  latestRelease: AdminServerReleaseSchema.nullable(),
  updateAvailable: z.boolean(),
  running: z.boolean(),
  lastUpdate: AdminServerUpdateResultSchema.nullable(),
});
export type AdminServerUpdatesStatus = z.infer<typeof AdminServerUpdatesStatusSchema>;

export const AdminServerUpdatesStartOutputSchema = z.object({
  queued: z.boolean(),
  status: AdminServerUpdateResultSchema,
});
export type AdminServerUpdatesStartOutput = z.infer<typeof AdminServerUpdatesStartOutputSchema>;
