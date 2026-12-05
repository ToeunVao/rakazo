import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, unlinkSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { ClientError } from "@rakazo/core";
import { probeCliStatus, runHeadlessTask } from "./headless-cli.js";
import type { TaskOutcome, TaskUpdate } from "./task-events.js";
import type { TaskAccess } from "./task-policy.js";
import { resolveWorkspace } from "./task-policy.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface VpsServiceOptions {
  /** Preferred for Rootless Docker: restricted Unix domain socket (zero TCP ports). */
  socketPath?: string;
  /** Mode applied to `socketPath` after bind (default 0o660). */
  socketMode?: number;
  /** Optional loopback-only TCP host (used only when `socketPath` is omitted). */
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
  transport: "unix" | "loopback";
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

function removeStaleSocket(socketPath: string): void {
  try {
    unlinkSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * Isolated VPS execution service for Google Antigravity.
 * Supports restricted Unix domain sockets (preferred for Rootless Docker — zero TCP ports, zero
 * firewall changes, zero host networking) or loopback-only TCP (`127.0.0.1`), NEVER public binds.
 */
export function createVpsAntigravityServer(options: VpsServiceOptions): {
  server: Server;
  start: () => Promise<{ transport: "unix" | "loopback"; endpoint: string; port?: number }>;
  stop: () => Promise<void>;
} {
  const transport: "unix" | "loopback" = options.socketPath ? "unix" : "loopback";
  const host = options.host ?? "127.0.0.1";
  if (transport === "loopback" && !LOOPBACK_HOSTS.has(host)) {
    throw new ClientError(
      "FORBIDDEN",
      `VPS Antigravity service must bind to loopback or Unix socket only (refused ${host}).`,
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

    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && url.pathname === "/health") {
      const probe = await probeCliStatus({ command: options.command, env: options.env });
      const body: VpsHealthResponse = {
        status: !probe.installed ? "offline" : probe.authenticated ? "online" : "auth_required",
        transport,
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
          sandbox: true,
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
        if (options.socketPath) {
          removeStaleSocket(options.socketPath);
          server.listen(options.socketPath, () => {
            server.off("error", rejectStart);
            chmodSync(options.socketPath!, options.socketMode ?? 0o660);
            resolveStart({ transport: "unix", endpoint: `unix://${options.socketPath}` });
          });
          return;
        }
        server.listen(options.port ?? 4195, host, () => {
          server.off("error", rejectStart);
          const addr = server.address() as AddressInfo;
          resolveStart({
            transport: "loopback",
            endpoint: `http://${host}:${addr.port}`,
            port: addr.port,
          });
        });
      }),
    stop: () =>
      new Promise((resolveStop) => {
        for (const controller of activeControllers.values()) controller.abort();
        server.close(() => {
          if (options.socketPath) removeStaleSocket(options.socketPath);
          resolveStop();
        });
      }),
  };
}

/**
 * Authenticated HTTP client used by Rakazo API and worker containers to reach the host
 * `seda-antigravity` service over either a mounted Unix domain socket (`unix:///run/seda-antigravity/service.sock`)
 * or loopback TCP (`http://127.0.0.1:4195`). Never connects to non-loopback network hosts.
 */
export class VpsAntigravityClient {
  private readonly socketPath?: string;
  private readonly loopbackUrl?: URL;

  constructor(
    endpoint: string,
    private readonly authToken: string,
  ) {
    if (endpoint.startsWith("unix://")) {
      this.socketPath = endpoint.slice("unix://".length);
      if (!this.socketPath) {
        throw new ClientError("BAD_REQUEST", "Unix socket endpoint cannot be empty.");
      }
    } else {
      const parsed = new URL(endpoint);
      if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
        throw new ClientError(
          "FORBIDDEN",
          `VPS Antigravity client only connects to Unix sockets or loopback hosts (refused ${parsed.hostname}).`,
        );
      }
      this.loopbackUrl = parsed;
    }
  }

  private request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    onLine?: (line: string) => void,
  ): Promise<{ status: number; text: string }> {
    return new Promise((resolveReq, rejectReq) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = httpRequest(
        this.socketPath
          ? {
              socketPath: this.socketPath,
              path,
              method,
              headers: {
                authorization: `Bearer ${this.authToken}`,
                "content-type": "application/json",
                ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
              },
            }
          : {
              hostname: this.loopbackUrl!.hostname,
              port: this.loopbackUrl!.port,
              path,
              method,
              headers: {
                authorization: `Bearer ${this.authToken}`,
                "content-type": "application/json",
                ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
              },
            },
        (res) => {
          let all = "";
          let pending = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            all += chunk;
            if (onLine) {
              pending += chunk;
              let idx = pending.indexOf("\n");
              while (idx !== -1) {
                const line = pending.slice(0, idx).trim();
                pending = pending.slice(idx + 1);
                if (line) onLine(line);
                idx = pending.indexOf("\n");
              }
            }
          });
          res.on("end", () => {
            if (onLine && pending.trim()) onLine(pending.trim());
            resolveReq({ status: res.statusCode ?? 0, text: all });
          });
        },
      );
      req.on("error", rejectReq);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async health(): Promise<VpsHealthResponse> {
    const res = await this.request("GET", "/health");
    if (res.status !== 200) throw new Error(`VPS health check failed (HTTP ${res.status}).`);
    return JSON.parse(res.text) as VpsHealthResponse;
  }

  async listModels(): Promise<{ id: string; label: string }[]> {
    const res = await this.request("GET", "/models");
    if (res.status !== 200) throw new Error(`VPS model discovery failed (HTTP ${res.status}).`);
    return (JSON.parse(res.text) as { models: { id: string; label: string }[] }).models;
  }

  async cancelTask(taskId: string): Promise<boolean> {
    const res = await this.request("POST", `/tasks/${encodeURIComponent(taskId)}/cancel`);
    return res.status === 200;
  }

  async runTask(
    task: VpsTaskRequest,
    onUpdate?: (update: TaskUpdate) => void,
  ): Promise<TaskOutcome> {
    let finalOutcome: TaskOutcome | undefined;
    const res = await this.request("POST", "/tasks", task, (line) => {
      try {
        const frame = JSON.parse(line) as
          | { kind: "update"; update: TaskUpdate }
          | { kind: "outcome"; outcome: TaskOutcome };
        if (frame.kind === "update") onUpdate?.(frame.update);
        else if (frame.kind === "outcome") finalOutcome = frame.outcome;
      } catch {
        // Ignore non-JSON error bodies; status check below throws.
      }
    });
    if (res.status !== 200) {
      throw new Error(`VPS task rejected (HTTP ${res.status}): ${res.text}`);
    }
    if (!finalOutcome) throw new Error("VPS task stream ended without a terminal outcome.");
    return finalOutcome;
  }
}
