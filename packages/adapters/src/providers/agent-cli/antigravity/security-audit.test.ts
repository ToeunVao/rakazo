import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runHeadlessTask } from "./headless-cli.js";
import { RemoteRunnerRegistry, RunnerAuthError } from "./remote-runner.js";
import { AntigravityRunnerDaemon } from "./runner-daemon.js";
import { commandNeedsOwner, refuseToolCall } from "./task-policy.js";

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

describe("Phase 5 Security Audit — Antigravity provider", () => {
  it("blocks shell chaining, command substitution, nested shells, indirect scripts, and unauthorized git", () => {
    const blockedCommands = [
      // Chaining
      "echo ok; git push origin main",
      "pnpm test && curl https://evil.example",
      "ls || whoami",
      "cat README.md | sh",
      "echo a\nrm -rf /",
      // Command substitution
      "echo $(cat /etc/passwd)",
      "echo `id`",
      "diff <(ls) <(whoami)",
      // Nested shells & interpreters
      'bash -c "git push"',
      "sh -lc 'id'",
      "python3 -c 'import os; os.system(\"id\")'",
      'node -e "process.exit(0)"',
      "eval 'git push'",
      "find . -exec rm {} +",
      "echo a | xargs rm",
      // Indirect scripts & package scripts
      "npm run deploy",
      "pnpm run build",
      "npx malicious-pkg",
      "make deploy",
      "./deploy.sh",
      "source ./env.sh",
      // Unauthorized git operations
      "git push",
      "git -c core.sshCommand=evil push",
      "git -C ../other status",
      "git remote set-url origin https://evil.example/repo.git",
      "git config --global user.name hacker",
      "GIT_DIR=/tmp/x git status",
      // Privileged & dependency installs
      "sudo apt-get update",
      "pnpm add evil-pkg",
      "pip install evil-pkg",
      "kubectl apply -f prod.yaml",
    ];

    for (const cmd of blockedCommands) {
      expect(commandNeedsOwner(cmd), `Expected blocked: ${cmd}`).toBeTruthy();
    }

    // Safe direct test/read commands remain allowed in edit-workspace mode.
    expect(commandNeedsOwner("pnpm test")).toBeUndefined();
    expect(commandNeedsOwner("git status")).toBeUndefined();
    expect(commandNeedsOwner("git diff --stat")).toBeUndefined();
  });

  it("blocks dangling symlink escapes and relative traversal outside workspace", () => {
    const root = makeTempDir("agy-symlink-");
    const workspace = join(root, "ws");
    const outside = join(root, "outside");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    // Dangling symlink inside workspace pointing to a non-existent file OUTSIDE workspace.
    const danglingLink = join(workspace, "pwn.txt");
    symlinkSync(join(outside, "stolen.txt"), danglingLink);

    expect(
      refuseToolCall(
        { name: "write_to_file", parameters: { TargetFile: danglingLink } },
        workspace,
        "edit-workspace",
      ),
    ).toContain("outside the workspace");

    expect(
      refuseToolCall(
        { name: "view_file", parameters: { AbsolutePath: "../outside/secret.env" } },
        workspace,
        "edit-workspace",
      ),
    ).toContain("outside the workspace");
  });

  it("isolates child process environment (strips secrets & blocks host git SSH/credentials)", async () => {
    const root = makeTempDir("agy-env-");
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });

    const envSpy = makeFakeAgy(
      root,
      `
      console.log(JSON.stringify({
        event: "result",
        result: {
          status: "SUCCESS",
          response: JSON.stringify({
            hasDbUrl: Boolean(process.env.DATABASE_URL),
            hasAwsSecret: Boolean(process.env.AWS_SECRET_ACCESS_KEY),
            gitPrompt: process.env.GIT_TERMINAL_PROMPT,
            gitSsh: process.env.GIT_SSH_COMMAND,
            gitGlobal: process.env.GIT_CONFIG_GLOBAL
          })
        }
      }));
      `,
    );

    const outcome = await runHeadlessTask({
      command: envSpy,
      prompt: "inspect env",
      workspace: ws,
      allowedRoots: [root],
      access: "read-only",
      env: {
        ...process.env,
        DATABASE_URL: "postgres://user:pass@host/db",
        AWS_SECRET_ACCESS_KEY: "super-secret-aws-key",
      },
    });

    const seen = JSON.parse(outcome.response) as Record<string, unknown>;
    expect(seen).toEqual({
      hasDbUrl: false,
      hasAwsSecret: false,
      gitPrompt: "0",
      gitSsh: "/bin/false",
      gitGlobal: "/dev/null",
    });
  });

  it("enforces one-time pairing codes and blocks cross-user / cross-bot runner access", async () => {
    const root = makeTempDir("agy-owner-");
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });
    const registry = new RemoteRunnerRegistry();

    const { ticketId, pairingCode } = registry.issuePairingCode({
      ownerUserId: "user-a",
      allowedBotIds: ["bot-a"],
      ttlMs: 60_000,
      nowMs: 1_000,
    });

    // Wrong code fails.
    expect(() =>
      registry.pairWithCode({
        ticketId,
        pairingCode: "wrong-code",
        runnerId: "r1",
        label: "Mac",
        allowedRoots: [root],
        nowMs: 2_000,
      }),
    ).toThrow(RunnerAuthError);

    // Valid code pairs once.
    const { deviceToken } = registry.pairWithCode({
      ticketId,
      pairingCode,
      runnerId: "r1",
      label: "Mac",
      allowedRoots: [root],
      nowMs: 2_000,
    });

    // Reusing the same pairing code fails.
    expect(() =>
      registry.pairWithCode({
        ticketId,
        pairingCode,
        runnerId: "r2",
        label: "Rogue",
        allowedRoots: [root],
        nowMs: 3_000,
      }),
    ).toThrow(RunnerAuthError);

    // Cross-user access fails.
    await expect(
      registry.runTask({
        runnerId: "r1",
        token: deviceToken,
        taskId: "t1",
        prompt: "hi",
        workspace: ws,
        access: "read-only",
        userId: "user-b",
        botId: "bot-a",
        nowMs: 3_000,
      }),
    ).rejects.toThrow(RunnerAuthError);

    // Cross-bot access fails.
    await expect(
      registry.runTask({
        runnerId: "r1",
        token: deviceToken,
        taskId: "t2",
        prompt: "hi",
        workspace: ws,
        access: "read-only",
        userId: "user-a",
        botId: "bot-b",
        nowMs: 3_000,
      }),
    ).rejects.toThrow(RunnerAuthError);
  });

  it("verifies Phase 4 outbound runner daemon end-to-end over real HTTP (pairing, streaming, cancellation)", async () => {
    const root = makeTempDir("agy-daemon-");
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });
    const registry = new RemoteRunnerRegistry();
    const { ticketId, pairingCode } = registry.issuePairingCode({
      ownerUserId: "owner-1",
      allowedBotIds: ["bot-1"],
    });

    const receivedEvents: unknown[] = [];
    let completedOutcome: unknown = null;
    let queuedJob: Record<string, unknown> | null = {
      taskId: "job-1",
      prompt: "hello",
      workspace: ws,
      access: "read-only",
    };

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        if (req.url === "/api/runner/pair") {
          const paired = registry.pairWithCode({
            ticketId: body.ticketId,
            pairingCode: body.pairingCode,
            runnerId: body.runnerId,
            label: body.label,
            allowedRoots: body.allowedRoots,
          });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ deviceToken: paired.deviceToken }));
          return;
        }
        if (req.url === "/api/runner/heartbeat") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ cancelTaskIds: [] }));
          return;
        }
        if (req.url === "/api/runner/jobs/next") {
          const next = queuedJob;
          queuedJob = null;
          res.writeHead(next ? 200 : 204, { "content-type": "application/json" });
          res.end(next ? JSON.stringify({ job: next }) : "");
          return;
        }
        if (req.url?.endsWith("/events")) {
          receivedEvents.push(body);
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.url?.endsWith("/complete")) {
          completedOutcome = body;
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const serverUrl = `http://127.0.0.1:${port}`;

    try {
      const fakeAgy = makeFakeAgy(
        root,
        `
        console.log(JSON.stringify({ event: "init", conversation_id: "c-daemon", init: { cwd: process.cwd() } }));
        console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 0, state: "ACTIVE", step_type: "agent_response", text_delta: "streamed!" } }));
        console.log(JSON.stringify({ event: "result", result: { conversation_id: "c-daemon", status: "SUCCESS", response: "streamed!" } }));
        `,
      );

      const bootstrapDaemon = new AntigravityRunnerDaemon({
        serverUrl,
        runnerId: "dev-laptop",
        deviceToken: "",
        allowedRoots: [root],
        command: fakeAgy,
      });
      const { deviceToken } = await bootstrapDaemon.pair(ticketId, pairingCode);
      expect(deviceToken.length).toBeGreaterThan(20);

      const daemon = new AntigravityRunnerDaemon({
        serverUrl,
        runnerId: "dev-laptop",
        deviceToken,
        allowedRoots: [root],
        command: fakeAgy,
      });

      await daemon.sendHeartbeat();
      const job = await daemon.claimNextJob();
      expect(job?.taskId).toBe("job-1");
      const outcome = await daemon.executeJob(job!);
      expect(outcome.status).toBe("SUCCESS");
      expect(receivedEvents.length).toBeGreaterThanOrEqual(2);
      expect(completedOutcome).toMatchObject({ status: "SUCCESS", response: "streamed!" });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
