import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { deadlineSignal } from "@rakazo/core";
import { redactSensitiveText } from "@rakazo/logging";
import { cliEnv, stopProcessTree } from "../../../cli-models/cli-process.js";
import type {
  HeadlessEvent,
  TaskOutcome,
  TaskStatus,
  TaskUpdate,
  TaskUsage,
} from "./task-events.js";
import { parseHeadlessLine, RESULT_STATUSES } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { ISOLATED_CHILD_ENV, refuseToolCall, resolveWorkspace } from "./task-policy.js";

export interface CliModelChoice {
  id: string;
  label: string;
}

export interface CliProbeResult {
  installed: boolean;
  authenticated: boolean;
  authMethod: "cli-session" | "api-key" | "adc" | "none";
  version?: string;
  models: CliModelChoice[];
  detail: string;
}

export interface HeadlessTaskInput {
  prompt: string;
  workspace: string;
  allowedRoots: readonly string[];
  access: TaskAccess;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  conversationId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  command?: string;
  env?: NodeJS.ProcessEnv;
  sandbox?: boolean;
  onUpdate?: (update: TaskUpdate) => void;
}

const SIGN_IN_CANDIDATES = ["acp_token.json", "acp_business_token.json"];

async function hasCliSession(home: string): Promise<boolean> {
  const dir = join(home, ".gemini", "antigravity-acp");
  for (const file of SIGN_IN_CANDIDATES) {
    try {
      await fsAccess(join(dir, file), fsConstants.R_OK);
      return true;
    } catch {
      // Check next candidate.
    }
  }
  return false;
}

function runQuickCommand(
  command: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs = 5_000,
): Promise<{ ok: boolean; stdout: string; stderr: string; notFound?: boolean }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, [...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      stopProcessTree(child);
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        stdout,
        stderr: redactSensitiveText(error.message),
        notFound: error.code === "ENOENT",
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({
        ok: code === 0,
        stdout: stdout.trim(),
        stderr: redactSensitiveText(stderr.trim()),
      });
    });
  });
}

/**
 * Parse `agy models` output lines such as:
 * `gemini-4-neon-high   Gemini 4 Neon (High)`
 */
export function parseCliModelsOutput(output: string): CliModelChoice[] {
  const seen = new Set<string>();
  const models: CliModelChoice[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Available") || line.startsWith("---")) continue;
    const match = /^([a-z0-9][a-z0-9._-]{1,80})\s+(.+)$/i.exec(line);
    if (!match) continue;
    const [, id, label] = match;
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: label.trim() });
  }
  return models;
}

/**
 * Probes `agy` installation, credential readiness, and dynamic model catalog.
 * Never fabricates credentials or falls back to another provider.
 */
