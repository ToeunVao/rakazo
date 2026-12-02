/**
 * Feature flag controlling whether the per-bot Google Antigravity provider is exposed to users.
 * Disabled by default so deployments must opt in explicitly via `ENABLE_ANTIGRAVITY_PROVIDER=true`.
 */
export function isAntigravityProviderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ENABLE_ANTIGRAVITY_PROVIDER === "true";
}
