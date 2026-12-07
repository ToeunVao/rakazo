/**
 * Prompt builder for generating valid Open Bot Avatar JSON definitions from natural-language
 * descriptions. Derived from Dominik Scholz's `open-bot-avatar` generate-avatar skill
 * (MIT License, Copyright (c) 2026 Dominik Scholz).
 */

export const OPEN_BOT_AVATAR_GENERATION_INSTRUCTIONS = `Design one geometry-only Open Bot Avatar JSON definition for the requested character or role.

Output rules:
- Reply with ONLY one compact valid JSON object on a single line. No markdown fences, no commentary.
- Schema: {"version":1,"id":"lowercase-slug","name":"Display Name","body":{"path":"..."},"eyes":{"x":50,"y":50,"spacing":16,"scale":1.1}}
- Geometry rules:
  - Fixed 0 0 100 100 viewBox; keep body coordinates inside 8..92.
  - One filled monochrome SVG path string using only SVG path commands (M, L, H, V, C, S, Q, T, A, Z).
  - Never include <svg>, <script>, URLs, colors, styles, or extra fields.
  - Give the face-bearing body mass plenty of room so both eyes sit comfortably inside the silhouette with clear margin from edges and holes.
  - Eyes: x and y near the center of the face area, spacing 12..24, scale 0.8..1.35.`;

/** Builds a ready-to-send prompt asking an authorized bot (such as SEDA Creative) for an Open Bot Avatar JSON. */
export function buildOpenBotAvatarPrompt(description: string): string {
  const clean = description.trim();
  return `${OPEN_BOT_AVATAR_GENERATION_INSTRUCTIONS}\n\nAvatar description: ${clean}`;
}
