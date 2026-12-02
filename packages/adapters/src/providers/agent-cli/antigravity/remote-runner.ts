import { createHash, timingSafeEqual } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { runHeadlessTask } from "./headless-cli.js";
import type { TaskOutcome, TaskUpdate } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { resolveWorkspace } from "./task-policy.js";

export type RemoteRunnerState = "online" | "offline";

export interface RegisteredRemoteRunner {
  id: string;
  label: string;
  tokenHash: Buffer;
  allowedRoots: string[];
  lastHeartbeatMs: number;
  heartbeatTtlMs: number;
  maxConcurrentTasks: number;
  activeTasks: number;
}

export class RunnerAuthError extends ClientError {
  constructor(message = "Invalid runner credentials.") {
    super("FORBIDDEN", message, "runner_auth_failed");
    this.name = "RunnerAuthError";
  }
}

export class RunnerOfflineError extends ClientError {
  constructor(message = "The assigned development computer runner is offline.") {
    super("CONFLICT", message, "runner_offline");
    this.name = "RunnerOfflineError";
  }
}

export function hashRunnerToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

export function verifyRunnerToken(token: string, expectedHash: Buffer): boolean {
  const actual = hashRunnerToken(token);
  if (actual.length !== expectedHash.length) return false;
  return timingSafeEqual(actual, expectedHash);
}

/**
 * Coordinates optional remote development computer runners. Runners connect outbound using a
 * device token, send heartbeats, and execute tasks strictly inside their workspace allowlist
 * with zero unrestricted shell access.
 */
export class RemoteRunnerRegistry {
  private readonly runners = new Map<string, RegisteredRemoteRunner>();
  private readonly activeControllers = new Map<string, AbortController>();

  register(input: {
    id: string;
    label: string;
    token: string;
    allowedRoots: readonly string[];
    heartbeatTtlMs?: number;
    maxConcurrentTasks?: number;
    nowMs?: number;
  }): RegisteredRemoteRunner {
    const entry: RegisteredRemoteRunner = {
      id: input.id,
      label: input.label,
      tokenHash: hashRunnerToken(input.token),
      allowedRoots: [...input.allowedRoots],
      lastHeartbeatMs: input.nowMs ?? Date.now(),
      heartbeatTtlMs: input.heartbeatTtlMs ?? 60_000,
      maxConcurrentTasks: input.maxConcurrentTasks ?? 2,
      activeTasks: 0,
    };
    this.runners.set(entry.id, entry);
    return entry;
  }

  heartbeat(runnerId: string, token: string, nowMs = Date.now()): void {
    const runner = this.runners.get(runnerId);
    if (!runner || !verifyRunnerToken(token, runner.tokenHash)) {
      throw new RunnerAuthError();
    }
    runner.lastHeartbeatMs = nowMs;
  }

  status(runnerId: string, nowMs = Date.now()): RemoteRunnerState {
    const runner = this.runners.get(runnerId);
    if (!runner) return "offline";
    return nowMs - runner.lastHeartbeatMs <= runner.heartbeatTtlMs ? "online" : "offline";
  }

  cancelTask(taskId: string): boolean {
    const controller = this.activeControllers.get(taskId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  async runTask(input: {
    runnerId: string;
    token: string;
    taskId: string;
    prompt: string;
    workspace: string;
    access: TaskAccess;
    model?: string;
    timeoutMs?: number;
    command?: string;
    nowMs?: number;
    onUpdate?: (update: TaskUpdate) => void;
  }): Promise<TaskOutcome> {
    const runner = this.runners.get(input.runnerId);
    if (!runner || !verifyRunnerToken(input.token, runner.tokenHash)) {
      throw new RunnerAuthError();
    }
    if (this.status(input.runnerId, input.nowMs) !== "online") {
      throw new RunnerOfflineError();
    }
    if (runner.activeTasks >= runner.maxConcurrentTasks) {
      throw new ClientError(
        "TOO_MANY_REQUESTS",
        "Runner concurrency limit reached; retry once an active task finishes.",
        "runner_busy",
      );
    }

    const safeWorkspace = await resolveWorkspace(input.workspace, runner.allowedRoots);
    const controller = new AbortController();
    this.activeControllers.set(input.taskId, controller);
    runner.activeTasks += 1;
    try {
      return await runHeadlessTask({
        command: input.command,
        prompt: input.prompt,
        workspace: safeWorkspace,
        allowedRoots: runner.allowedRoots,
        access: input.access,
        model: input.model,
        timeoutMs: input.timeoutMs,
        signal: controller.signal,
        onUpdate: input.onUpdate,
      });
    } finally {
      runner.activeTasks = Math.max(0, runner.activeTasks - 1);
      this.activeControllers.delete(input.taskId);
    }
  }
}
