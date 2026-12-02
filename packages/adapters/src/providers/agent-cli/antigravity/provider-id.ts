/**
 * Google's official Antigravity CLI (`agy`) on the server's own host, signed in by the operator.
 * Kept apart from the descriptor so the deployment model can name it without loading anything
 * else.
 */
export const ANTIGRAVITY_CLI_PROVIDER_ID = "antigravity-cli";

/** Per-bot selectable Google Antigravity autonomous software development agent provider. */
export const ANTIGRAVITY_PROVIDER_ID = "antigravity";

export const ANTIGRAVITY_DISPLAY_NAME = "Google Antigravity";
export const ANTIGRAVITY_DESCRIPTION = "Autonomous software development agent";

/** What the deployment's host credentials are, for the existing "Uses this server's own …" line. */
export const ANTIGRAVITY_CLI_CREDENTIAL_SOURCE = "CLI";
