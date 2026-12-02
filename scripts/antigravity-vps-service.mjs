#!/usr/bin/env node
/**
 * Isolated VPS service for Google Antigravity (`seda-antigravity.service`).
 * Defaults to a restricted Unix domain socket (`/opt/ai-team/antigravity/run/socket/service.sock`)
 * for Rootless Docker container-to-host connectivity with zero open TCP ports.
 */
import { readFileSync } from "node:fs";
import { createVpsAntigravityServer } from "@rakazo/adapters";

const socketPath =
  process.env.ANTIGRAVITY_VPS_SOCKET ?? "/opt/ai-team/antigravity/run/socket/service.sock";
const useTcpLoopback = process.env.ANTIGRAVITY_VPS_TRANSPORT === "loopback";
const host = process.env.ANTIGRAVITY_VPS_HOST ?? "127.0.0.1";
const port = Number(process.env.ANTIGRAVITY_VPS_PORT ?? "4195");
const maxConcurrentTasks = Number(process.env.ANTIGRAVITY_MAX_CONCURRENT ?? "2");
const command = process.env.ANTIGRAVITY_CLI_BIN ?? "/opt/ai-team/antigravity/bin/agy";
const tokenFile =
  process.env.ANTIGRAVITY_TOKEN_FILE ?? "/opt/ai-team/antigravity/run/secrets/service.token";
const allowedRoots = (
  process.env.ANTIGRAVITY_WORKSPACES ??
  "/opt/ai-team/antigravity/workspaces/sedabuy,/opt/ai-team/antigravity/workspaces/rakazo"
)
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

const authToken = (process.env.ANTIGRAVITY_SERVICE_TOKEN ?? readFileSync(tokenFile, "utf8")).trim();

const instance = createVpsAntigravityServer({
  ...(useTcpLoopback ? { host, port } : { socketPath, socketMode: 0o660 }),
  authToken,
  allowedRoots,
  maxConcurrentTasks,
  command,
});

const listening = await instance.start();
console.log(
  `SEDA AI Antigravity VPS service listening on ${listening.endpoint} (workspaces: ${allowedRoots.join(", ")})`,
);

const shutdown = async () => {
  await instance.stop();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
