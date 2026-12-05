import type { ModelCatalogEntry } from "@rakazo/contracts";
import type { CliModelChoice } from "./headless-cli.js";
import { ANTIGRAVITY_DISPLAY_NAME, ANTIGRAVITY_PROVIDER_ID } from "./provider-id.js";

/**
 * Builds `ModelCatalogEntry` items for Google Antigravity. Always offers `"auto"` as the
 * recommended default, plus any models dynamically discovered from `agy models`.
 */
export function buildAntigravityCatalogEntries(
  discoveredModels: readonly CliModelChoice[] = [],
): ModelCatalogEntry[] {
  const seen = new Set<string>(["auto"]);
  const base = {
    provider: ANTIGRAVITY_PROVIDER_ID,
    providerName: ANTIGRAVITY_DISPLAY_NAME,
    billing: "Google Antigravity",
    reasoning: true,
    images: true,
    contextWindow: 1_000_000,
    maxTokens: 64_000,
  };

  const entries: ModelCatalogEntry[] = [
    {
      ...base,
      id: "auto",
      label: "Auto",
      recommended: true,
    },
  ];

  for (const model of discoveredModels) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    entries.push({
      ...base,
      id: model.id,
      label: model.label,
      recommended: false,
    });
  }

  return entries;
}
