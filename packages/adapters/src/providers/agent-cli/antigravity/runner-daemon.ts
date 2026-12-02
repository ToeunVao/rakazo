import { hostname } from "node:os";
import { abortableDelay } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { runHeadlessTask } from "./headless-cli.js";
import type { TaskOutcome, TaskUpdate } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { resolveWorkspace } from "./task-policy.js";

export interface RunnerDaemonConfig {
  serverUrl: string;
  runnerId: string;
  label?: string;
  deviceToken: string;
  allowedRoots: readonly string[];
  command?: string;
  heartbeatIntervalMs?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RemoteRunnerJob {
  taskId: string;
  prompt: string;
  workspace: string;
  access: TaskAccess;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  conversationId?: string;
  timeoutMs?: number;
}

/**
 * Outbound-only remote development runner daemon. Connects strictly outbound over HTTPS to the
 * SEDA AI server (zero inbound listening ports), sends heartbeats, claims assigned tasks,
 * streams live NDJSON updates back, enforces local workspace isolation, and cancels running
 * child processes when the server signals cancellation.
 */
export class AntigravityRunnerDaemon {
  private readonly fetchImpl: typeof fetch;
  private readonly activeTasks = new Map<string, AbortController>();

  constructor(private readonly config: RunnerDaemonConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private authHeaders(): Record<string, string> {
    return {
      authorization: `Bearer ${this.config.deviceToken}`,
      "content-type": "application/json",
      "x-runner-id": this.config.runnerId,
    };
  }

  async pair(ticketId: string, pairingCode: string): Promise<{ deviceToken: string }> {
    const res = await this.fetchImpl(new URL("/api/runner/pair", this.config.serverUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ticketId,
        pairingCode,
        runnerId: this.config.runnerId,
        label: this.config.label ?? hostname(),
        allowedRoots: this.config.allowedRoots,
      }),
    });
    if (!res.ok) throw new Error(`Runner pairing failed (HTTP ${res.status}).`);
    return (await res.json()) as { deviceToken: string };
  }

  async sendHeartbeat(): Promise<{ cancelTaskIds?: string[] }> {
    const res = await this.fetchImpl(new URL("/api/runner/heartbeat", this.config.serverUrl), {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({
        runnerId: this.config.runnerId,
        label: this.config.label ?? hostname(),
        allowedRoots: this.config.allowedRoots,
        activeTaskIds: [...this.activeTasks.keys()],
      }),
    });
    if (!res.ok) throw new Error(`Heartbeat failed (HTTP ${res.status}).`);
    const body = (await res.json()) as { cancelTaskIds?: string[] };
    for (const id of body.cancelTaskIds ?? []) {
      this.activeTasks.get(id)?.abort();
    }
    return body;
  }

  async claimNextJob(): Promise<RemoteRunnerJob | null> {
    const res = await this.fetchImpl(new URL("/api/runner/jobs/next", this.config.serverUrl), {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify({ runnerId: this.config.runnerId }),
    });
    if (res.status === 204) return null;
    if (!res.ok) throw new Error(`Claim job failed (HTTP ${res.status}).`);
    const body = (await res.json()) as { job?: RemoteRunnerJob | null };
    return body.job ?? null;
  }

  async postEvent(taskId: string, update: TaskUpdate): Promise<void> {
    await this.fetchImpl(
      new URL(`/api/runner/jobs/${encodeURIComponent(taskId)}/events`, this.config.serverUrl),
      {
        method: "POST",
        headers: this.authHeaders(),
        body: JSON.stringify(update),
      },
    );
  }

  async postOutcome(taskId: string, outcome: TaskOutcome): Promise<void> {
    await this.fetchImpl(
      new URL(`/api/runner/jobs/${encodeURIComponent(taskId)}/complete`, this.config.serverUrl),
      {
        method: "POST",
        headers: this.authHeaders(),
        body: JSON.stringify(outcome),
      },
    );
  }

  async executeJob(job: RemoteRunnerJob): Promise<TaskOutcome> {
    const safeWorkspace = await resolveWorkspace(job.workspace, this.config.allowedRoots);
    const controller = new AbortController();
    this.activeTasks.set(job.taskId, controller);
    try {
      const outcome = await runHeadlessTask({
        command: this.config.command,
        prompt: job.prompt,
        workspace: safeWorkspace,
        allowedRoots: this.config.allowedRoots,
        access: job.access,
        model: job.model,
        effort: job.effort,
        conversationId: job.conversationId,
        timeoutMs: job.timeoutMs,
        signal: controller.signal,
        onUpdate: (update) => {
          void bestEffort("runner.postEvent", this.postEvent(job.taskId, update));
        },
      });
      await this.postOutcome(job.taskId, outcome);
      return outcome;
    } finally {
      this.activeTasks.delete(job.taskId);
    }
  }

  /** Runs the outbound heartbeat + job loop with automatic reconnect backoff until `signal` aborts. */
  async runLoop(signal: AbortSignal): Promise<void> {
    let backoffMs = this.config.pollIntervalMs ?? 2_000;
    while (!signal.aborted) {
      try {
        await this.sendHeartbeat();
        const job = await this.claimNextJob();
        if (job) {
          void bestEffort("runner.executeJob", this.executeJob(job));
        }
        backoffMs = this.config.pollIntervalMs ?? 2_000;
      } catch {
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
      await bestEffort("runner.delay", abortableDelay(backoffMs, signal));
    }
    for (const controller of this.activeTasks.values()) controller.abort();
  }
}
