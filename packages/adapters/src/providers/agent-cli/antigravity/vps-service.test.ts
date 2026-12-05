import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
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

describe("VPS-native Antigravity service (Unix socket & loopback)", () => {
  it("refuses to bind to non-loopback interfaces and refuses non-loopback client targets", () => {
    expect(() =>
      createVpsAntigravityServer({
        host: "0.0.0.0",
        port: 0,
        authToken: "local-test-token",
        allowedRoots: ["/tmp"],
      }),
    ).toThrow("loopback or Unix socket only");

    expect(() => new VpsAntigravityClient("http://192.168.1.10:4195", "tok")).toThrow(
      "Unix sockets or loopback hosts",
    );
  });

  it("serves authenticated API & worker requests over a restricted Unix domain socket (Rootless Docker transport)", async () => {
    const root = makeTempDir("agy-unix-");
    const home = join(root, "home");
    const ws = join(root, "workspaces", "sedabuy");
    const outside = join(root, "outside");
    const socketPath = join(root, "service.sock");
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
      console.log(JSON.stringify({ event: "init", conversation_id: "unix-c1", init: { cwd: process.cwd() } }));
      console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 0, state: "ACTIVE", step_type: "agent_response", text_delta: "Unix socket stream" } }));
      console.log(JSON.stringify({ event: "result", result: { conversation_id: "unix-c1", status: "SUCCESS", response: "Unix socket stream" } }));
      `,
    );

    const svc = createVpsAntigravityServer({
      socketPath,
      socketMode: 0o660,
      authToken: "unix-socket-secret",
      allowedRoots: [join(root, "workspaces")],
      maxConcurrentTasks: 2,
      command: fakeAgy,
      env: { ...process.env, HOME: home },
    });
    const started = await svc.start();

    try {
      expect(started.transport).toBe("unix");
      expect(started.endpoint).toBe(`unix://${socketPath}`);
      expect(statSync(socketPath).mode & 0o777).toBe(0o660);

      // Wrong token rejected over Unix socket.
      const wrongClient = new VpsAntigravityClient(started.endpoint, "wrong-token");
      await expect(wrongClient.health()).rejects.toThrow("HTTP 401");

      // Authenticated API & worker client succeeds.
      const client = new VpsAntigravityClient(started.endpoint, "unix-socket-secret");
      const health = await client.health();
      expect(health).toMatchObject({
        status: "online",
        transport: "unix",
        installed: true,
        authenticated: true,
        authMethod: "cli-session",
        cliVersion: "1.5.22",
      });

      const models = await client.listModels();
      expect(models.map((m) => m.id)).toEqual(["auto", "gemini-4-neon-high"]);

      const updates: TaskUpdate[] = [];
      const outcome = await client.runTask(
        {
          taskId: "t-unix-1",
          botId: "bot-sedabuy",
          prompt: "hello",
          workspace: ws,
          access: "read-only",
        },
        (u) => updates.push(u),
      );
      expect(outcome.status).toBe("SUCCESS");
      expect(outcome.response).toBe("Unix socket stream");
      expect(updates.some((u) => u.type === "text")).toBe(true);

      // Attempting to target home/.gemini or outside directory is refused with 403.
      await expect(
        client.runTask({
          taskId: "t-escape",
          prompt: "read oauth",
          workspace: home,
          access: "read-only",
        }),
      ).rejects.toThrow("HTTP 403");
    } finally {
      await svc.stop();
    }
  });

  it("also supports authenticated loopback HTTP when explicitly selected", async () => {
    const root = makeTempDir("agy-tcp-");
    const home = join(root, "home");
    mkdirSync(join(home, ".gemini", "antigravity-acp"), { recursive: true });
    writeFileSync(join(home, ".gemini", "antigravity-acp", "acp_token.json"), "{}");
    const fakeAgy = makeFakeAgy(root, `console.log("1.5.22");`);

    const svc = createVpsAntigravityServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "tcp-secret",
      allowedRoots: [root],
      command: fakeAgy,
      env: { ...process.env, HOME: home },
    });
    const started = await svc.start();
    try {
      const client = new VpsAntigravityClient(started.endpoint, "tcp-secret");
      const health = await client.health();
      expect(health.transport).toBe("loopback");
      expect(health.authenticated).toBe(true);
    } finally {
      await svc.stop();
    }
  });

  it("preserves Unix socket 0660 permissions and connectivity across service stop and restart", async () => {
    const root = makeTempDir("agy-restart-");
    const home = join(root, "home");
    const socketPath = join(root, "service.sock");
    mkdirSync(join(home, ".gemini", "antigravity-acp"), { recursive: true });
    writeFileSync(join(home, ".gemini", "antigravity-acp", "acp_token.json"), "{}");
    const fakeAgy = makeFakeAgy(root, `console.log("1.5.22");`);

    const makeSvc = () =>
      createVpsAntigravityServer({
        socketPath,
        socketMode: 0o660,
        authToken: "restart-secret",
        allowedRoots: [root],
        command: fakeAgy,
        env: { ...process.env, HOME: home },
      });

    const first = makeSvc();
    const s1 = await first.start();
    expect(statSync(socketPath).mode & 0o777).toBe(0o660);
    expect((await new VpsAntigravityClient(s1.endpoint, "restart-secret").health()).status).toBe(
      "online",
    );
    await first.stop();

    const second = makeSvc();
    const s2 = await second.start();
    try {
      expect(statSync(socketPath).mode & 0o777).toBe(0o660);
      expect((await new VpsAntigravityClient(s2.endpoint, "restart-secret").health()).status).toBe(
        "online",
      );
    } finally {
      await second.stop();
    }
  });
});
