import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ClientError } from "@rakazo/core";
import { probeCliStatus, runHeadlessTask } from "./headless-cli.js";
import type { TaskOutcome, TaskUpdate } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { resolveWorkspace } from "./task-policy.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface VpsServiceOptions {
  host?: string;
  port?: number;
  authToken: string;
  allowedRoots: readonly string[];
  maxConcurrentTasks?: number;
  command?: string;
  env?: NodeJS.ProcessEnv;
}

export interface VpsHealthResponse {
  status: "online" | "auth_required" | "offline";
  installed: boolean;
  authenticated: boolean;
  authMethod: "cli-session" | "api-key" | "adc" | "none";
  cliVersion?: string;
  activeTasks: number;
  maxConcurrentTasks: number;
  allowedRoots: string[];
  uptimeSeconds: number;
}

export interface VpsTaskRequest {
  taskId: string;
  botId?: string;
  prompt: string;
  workspace: string;
  access: TaskAccess;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  conversationId?: string;
  timeoutMs?: number;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function verifyBearer(header: string | undefined, expectedHash: Buffer): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const candidate = sha256(header.slice("Bearer ".length).trim());
  return candidate.length === expectedHash.length && timingSafeEqual(candidate, expectedHash);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 256 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new ClientError("BAD_REQUEST", "Request body too large.");
    chunks.push(buf);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

/**
 * Isolated loopback-only VPS execution service for Google Antigravity.
 * Runs under an unprivileged service user (`seda-antigravity`), NEVER binds to a public interface,
 * authenticates callers via a local `chmod 600` bearer token, enforces workspace isolation and
 * concurrency limits, streams NDJSON task events, and supports live task cancellation.
 */
export function createVpsAntigravityServer(options: VpsServiceOptions): {
  server: Server;
  start: () => Promise<{ host: string; port: number; url: string }>;
  stop: () => Promise<void>;
} {
  const host = options.host ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new ClientError(
      "FORBIDDEN",
      `VPS Antigravity service must bind to loopback only (refused ${host}).`,
      "non_loopback_bind_refused",
    );
  }
  if (!options.authToken.trim()) {
    throw new ClientError("BAD_REQUEST", "VPS service requires a non-empty authToken.");
  }

  const expectedHash = sha256(options.authToken);
  const maxConcurrentTasks = options.maxConcurrentTasks ?? 2;
  const startedAtMs = Date.now();
  const activeControllers = new Map<string, AbortController>();

