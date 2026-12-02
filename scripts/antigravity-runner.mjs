#!/usr/bin/env node
/**
 * Standalone SEDA AI Antigravity Remote Runner CLI (zero inbound ports).
 *
 * Usage:
 *   node scripts/antigravity-runner.mjs --server https://ai.sedabuy.com \
 *     --runner-id dev-macbook --token <device-token> --workspace /path/to/repo
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    "runner-id": { type: "string" },
    label: { type: "string" },
    token: { type: "string" },
    "ticket-id": { type: "string" },
    "pairing-code": { type: "string" },
    workspace: { type: "string", multiple: true },
    command: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help || !values.server || !values["runner-id"] || !values.workspace?.length) {
  console.log(
    "Usage: antigravity-runner --server <https://...> --runner-id <id> --workspace <dir> [--token <token> | --ticket-id <id> --pairing-code <code>]",
  );
  process.exit(values.help ? 0 : 1);
}

const { AntigravityRunnerDaemon } = await import(
  "../packages/adapters/src/providers/agent-cli/antigravity/runner-daemon.js"
);

let deviceToken = values.token ?? process.env.SEDA_RUNNER_TOKEN ?? "";
const daemon = new AntigravityRunnerDaemon({
  serverUrl: values.server,
  runnerId: values["runner-id"],
  label: values.label,
  deviceToken,
  allowedRoots: values.workspace,
  command: values.command,
});

if (!deviceToken && values["ticket-id"] && values["pairing-code"]) {
  const paired = await daemon.pair(values["ticket-id"], values["pairing-code"]);
  deviceToken = paired.deviceToken;
  console.log("Paired successfully. Store this device token securely in SEDA_RUNNER_TOKEN.");
}

if (!deviceToken) {
  console.error("Missing --token (or SEDA_RUNNER_TOKEN) or --ticket-id + --pairing-code.");
  process.exit(1);
}

const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());

console.log(
  `SEDA AI remote runner '${values["runner-id"]}' connecting outbound to ${values.server} (workspaces: ${values.workspace.join(", ")})`,
);
await daemon.runLoop(controller.signal);
