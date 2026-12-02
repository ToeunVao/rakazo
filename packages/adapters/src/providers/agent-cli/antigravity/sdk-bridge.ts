import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { deadlineSignal } from "@rakazo/core";
import { redactSensitiveText } from "@rakazo/logging";
import { cliEnv, stopProcessTree } from "../../../cli-models/cli-process.js";
import type { TaskOutcome, TaskStatus, TaskUpdate, TaskUsage } from "./task-events.js";
import { parseHeadlessLine, RESULT_STATUSES } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { OWNER_APPROVAL_COMMANDS, refuseToolCall, resolveWorkspace } from "./task-policy.js";

const WORKER_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "sdk-worker.py");

export interface SdkProbeResult {
  installed: boolean;
  authenticated: boolean;
  authMethod: "api-key" | "adc" | "none";
  version?: string;
  detail: string;
}

export interface SdkTaskInput {
  prompt: string;
  workspace: string;
  allowedRoots: readonly string[];
  access: TaskAccess;
  model?: string;
  systemInstructions?: string;
  conversationId?: string;
  saveDir?: string;
  vertex?: boolean;
  project?: string;
  location?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  python?: string;
  workerScript?: string;
  env?: NodeJS.ProcessEnv;
  onUpdate?: (update: TaskUpdate) => void;
}

const SDK_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_APPLICATION_CREDENTIALS",
];

/**
 * Probes whether the official `google-antigravity` Python package is available in the chosen
 * Python runtime and whether an API key or Google Cloud ADC configuration is present.
 */
export async function probeSdkStatus(options?: {
  python?: string;
  workerScript?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<SdkProbeResult> {
  const python = options?.python ?? "python3";
  const workerScript = options?.workerScript ?? WORKER_SCRIPT;
  const env = cliEnv(options?.env ?? process.env, SDK_ENV_KEYS);

  return new Promise((resolvePromise) => {
    const child = spawn(python, [workerScript, "probe"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => stopProcessTree(child), 5_000);
    child.stdout?.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.stderr?.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolvePromise({
        installed: false,
        authenticated: false,
        authMethod: "none",
        detail: redactSensitiveText(error.message),
      });
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          installed?: boolean;
          authenticated?: boolean;
          auth_method?: "api-key" | "adc" | "none";
          version?: string;
          error?: string;
        };
        const installed = Boolean(parsed.installed);
        const authenticated = Boolean(parsed.authenticated);
        const authMethod = parsed.auth_method ?? "none";
        resolvePromise({
          installed,
          authenticated,
          authMethod,
          version: parsed.version,
          detail: installed
            ? authenticated
              ? `Antigravity Python SDK ${parsed.version ?? ""} ready (${authMethod}).`.trim()
              : `Antigravity Python SDK ${parsed.version ?? ""} installed; set GEMINI_API_KEY or Vertex AI ADC.`.trim()
            : redactSensitiveText(
                parsed.error ?? (stderr.trim() || "google-antigravity is not installed."),
              ),
        });
      } catch {
        resolvePromise({
          installed: false,
          authenticated: false,
          authMethod: "none",
          detail: redactSensitiveText(stderr.trim() || "Unable to probe google-antigravity SDK."),
        });
      }
    });
  });
}

function toTaskStatus(raw: string): TaskStatus {
  return (RESULT_STATUSES as readonly string[]).includes(raw) ? (raw as TaskStatus) : "FAILED";
}

/**
 * Runs a single task through the isolated `google-antigravity` Python SDK worker, sharing the
 * same workspace containment, owner-approval boundaries, streaming updates, and cancellation.
 */
export async function runSdkTask(input: SdkTaskInput): Promise<TaskOutcome> {
  const workspace = await resolveWorkspace(input.workspace, input.allowedRoots);
  const python = input.python ?? "python3";
  const workerScript = input.workerScript ?? WORKER_SCRIPT;
  const env = cliEnv(input.env ?? process.env, SDK_ENV_KEYS);
  const signal =
    input.timeoutMs !== undefined ? deadlineSignal(input.timeoutMs, input.signal) : input.signal;

  if (signal?.aborted) {
    return {
      status:
        signal.reason instanceof Error && signal.reason.name === "TimeoutError"
          ? "TIMED_OUT"
          : "CANCELED",
      response: "",
      error: "Task aborted before start.",
      commands: [],
    };
  }

  return new Promise<TaskOutcome>((resolvePromise) => {
    const child = spawn(python, [workerScript, "run"], {
      cwd: workspace,
      env,
      stdio: ["pipe", "pipe", "pipe"],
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
      try {
        child.stdin?.write(`${JSON.stringify({ event: "cancel" })}\n`);
      } catch {
        // Ignore broken pipe when child already exited.
      }
      setTimeout(() => stopProcessTree(child), 250);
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
      const event = parseHeadlessLine(line);
      if (!event || settled) return;
      if (event.event === "init") {
        conversationId = event.conversation_id ?? conversationId;
        input.onUpdate?.({
          type: "started",
          conversationId,
          permissionMode: event.init.permission_mode,
          model: event.init.model,
        });
      } else if (event.event === "step_update") {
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
      } else if (event.event === "result") {
        const res = event.result;
        conversationId = res.conversation_id ?? conversationId;
        terminalStatus = toTaskStatus(res.status);
        if (res.response) responseText = res.response;
        terminalError = res.error;
        usage = res.usage;
        durationSeconds = res.duration_seconds;
      }
    });

    child.stderr?.on("data", (c: Buffer) => {
      stderrText += c.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        status: error.code === "ENOENT" ? "NOT_INSTALLED" : "FAILED",
        conversationId,
        response: responseText,
        error: error.message,
        usage,
        durationSeconds,
        commands,
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      finish({
        status: terminalStatus ?? (code === 0 ? "SUCCESS" : "FAILED"),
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

    const payload = {
      workspace,
      prompt: input.prompt,
      access: input.access,
      model: input.model,
      system_instructions: input.systemInstructions,
      conversation_id: input.conversationId,
      save_dir: input.saveDir,
      vertex: input.vertex,
      project: input.project,
      location: input.location,
      blocked_patterns: OWNER_APPROVAL_COMMANDS,
    };
    child.stdin?.write(`${JSON.stringify(payload)}\n`);
  });
}