  const server = createServer(async (req, res) => {
    if (!verifyBearer(req.headers.authorization, expectedHash)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    const url = new URL(req.url ?? "/", `http://${host}`);

    if (req.method === "GET" && url.pathname === "/health") {
      const probe = await probeCliStatus({ command: options.command, env: options.env });
      const body: VpsHealthResponse = {
        status: !probe.installed ? "offline" : probe.authenticated ? "online" : "auth_required",
        installed: probe.installed,
        authenticated: probe.authenticated,
        authMethod: probe.authMethod,
        cliVersion: probe.version,
        activeTasks: activeControllers.size,
        maxConcurrentTasks,
        allowedRoots: [...options.allowedRoots],
        uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1_000),
      };
      sendJson(res, 200, body);
      return;
    }

    if (req.method === "GET" && url.pathname === "/models") {
      const probe = await probeCliStatus({ command: options.command, env: options.env });
      sendJson(res, 200, {
        models: [{ id: "auto", label: "Auto" }, ...probe.models],
      });
      return;
    }

    const cancelMatch = /^\/tasks\/([^/]+)\/cancel$/.exec(url.pathname);
    if (req.method === "POST" && cancelMatch) {
      const taskId = decodeURIComponent(cancelMatch[1]!);
      const controller = activeControllers.get(taskId);
      if (!controller) {
        sendJson(res, 404, { error: "Task not active" });
        return;
      }
      controller.abort();
      sendJson(res, 200, { canceled: true, taskId });
      return;
    }

    if (req.method === "POST" && url.pathname === "/tasks") {
      if (activeControllers.size >= maxConcurrentTasks) {
        sendJson(res, 429, { error: "VPS Antigravity concurrency limit reached." });
        return;
      }

      let payload: VpsTaskRequest;
      try {
        payload = (await readJsonBody(req)) as VpsTaskRequest;
      } catch {
        sendJson(res, 400, { error: "Invalid JSON request body." });
        return;
      }

      let safeWorkspace: string;
      try {
        safeWorkspace = await resolveWorkspace(payload.workspace, options.allowedRoots);
      } catch (error) {
        sendJson(res, 403, {
          error: error instanceof Error ? error.message : "Workspace refused.",
        });
        return;
      }

      const controller = new AbortController();
      activeControllers.set(payload.taskId, controller);
      req.on("close", () => {
        if (!res.writableEnded) controller.abort();
      });

      res.writeHead(200, {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store",
      });

      try {
        const outcome = await runHeadlessTask({
          command: options.command,
          env: options.env,
          prompt: payload.prompt,
          workspace: safeWorkspace,
          allowedRoots: options.allowedRoots,
          access: payload.access,
          model: payload.model,
          effort: payload.effort,
          conversationId: payload.conversationId,
          timeoutMs: payload.timeoutMs,
          signal: controller.signal,
          onUpdate: (update: TaskUpdate) => {
            if (!res.writableEnded) {
              res.write(`${JSON.stringify({ kind: "update", update })}\n`);
            }
          },
        });
        if (!res.writableEnded) {
          res.write(`${JSON.stringify({ kind: "outcome", outcome })}\n`);
          res.end();
        }
      } finally {
        activeControllers.delete(payload.taskId);
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  return {
    server,
    start: () =>
      new Promise((resolveStart, rejectStart) => {
        server.once("error", rejectStart);
        server.listen(options.port ?? 4195, host, () => {
          server.off("error", rejectStart);
          const addr = server.address() as AddressInfo;
          resolveStart({ host, port: addr.port, url: `http://${host}:${addr.port}` });
        });
      }),
    stop: () =>
      new Promise((resolveStop) => {
        for (const controller of activeControllers.values()) controller.abort();
        server.close(() => resolveStop());
      }),
  };
}

/**
 * Loopback HTTP client used by Rakazo API/worker to communicate with the isolated
 * `seda-antigravity` VPS systemd service.
 */
export class VpsAntigravityClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly baseUrl: string,
    private readonly authToken: string,
    fetchImpl: typeof fetch = fetch,
  ) {
    const parsed = new URL(baseUrl);
    if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
      throw new ClientError(
        "FORBIDDEN",
        `VPS Antigravity client only connects to loopback hosts (refused ${parsed.hostname}).`,
      );
    }
    this.fetchImpl = fetchImpl;
  }

  private headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.authToken}`,
      "content-type": "application/json",
    };
  }

  async health(): Promise<VpsHealthResponse> {
    const res = await this.fetchImpl(new URL("/health", this.baseUrl), {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`VPS health check failed (HTTP ${res.status}).`);
    return (await res.json()) as VpsHealthResponse;
  }

  async listModels(): Promise<{ id: string; label: string }[]> {
    const res = await this.fetchImpl(new URL("/models", this.baseUrl), {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`VPS model discovery failed (HTTP ${res.status}).`);
    const body = (await res.json()) as { models: { id: string; label: string }[] };
    return body.models;
  }

  async cancelTask(taskId: string): Promise<boolean> {
    const res = await this.fetchImpl(
      new URL(`/tasks/${encodeURIComponent(taskId)}/cancel`, this.baseUrl),
      { method: "POST", headers: this.headers() },
    );
    return res.ok;
  }

  async runTask(
    task: VpsTaskRequest,
    onUpdate?: (update: TaskUpdate) => void,
  ): Promise<TaskOutcome> {
    const res = await this.fetchImpl(new URL("/tasks", this.baseUrl), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(task),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`VPS task rejected (HTTP ${res.status}): ${text}`);
    }
    const text = await res.text();
    let finalOutcome: TaskOutcome | undefined;
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const frame = JSON.parse(line) as
        | { kind: "update"; update: TaskUpdate }
        | { kind: "outcome"; outcome: TaskOutcome };
      if (frame.kind === "update") onUpdate?.(frame.update);
      else if (frame.kind === "outcome") finalOutcome = frame.outcome;
    }
    if (!finalOutcome) throw new Error("VPS task stream ended without a terminal outcome.");
    return finalOutcome;
  }
}
