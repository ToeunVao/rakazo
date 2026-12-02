import type { ModelCatalogEntry } from "@rakazo/contracts";
import { buildAntigravityCatalogEntries } from "../providers/agent-cli/antigravity/catalog.js";
import { isAntigravityProviderEnabled } from "../providers/agent-cli/antigravity/feature-flag.js";

export { AntigravityRunnerDaemon } from "../providers/agent-cli/antigravity/runner-daemon.js";
export {
  createVpsAntigravityServer,
  VpsAntigravityClient,
} from "../providers/agent-cli/antigravity/vps-service.js";

/**
 * Autonomous agent provider catalog entries enabled on this deployment. Returns `[]` unless
 * `ENABLE_ANTIGRAVITY_PROVIDER=true` is explicitly configured.
 */
export function autonomousAgentCatalogEntries(
  env: NodeJS.ProcessEnv = process.env,
): ModelCatalogEntry[] {
  return isAntigravityProviderEnabled(env) ? buildAntigravityCatalogEntries() : [];
}
