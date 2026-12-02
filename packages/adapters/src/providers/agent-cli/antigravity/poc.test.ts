import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { probeCliStatus, runHeadlessTask } from "./headless-cli.js";
import { probeSdkStatus, runSdkTask } from "./sdk-bridge.js";
import type { TaskUpdate } from "./task-events.js";
import { WorkspaceRefusedError } from "./task-policy.js";
import { buildDevelopmentReport } from "./task-report.js";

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
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Antigravity provider PoC", () => {
  it("probes CLI installation, account authentication, and dynamic model catalog", async () => {
    const root = makeTempDir("agy-probe-");
    const home = join(root, "home");
    mkdirSync(join(home, ".gemini", "antigravity-acp"), { recursive: true });
    writeFileSync(join(home, ".gemini", "antigravity-acp", "acp_token.json"), "{}");

    const fakeAgy = makeFakeAgy(
      root,
      `
      const args = process.argv.slice(2);
      if (args[0] === "--version") { console.log("agy 1.6.0"); process.exit(0); }
      if (args[0] === "models") {
        console.log("gemini-4-neon-high Gemini 4 Neon (High)");
        console.log("gemini-4-hydrogen-medium Gemini 4 Hydrogen (Medium)");
        process.exit(0);
      }
      `,
    );

    const status = await probeCliStatus({
      command: fakeAgy,
      env: { ...process.env, HOME: home },
    });

    expect(status).toMatchObject({
      installed: true,
      authenticated: true,
      authMethod: "cli-session",
      version: "agy 1.6.0",
    });
    expect(status.models).toEqual([
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
      { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
    ]);

    const missing = await probeCliStatus({ command: join(root, "missing-agy") });
    expect(missing).toMatchObject({ installed: false, authenticated: false, authMethod: "none" });
  });

  it("streams real NDJSON task updates, runs in a git workspace, and builds an accurate report", async () => {
    const root = makeTempDir("agy-run-");
    const workspace = join(root, "repo");
    mkdirSync(workspace, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: workspace });
    execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: workspace });
    execFileSync("git", ["config", "user.name", "Dev"], { cwd: workspace });
    writeFileSync(join(workspace, "README.md"), "# initial\n");
    execFileSync("git", ["add", "README.md"], { cwd: workspace });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: workspace });

    const fakeAgy = makeFakeAgy(
      root,
      `
      const fs = require("node:fs");
      const path = require("node:path");
      console.log(JSON.stringify({
        event: "init",
        conversation_id: "conv-123",
        init: { cwd: process.cwd(), permission_mode: "accept-edits", model: "gemini-4-neon-high" }
      }));
      fs.writeFileSync(path.join(process.cwd(), "hello.ts"), "export const ok = true;\\n");
      console.log(JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          step_index: 0,
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: { name: "run_command", parameters: { CommandLine: "pnpm test" }, output: "pass" }
        }
      }));
      console.log(JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          step_index: 1,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "Created hello.ts"
        }
      }));
      console.log(JSON.stringify({
        event: "result",
        result: {
          conversation_id: "conv-123",
          status: "SUCCESS",
          response: "Created hello.ts and ran pnpm test.",
          duration_seconds: 1.25,
          num_turns: 1,
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 }
        }
      }));
      `,
    );

    const updates: TaskUpdate[] = [];
    const outcome = await runHeadlessTask({
      command: fakeAgy,
      prompt: "Create hello.ts and run tests",
      workspace,
      allowedRoots: [root],
      access: "edit-workspace",
      model: "gemini-4-neon-high",
      onUpdate: (u) => updates.push(u),
    });

    expect(outcome).toMatchObject({
      status: "SUCCESS",
      conversationId: "conv-123",
      response: "Created hello.ts and ran pnpm test.",
      commands: ["pnpm test"],
    });
    expect(updates.map((u) => u.type)).toEqual(["started", "tool", "text"]);

    const report = await buildDevelopmentReport(workspace, outcome);
    expect(report.filesModified).toContain("hello.ts");
    expect(report.commandsExecuted).toEqual(["pnpm test"]);
    expect(report.headCommit).toMatch(/^[0-9a-f]{7,}$/);
    expect(report.usage?.total_tokens).toBe(120);
  });

  it("cancels an active task via AbortSignal and stops the child process", async () => {
    const root = makeTempDir("agy-cancel-");
    const workspace = join(root, "ws");
    mkdirSync(workspace, { recursive: true });
    const fakeAgy = makeFakeAgy(
      root,
      `
      console.log(JSON.stringify({ event: "init", conversation_id: "c-cancel", init: { cwd: process.cwd() } }));
      setInterval(() => {}, 1000);
      `,
    );

    const controller = new AbortController();
    const updates: TaskUpdate[] = [];
    const taskPromise = runHeadlessTask({
      command: fakeAgy,
      prompt: "Long running task",
      workspace,
      allowedRoots: [root],
      access: "read-only",
      signal: controller.signal,
      onUpdate: (u) => {
        updates.push(u);
        if (u.type === "started") controller.abort();
      },
    });

    const outcome = await taskPromise;
    expect(outcome.status).toBe("CANCELED");
    expect(updates[0]?.type).toBe("started");
  });

  it("enforces workspace containment, symlink guards, read-only mode, and owner-approval commands", async () => {
    const root = makeTempDir("agy-sec-");
    const allowed = join(root, "allowed");
    const outside = join(root, "outside");
    mkdirSync(allowed, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const linkInside = join(allowed, "escape");
    symlinkSync(outside, linkInside);

    await expect(
      runHeadlessTask({
        prompt: "hi",
        workspace: outside,
        allowedRoots: [allowed],
        access: "read-only",
      }),
    ).rejects.toThrow(WorkspaceRefusedError);

    await expect(
      runHeadlessTask({
        prompt: "hi",
        workspace: linkInside,
        allowedRoots: [allowed],
        access: "read-only",
      }),
    ).rejects.toThrow(WorkspaceRefusedError);

    const pushAgy = makeFakeAgy(
      root,
      `
      console.log(JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 0,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: { name: "run_command", parameters: { CommandLine: "git push origin main" } }
        }
      }));
      setTimeout(() => {}, 5000);
      `,
    );

    const refusedPush = await runHeadlessTask({
      command: pushAgy,
      prompt: "Push changes",
      workspace: allowed,
      allowedRoots: [allowed],
      access: "edit-workspace",
    });
    expect(refusedPush.status).toBe("REFUSED");
    expect(refusedPush.error).toContain("owner's approval");

    const writeInReadOnly = makeFakeAgy(
      root,
      `
      console.log(JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 0,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "write_to_file",
          tool_info: { name: "write_to_file", parameters: { TargetFile: "${join(allowed, "a.txt")}" } }
        }
      }));
      `,
    );
    const refusedWrite = await runHeadlessTask({
      command: writeInReadOnly,
      prompt: "Write file",
      workspace: allowed,
      allowedRoots: [allowed],
      access: "read-only",
    });
    expect(refusedWrite.status).toBe("REFUSED");
    expect(refusedWrite.error).toContain("cannot change files");
  });

  it("redacts leaked secrets in stderr/errors and probes the Python SDK worker", async () => {
    const root = makeTempDir("agy-redact-");
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });
    const leakyAgy = makeFakeAgy(
      root,
      `
      console.error("Failed using GEMINI_API_KEY=AIzaSyDummySecretValue123456789012345");
      process.exit(1);
      `,
    );

    const failed = await runHeadlessTask({
      command: leakyAgy,
      prompt: "test",
      workspace: ws,
      allowedRoots: [root],
      access: "read-only",
    });
    expect(failed.status).toBe("FAILED");
    expect(failed.error).not.toContain("AIzaSyDummySecretValue");

    // Verify Mode B Python SDK bridge when the scratch venv is present.
    const scratchPython =
      "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/69bc4be0-c9a2-4d24-877b-74d0cc65add3/scratch/agsdk/bin/python";
    if (existsSync(scratchPython)) {
      const sdkProbe = await probeSdkStatus({
        python: scratchPython,
        env: { ...process.env, GEMINI_API_KEY: "test-placeholder-only" },
      });
      expect(sdkProbe.installed).toBe(true);
      expect(sdkProbe.authenticated).toBe(true);
      expect(sdkProbe.authMethod).toBe("api-key");

      // Also verify SDK bridge refuses out-of-workspace execution before launching Python.
      await expect(
        runSdkTask({
          python: scratchPython,
          prompt: "test",
          workspace: "/etc",
          allowedRoots: [root],
          access: "read-only",
        }),
      ).rejects.toThrow(WorkspaceRefusedError);
    }
  });
});
