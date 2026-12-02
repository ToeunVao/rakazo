import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskUpdate } from "./task-events.js";
import { createVpsAntigravityServer, VpsAntigravityClient } from "./vps-service.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeAgy(binDir: string, scriptBody: string): string {
  const path = join(binDir, "agy");
  writeFileSync(path, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  chmodSync(path, 0o755);
  return path;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("VPS-native Antigravity loopback service", () => {
  it("refuses to bind to non-loopback interfaces and refuses non-loopback client targets", () => {
    expect(() =>
      createVpsAntigravityServer({
        host: "0.0.0.0",
        port: 0,
        authToken: "local-test-token",
        allowedRoots: ["/tmp"],
      }),
    ).toThrow("loopback only");

    expect(() => new VpsAntigravityClient("http://192.168.1.10:4195", "tok")).toThrow(
      "loopback hosts",
    );
  });

  it("authenticates loopback requests, reports health/models, streams tasks, and enforces workspace isolation", async () => {
    const root = makeTempDir("agy-vps-");
    const home = join(root, "home");
    const ws = join(root, "workspaces", "sedabuy");
    const outside = join(root, "outside");
    mkdirSync(join(home, ".gemini", "antigravity-acp"), { recursive: true });
    writeFileSync(join(home, ".gemini", "antigravity-acp", "acp_token.json"), "{}");
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const fakeAgy = makeFakeAgy(
      root,
      `
      const args = process.argv.slice(2);
      if (args[0] === "--version") { console.log("1.5.22"); process.exit(0); }
      if (args[0] === "models") { console.log("gemini-4-neon-high Gemini 4 Neon (High)"); process.exit(0); }
      console.log(JSON.stringify({ event: "init", conversation_id: "vps-c1", init: { cwd: process.cwd() } }));
      console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 0, state: "ACTIVE", step_type: "agent_response", text_delta: "VPS hello" } }));
      console.log(JSON.stringify({ event: "result", result: { conversation_id: "vps-c1", status: "SUCCESS", response: "VPS hello" } }));
      `,
    );

    const svc = createVpsAntigravityServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "vps-loopback-secret",
      allowedRoots: [join(root, "workspaces")],
      maxConcurrentTasks: 2,
      command: fakeAgy,
      env: { ...process.env, HOME: home },
    });
    const started = await svc.start();

    try {
      // Unauthenticated request rejected with 401.
      const unauth = await fetch(`${started.url}/health`);
      expect(unauth.status).toBe(401);

      const client = new VpsAntigravityClient(started.url, "vps-loopback-secret");
      const health = await client.health();
      expect(health).toMatchObject({
        status: "online",
        installed: true,
        authenticated: true,
        authMethod: "cli-session",
        cliVersion: "1.5.22",
        activeTasks: 0,
        maxConcurrentTasks: 2,
      });

      const models = await client.listModels();
      expect(models.map((m) => m.id)).toEqual(["auto", "gemini-4-neon-high"]);

      const updates: TaskUpdate[] = [];
      const outcome = await client.runTask(
        {
          taskId: "t-vps-1",
          botId: "bot-sedabuy",
          prompt: "hello",
          workspace: ws,
          access: "read-only",
        },
        (u) => updates.push(u),
      );
      expect(outcome.status).toBe("SUCCESS");
      expect(outcome.response).toBe("VPS hello");
      expect(updates.some((u) => u.type === "text")).toBe(true);

      // Out-of-workspace request rejected with 403.
      await expect(
        client.runTask({
          taskId: "t-vps-escape",
          prompt: "read prod",
          workspace: outside,
          access: "read-only",
        }),
      ).rejects.toThrow("HTTP 403");
    } finally {
      await svc.stop();
    }
  });
});
