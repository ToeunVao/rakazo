#!/usr/bin/env node
/**
 * Isolated loopback-only VPS service for Google Antigravity (`seda-antigravity.service`).
 * Binds strictly to 127.0.0.1 (never opens any public port).
 */
import { readFileSync } from "node:fs";
import { createVpsAntigravityServer } from "@rakazo/adapters";

const host = process.env.ANTIGRAVITY_VPS_HOST ?? "127.0.0.1";
const port = Number(process.env.ANTIGRAVITY_VPS_PORT ?? "4195");
const maxConcurrentTasks = Number(process.env.ANTIGRAVITY_MAX_CONCURRENT ?? "2");
const command = process.env.ANTIGRAVITY_CLI_BIN ?? "/opt/ai-team/antigravity/bin/agy";
const tokenFile =
  process.env.ANTIGRAVITY_TOKEN_FILE ?? "/opt/ai-team/antigravity/run/service.token";
const allowedRoots = (
  process.env.ANTIGRAVITY_WORKSPACES ??
  "/opt/ai-team/antigravity/workspaces/sedabuy,/opt/ai-team/antigravity/workspaces/rakazo"
)
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

const authToken = (process.env.ANTIGRAVITY_SERVICE_TOKEN ?? readFileSync(tokenFile, "utf8")).trim();

const instance = createVpsAntigravityServer({
  host,
  port,
  authToken,
  allowedRoots,
  maxConcurrentTasks,
  command,
});

const listening = await instance.start();
console.log(
  `SEDA AI Antigravity VPS service listening on ${listening.url} (workspaces: ${allowedRoots.join(", ")})`,
);

const shutdown = async () => {
  await instance.stop();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