export async function probeCliStatus(options?: {
  command?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<CliProbeResult> {
  const command = options?.command ?? "agy";
  const sourceEnv = options?.env ?? process.env;
  const env = cliEnv(sourceEnv, [
    "GEMINI_HOME",
    "AGY_ADC_AUTH",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
  ]);
  const versionRes = await runQuickCommand(command, ["--version"], env);
  if (versionRes.notFound) {
    return {
      installed: false,
      authenticated: false,
      authMethod: "none",
      models: [],
      detail: `Antigravity CLI (${command}) is not installed on this host.`,
    };
  }

  const home = sourceEnv.HOME ?? homedir();
  const hasSession = await hasCliSession(home);
  const hasApiKey = Boolean(sourceEnv.GEMINI_API_KEY?.trim());
  const hasAdc = sourceEnv.AGY_ADC_AUTH === "true";

  const authMethod: CliProbeResult["authMethod"] = hasSession
    ? "cli-session"
    : hasApiKey
      ? "api-key"
      : hasAdc
        ? "adc"
        : "none";

  const modelsRes = await runQuickCommand(command, ["models"], env);
  const models = modelsRes.ok ? parseCliModelsOutput(modelsRes.stdout) : [];

  return {
    installed: true,
    authenticated: authMethod !== "none",
    authMethod,
    version: versionRes.ok ? versionRes.stdout.split(/\r?\n/)[0] : undefined,
    models,
    detail:
      authMethod === "none"
        ? "Antigravity CLI is installed, but no signed-in session was found. Run `agy` or `agy acp --login`."
        : `Antigravity CLI ready (${authMethod}).`,
  };
}

function toTaskStatus(raw: string): TaskStatus {
  return (RESULT_STATUSES as readonly string[]).includes(raw) ? (raw as TaskStatus) : "FAILED";
}

/**
 * Executes a single Antigravity CLI headless task (`agy -p ... --output-format stream-json`),
 * enforcing workspace containment, command approval boundaries, streaming updates, and cancellation.
 */
export async function runHeadlessTask(input: HeadlessTaskInput): Promise<TaskOutcome> {
  const workspace = await resolveWorkspace(input.workspace, input.allowedRoots);
  const command = input.command ?? "agy";
  const sourceEnv = input.env ?? process.env;
  const env = {
    ...cliEnv(sourceEnv, [
      "GEMINI_HOME",
      "AGY_ADC_AUTH",
      "GOOGLE_CLOUD_PROJECT",
      "GOOGLE_CLOUD_LOCATION",
      "GOOGLE_CLOUD_QUOTA_PROJECT",
      "GOOGLE_GEMINI_BASE_URL",
      ...(sourceEnv.GEMINI_API_KEY ? ["GEMINI_API_KEY"] : []),
    ]),
    ...ISOLATED_CHILD_ENV,
  };

  const args: string[] = [
    "-p",
    input.prompt,
    "--output-format",
    "stream-json",
    "--mode",
    input.access === "read-only" ? "plan" : "accept-edits",
  ];
  if (input.sandbox !== false) args.push("--sandbox");
  if (input.model && input.model !== "auto") args.push("--model", input.model);
  if (input.effort) args.push("--effort", input.effort);
  if (input.conversationId) args.push("--conversation", input.conversationId);

  const signal =
    input.timeoutMs !== undefined ? deadlineSignal(input.timeoutMs, input.signal) : input.signal;

  if (signal?.aborted) {
    return {
      status:
        signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
          ? "TIMED_OUT"
          : "CANCELED",
      response: "",
      error: "Task aborted before start.",
      commands: [],
    };
  }

  return new Promise<TaskOutcome>((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: workspace,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    let settled = false;
    let conversationId = input.conversationId;
    let responseText = "";
    let terminalStatus: TaskStatus | undefined;
    let terminalError: string | undefined;
    let usage: TaskUsage | undefined;
    let durationSeconds: number | undefined;
    let stderrText = "";
    const commands: string[] = [];

    const finish = (outcome: TaskOutcome) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      rl.close();
      resolvePromise({
        ...outcome,
        response: redactSensitiveText(outcome.response),
        error: outcome.error ? redactSensitiveText(outcome.error) : undefined,
      });
    };

    const onAbort = () => {
      stopProcessTree(child);
      const isTimeout = signal?.reason instanceof Error && signal.reason.name === "TimeoutError";
      finish({
        status: isTimeout ? "TIMED_OUT" : "CANCELED",
        conversationId,
        response: responseText,
        error: isTimeout ? "Task timed out." : "Task canceled.",
        usage,
        durationSeconds,
        commands,
      });
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const rl = createInterface({ input: child.stdout! });
    rl.on("line", (line) => {
      const event: HeadlessEvent | undefined = parseHeadlessLine(line);
      if (!event || settled) return;

      if (event.event === "init") {
        conversationId = event.conversation_id ?? conversationId;
        input.onUpdate?.({
          type: "started",
          conversationId,
          permissionMode: event.init.permission_mode,
          model: event.init.model,
        });
        return;
      }

      if (event.event === "step_update") {
        const step = event.step_update;
        conversationId = step.conversation_id ?? conversationId;
        if (step.text_delta) {
          responseText += step.text_delta;
          input.onUpdate?.({ type: "text", text: step.text_delta });
        }
        if (step.step_type === "tool" && step.tool_name) {
          const params = step.tool_info?.parameters ?? {};
          const refusal = refuseToolCall(
            { name: step.tool_name, parameters: params },
            workspace,
            input.access,
          );
          if (refusal) {
            input.onUpdate?.({ type: "refused", tool: step.tool_name, reason: refusal });
            stopProcessTree(child);
            finish({
              status: "REFUSED",
              conversationId,
              response: responseText,
              error: refusal,
              usage,
              durationSeconds,
              commands,
            });
            return;
          }
          const cmd =
            step.tool_name === "run_command"
              ? String(params.CommandLine ?? params.command ?? "")
              : undefined;
          if (cmd && step.state === "DONE") commands.push(cmd);
          input.onUpdate?.({
            type: "tool",
            name: step.tool_name,
            state: step.state === "ACTIVE" ? "running" : "done",
            command: cmd,
            error: step.tool_info?.error?.message,
          });
        }
        return;
      }

      if (event.event === "result") {
        const res = event.result;
        conversationId = res.conversation_id ?? conversationId;
        terminalStatus = toTaskStatus(res.status);
        if (res.response) responseText = res.response;
        terminalError = res.error;
        usage = res.usage;
        durationSeconds = res.duration_seconds;
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString("utf8");
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        status: error.code === "ENOENT" ? "NOT_INSTALLED" : "FAILED",
        conversationId,
        response: responseText,
        error:
          error.code === "ENOENT"
            ? `Antigravity CLI (${command}) is not installed.`
            : error.message,
        usage,
        durationSeconds,
        commands,
      });
    });

    child.on("close", (code) => {
      if (settled) return;
      const status: TaskStatus = terminalStatus ?? (code === 0 ? "SUCCESS" : "FAILED");
      finish({
        status,
        conversationId,
        response: responseText,
        error:
          terminalError ??
          (code !== 0 ? stderrText.trim() || `Exited with code ${code}` : undefined),
        usage,
        durationSeconds,
        commands,
      });
    });
  });
}
