import { ClientError } from "@rakazo/core";
import type { AntigravityConnectionConfig } from "./connection-config.js";
import { isAntigravityProviderEnabled } from "./feature-flag.js";
import { runHeadlessTask } from "./headless-cli.js";
import { runSdkTask } from "./sdk-bridge.js";
import type { TaskOutcome, TaskUpdate } from "./task-events.js";

export type BotExecutionPhase =
  | "Queued"
  | "Running"
  | "Waiting for approval"
  | "Testing"
  | "Completed"
  | "Failed"
  | "Cancelled"
  | "Offline";

export class AntigravityUnavailableError extends ClientError {
  constructor(message: string, code = "antigravity_unavailable") {
    super("CONFLICT", message, code);
    this.name = "AntigravityUnavailableError";
  }
}

export function mapTaskOutcomeToPhase(outcome: TaskOutcome): BotExecutionPhase {
  switch (outcome.status) {
    case "SUCCESS":
      return "Completed";
    case "CANCELED":
    case "INTERRUPTED":
      return "Cancelled";
    case "REFUSED":
    case "WAITING":
      return "Waiting for approval";
    case "NOT_INSTALLED":
      return "Offline";
    default:
      return "Failed";
  }
}

/**
 * Per-bot execution coordinator for Google Antigravity. Enforces the feature flag, enforces
 * per-bot concurrency isolation (one busy bot never blocks another), and never falls back to a
 * different model provider on failure.
 */
export class AntigravityBotCoordinator {
  private readonly activePerBot = new Map<string, number>();

  async runBotTask(input: {
    botId: string;
    config: AntigravityConnectionConfig;
    prompt: string;
    workspace: string;
    allowedRoots: readonly string[];
    conversationId?: string;
    signal?: AbortSignal;
    command?: string;
    python?: string;
    env?: NodeJS.ProcessEnv;
    onPhase?: (phase: BotExecutionPhase) => void;
    onUpdate?: (update: TaskUpdate) => void;
  }): Promise<{ outcome: TaskOutcome; phase: BotExecutionPhase }> {
    if (!isAntigravityProviderEnabled(input.env)) {
      throw new ClientError(
        "FORBIDDEN",
        "Google Antigravity provider is disabled on this deployment.",
        "provider_disabled",
      );
    }

    const current = this.activePerBot.get(input.botId) ?? 0;
    if (current >= input.config.maxConcurrentTasks) {
      throw new ClientError(
        "TOO_MANY_REQUESTS",
        "This bot has reached its concurrent task limit.",
        "bot_concurrency_limit",
      );
    }

    this.activePerBot.set(input.botId, current + 1);
    input.onPhase?.("Queued");

    try {
      input.onPhase?.("Running");
      const timeoutMs = input.config.timeoutSeconds * 1_000;
      const outcome =
        input.config.executionMode === "sdk"
          ? await runSdkTask({
              python: input.python,
              prompt: input.prompt,
              workspace: input.workspace,
              allowedRoots: input.allowedRoots,
              access: input.config.access,
              model: input.config.model,
              conversationId: input.conversationId,
              timeoutMs,
              signal: input.signal,
              env: input.env,
              onUpdate: input.onUpdate,
            })
          : await runHeadlessTask({
              command: input.command,
              prompt: input.prompt,
              workspace: input.workspace,
              allowedRoots: input.allowedRoots,
              access: input.config.access,
              model: input.config.model,
              effort: input.config.reasoningEffort,
              conversationId: input.conversationId,
              timeoutMs,
              signal: input.signal,
              env: input.env,
              onUpdate: input.onUpdate,
            });

      const phase = mapTaskOutcomeToPhase(outcome);
      input.onPhase?.(phase);
      if (outcome.status === "NOT_INSTALLED") {
        throw new AntigravityUnavailableError(
          outcome.error ?? "Google Antigravity is not installed on this host.",
        );
      }
      return { outcome, phase };
    } finally {
      const next = (this.activePerBot.get(input.botId) ?? 1) - 1;
      if (next <= 0) this.activePerBot.delete(input.botId);
      else this.activePerBot.set(input.botId, next);
    }
  }
}
