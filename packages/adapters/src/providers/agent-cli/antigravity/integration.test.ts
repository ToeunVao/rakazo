import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { autonomousAgentCatalogEntries } from "../../../cli-models/autonomous-catalog.js";
import type { BotExecutionPhase } from "./bot-runtime.js";
import { AntigravityBotCoordinator, AntigravityUnavailableError } from "./bot-runtime.js";
import { buildAntigravityCatalogEntries } from "./catalog.js";
import {
  antigravityConnectionConfigSchema,
  testAntigravityConnection,
} from "./connection-config.js";
import { isAntigravityProviderEnabled } from "./feature-flag.js";
import { ANTIGRAVITY_DISPLAY_NAME, ANTIGRAVITY_PROVIDER_ID } from "./provider-id.js";
import { RemoteRunnerRegistry, RunnerAuthError, RunnerOfflineError } from "./remote-runner.js";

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

describe("Antigravity full provider integration", () => {
  it("gates the provider behind ENABLE_ANTIGRAVITY_PROVIDER (disabled by default)", () => {
    expect(isAntigravityProviderEnabled({})).toBe(false);
    expect(isAntigravityProviderEnabled({ ENABLE_ANTIGRAVITY_PROVIDER: "false" })).toBe(false);
    expect(isAntigravityProviderEnabled({ ENABLE_ANTIGRAVITY_PROVIDER: "true" })).toBe(true);

    expect(autonomousAgentCatalogEntries({})).toEqual([]);
    const enabled = autonomousAgentCatalogEntries({ ENABLE_ANTIGRAVITY_PROVIDER: "true" });
    expect(enabled).toHaveLength(1);
    expect(enabled[0]).toMatchObject({
      provider: ANTIGRAVITY_PROVIDER_ID,
      providerName: ANTIGRAVITY_DISPLAY_NAME,
      id: "auto",
      label: "Auto",
      recommended: true,
    });
  });

  it("builds catalog entries with Auto first and dynamically discovered models", () => {
    const entries = buildAntigravityCatalogEntries([
      { id: "auto", label: "Auto" },
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
    ]);
    expect(entries.map((e) => e.id)).toEqual(["auto", "gemini-4-neon-high"]);
    expect(entries[0]?.recommended).toBe(true);
    expect(entries[1]?.recommended).toBe(false);
  });

  it("tests CLI and SDK connections without fabricating success", async () => {
    const root = makeTempDir("agy-conn-");
    const missingCli = await testAntigravityConnection(
      { executionMode: "cli" },
      { command: join(root, "no-agy"), env: {} },
    );
    expect(missingCli.ok).toBe(false);
    expect(missingCli.installed).toBe(false);

    const missingSdk = await testAntigravityConnection(
      { executionMode: "sdk" },
      { python: join(root, "no-python"), env: {} },
    );
    expect(missingSdk.ok).toBe(false);
    expect(missingSdk.installed).toBe(false);
  });

  it("coordinates per-bot runs with feature-flag check, phase updates, and no silent fallback", async () => {
    const root = makeTempDir("agy-coord-");
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });
    const config = antigravityConnectionConfigSchema.parse({
      executionMode: "cli",
      access: "read-only",
      maxConcurrentTasks: 1,
    });

    const coordinator = new AntigravityBotCoordinator();

    await expect(
      coordinator.runBotTask({
        botId: "bot-1",
        config,
        prompt: "hi",
        workspace: ws,
        allowedRoots: [root],
        env: {},
      }),
    ).rejects.toThrow("disabled");

    await expect(
      coordinator.runBotTask({
        botId: "bot-1",
        config,
        prompt: "hi",
        workspace: ws,
        allowedRoots: [root],
        command: join(root, "missing-agy"),
        env: { ENABLE_ANTIGRAVITY_PROVIDER: "true" },
      }),
    ).rejects.toThrow(AntigravityUnavailableError);

    const fakeAgy = makeFakeAgy(
      root,
      `
      console.log(JSON.stringify({ event: "init", conversation_id: "c1", init: { cwd: process.cwd() } }));
      console.log(JSON.stringify({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "ok" } }));
      `,
    );
    const phases: BotExecutionPhase[] = [];
    const res = await coordinator.runBotTask({
      botId: "bot-1",
      config,
      prompt: "hi",
      workspace: ws,
      allowedRoots: [root],
      command: fakeAgy,
      env: { ...process.env, ENABLE_ANTIGRAVITY_PROVIDER: "true" },
      onPhase: (p) => phases.push(p),
    });
    expect(res.phase).toBe("Completed");
    expect(phases).toEqual(["Queued", "Running", "Completed"]);
  });

  it("enforces remote runner token auth, heartbeat TTL, workspace containment, and cancellation", async () => {
    const root = makeTempDir("agy-runner-");
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });

    const registry = new RemoteRunnerRegistry();
    registry.register({
      id: "runner-1",
      label: "Dev Workstation",
      token: "runner-secret-placeholder",
      allowedRoots: [root],
      heartbeatTtlMs: 10_000,
      nowMs: 1_000,
    });

    expect(registry.status("runner-1", 5_000)).toBe("online");
    expect(registry.status("runner-1", 20_000)).toBe("offline");

    expect(() => registry.heartbeat("runner-1", "wrong-token", 12_000)).toThrow(RunnerAuthError);

    await expect(
      registry.runTask({
        runnerId: "runner-1",
        token: "runner-secret-placeholder",
        taskId: "t1",
        prompt: "hi",
        workspace: ws,
        access: "read-only",
        nowMs: 25_000,
      }),
    ).rejects.toThrow(RunnerOfflineError);

    registry.heartbeat("runner-1", "runner-secret-placeholder", 25_000);
    const fakeAgy = makeFakeAgy(
      root,
      `
      console.log(JSON.stringify({ event: "init", conversation_id: "rc1", init: { cwd: process.cwd() } }));
      setInterval(() => {}, 1000);
      `,
    );

    const pending = registry.runTask({
      runnerId: "runner-1",
      token: "runner-secret-placeholder",
      taskId: "t-cancel",
      prompt: "long",
      workspace: ws,
      access: "read-only",
      command: fakeAgy,
      nowMs: 25_500,
      onUpdate: (u) => {
        if (u.type === "started") registry.cancelTask("t-cancel");
      },
    });
    const outcome = await pending;
    expect(outcome.status).toBe("CANCELED");
  });
});
