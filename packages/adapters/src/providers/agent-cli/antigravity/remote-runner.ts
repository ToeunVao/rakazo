import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { runHeadlessTask } from "./headless-cli.js";
import type { TaskOutcome, TaskUpdate } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { resolveWorkspace } from "./task-policy.js";

export type RemoteRunnerState = "online" | "offline";

export interface RegisteredRemoteRunner {
  id: string;
  label: string;
  ownerUserId?: string;
  allowedBotIds?: string[];
  tokenHash: Buffer;
  allowedRoots: string[];
  lastHeartbeatMs: number;
  heartbeatTtlMs: number;
  maxConcurrentTasks: number;
  activeTasks: number;
}

interface PairingTicket {
  codeHash: Buffer;
  ownerUserId: string;
  allowedBotIds?: string[];
  expiresAtMs: number;
  used: boolean;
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
 * Coordinates optional remote development computer runners. Runners pair using a short-lived
 * one-time pairing code, connect outbound using a device token, send heartbeats, and execute
 * tasks strictly inside their workspace allowlist and owner/bot scope with zero inbound ports.
 */
export class RemoteRunnerRegistry {
  private readonly runners = new Map<string, RegisteredRemoteRunner>();
  private readonly pairingTickets = new Map<string, PairingTicket>();
  private readonly activeControllers = new Map<
    string,
    { controller: AbortController; ownerUserId?: string; botId?: string }
  >();

  /** Issues a short-lived, single-use pairing code bound to `ownerUserId`. */
  issuePairingCode(input: {
    ownerUserId: string;
    allowedBotIds?: readonly string[];
    ttlMs?: number;
    nowMs?: number;
  }): { ticketId: string; pairingCode: string; expiresAtMs: number } {
    const ticketId = randomBytes(8).toString("hex");
    const pairingCode = randomBytes(18).toString("base64url");
    const expiresAtMs = (input.nowMs ?? Date.now()) + (input.ttlMs ?? 5 * 60_000);
    this.pairingTickets.set(ticketId, {
      codeHash: hashRunnerToken(pairingCode),
      ownerUserId: input.ownerUserId,
      allowedBotIds: input.allowedBotIds ? [...input.allowedBotIds] : undefined,
      expiresAtMs,
      used: false,
    });
    return { ticketId, pairingCode, expiresAtMs };
  }

  /** Exchanges a valid, unexpired, unused pairing code for a registered runner and device token. */
  pairWithCode(input: {
    ticketId: string;
    pairingCode: string;
    runnerId: string;
    label: string;
    allowedRoots: readonly string[];
    nowMs?: number;
  }): { runner: RegisteredRemoteRunner; deviceToken: string } {
    const ticket = this.pairingTickets.get(input.ticketId);
    const nowMs = input.nowMs ?? Date.now();
    if (
      !ticket ||
      ticket.used ||
      nowMs > ticket.expiresAtMs ||
      !verifyRunnerToken(input.pairingCode, ticket.codeHash)
    ) {
      throw new RunnerAuthError("Pairing code is invalid or expired.");
    }
    ticket.used = true;
    const deviceToken = randomBytes(32).toString("base64url");
    const runner = this.register({
      id: input.runnerId,
      label: input.label,
      ownerUserId: ticket.ownerUserId,
      allowedBotIds: ticket.allowedBotIds,
      token: deviceToken,
      allowedRoots: input.allowedRoots,
      nowMs,
    });
    return { runner, deviceToken };
  }

  register(input: {
    id: string;
    label: string;
    token: string;
    allowedRoots: readonly string[];
    ownerUserId?: string;
    allowedBotIds?: readonly string[];
    heartbeatTtlMs?: number;
    maxConcurrentTasks?: number;
    nowMs?: number;
  }): RegisteredRemoteRunner {
    const entry: RegisteredRemoteRunner = {
      id: input.id,
      label: input.label,
      ownerUserId: input.ownerUserId,
      allowedBotIds: input.allowedBotIds ? [...input.allowedBotIds] : undefined,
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

  cancelTask(taskId: string, caller?: { userId?: string; botId?: string }): boolean {
    const entry = this.activeControllers.get(taskId);
    if (!entry) return false;
    if (entry.ownerUserId && caller?.userId && entry.ownerUserId !== caller.userId) {
      throw new RunnerAuthError("Cannot cancel another user's task.");
    }
    if (entry.botId && caller?.botId && entry.botId !== caller.botId) {
      throw new RunnerAuthError("Cannot cancel another bot's task.");
    }
    entry.controller.abort();
    return true;
  }

  async runTask(input: {
    runnerId: string;
    token: string;
    taskId: string;
    prompt: string;
    workspace: string;
    access: TaskAccess;
    userId?: string;
    botId?: string;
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
    if (runner.ownerUserId && input.userId !== runner.ownerUserId) {
      throw new RunnerAuthError("Cross-user runner access is refused.");
    }
    if (
      runner.allowedBotIds &&
      runner.allowedBotIds.length > 0 &&
      (!input.botId || !runner.allowedBotIds.includes(input.botId))
    ) {
      throw new RunnerAuthError("Cross-bot runner access is refused.");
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
    this.activeControllers.set(input.taskId, {
      controller,
      ownerUserId: runner.ownerUserId,
      botId: input.botId,
    });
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
