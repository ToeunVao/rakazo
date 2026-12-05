import { z } from "zod";
import { probeCliStatus } from "./headless-cli.js";
import { probeSdkStatus } from "./sdk-bridge.js";

export const DEFAULT_VPS_INSTALL_DIR = "/opt/ai-team/antigravity";
export const DEFAULT_VPS_SERVICE_URL = "http://127.0.0.1:4195";

export const antigravityConnectionConfigSchema = z.object({
  executionLocation: z.enum(["vps", "remote"]).default("vps"),
  executionMode: z.enum(["cli", "sdk"]).default("cli"),
  authMethod: z.enum(["cli-session", "api-key", "adc"]).default("cli-session"),
  model: z.string().trim().min(1).default("auto"),
  reasoningEffort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  vpsInstallDir: z.string().trim().default(DEFAULT_VPS_INSTALL_DIR),
  vpsServiceUrl: z.string().trim().default(DEFAULT_VPS_SERVICE_URL),
  workspaceRoot: z.string().trim().optional(),
  access: z.enum(["read-only", "edit-workspace"]).default("read-only"),
  timeoutSeconds: z.number().int().min(10).max(3600).default(300),
  maxConcurrentTasks: z.number().int().min(1).max(8).default(2),
});

export type AntigravityConnectionConfig = z.infer<typeof antigravityConnectionConfigSchema>;

export interface AntigravityConnectionTestResult {
  ok: boolean;
  executionLocation: "vps" | "remote";
  executionMode: "cli" | "sdk";
  vpsStatus: "online" | "auth_required" | "offline";
  installed: boolean;
  authenticated: boolean;
  authMethod: "cli-session" | "api-key" | "adc" | "none";
  version?: string;
  models: { id: string; label: string }[];
  detail: string;
}

/**
 * Tests the configured Antigravity execution mode (Mode A CLI or Mode B Python SDK).
 * Defaults to VPS-hosted execution; never leaks credentials or falls back to another provider.
 */
export async function testAntigravityConnection(
  config: Pick<AntigravityConnectionConfig, "executionMode"> &
    Partial<Pick<AntigravityConnectionConfig, "executionLocation">>,
  options?: { command?: string; python?: string; env?: NodeJS.ProcessEnv },
): Promise<AntigravityConnectionTestResult> {
  const executionLocation = config.executionLocation ?? "vps";

  if (config.executionMode === "sdk") {
    const sdk = await probeSdkStatus({ python: options?.python, env: options?.env });
    return {
      ok: sdk.installed && sdk.authenticated,
      executionLocation,
      executionMode: "sdk",
      vpsStatus: !sdk.installed ? "offline" : sdk.authenticated ? "online" : "auth_required",
      installed: sdk.installed,
      authenticated: sdk.authenticated,
      authMethod: sdk.authMethod,
      version: sdk.version,
      models: [{ id: "auto", label: "Auto" }],
      detail: sdk.detail,
    };
  }

  const cli = await probeCliStatus({ command: options?.command, env: options?.env });
  return {
    ok: cli.installed && cli.authenticated,
    executionLocation,
    executionMode: "cli",
    vpsStatus: !cli.installed ? "offline" : cli.authenticated ? "online" : "auth_required",
    installed: cli.installed,
    authenticated: cli.authenticated,
    authMethod: cli.authMethod,
    version: cli.version,
    models: cli.models.length > 0 ? cli.models : [{ id: "auto", label: "Auto" }],
    detail: cli.detail,
  };
}
