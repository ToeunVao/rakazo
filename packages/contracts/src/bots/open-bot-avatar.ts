/**
 * Open Bot Avatar validation, serialization, and security guards.
 *
 * Integrates Dominik Scholz's `open-bot-avatar` v0.5.2
 * (https://github.com/DominikScholz/open-bot-avatar, commit e10afe49d46da8ffcc6545f5d6e8ba1de4ea8c5d).
 * MIT License — Copyright (c) 2026 Dominik Scholz.
 */
import type { AvatarDefinition, AvatarState } from "open-bot-avatar";
import { DEFAULT_COLOR, DEFAULT_DEPTH, DEFAULT_EYE_COLOR, validateAvatar } from "open-bot-avatar";

export type { AvatarDefinition, AvatarState };

export const OPEN_BOT_AVATAR_PREFIX = "oba1:";
export const OPEN_BOT_AVATAR_MAX_LENGTH = 8_192;
export const OPEN_BOT_AVATAR_MAX_PATH_LENGTH = 4_096;
export const OPEN_BOT_AVATAR_MIN_DEPTH = 0;
export const OPEN_BOT_AVATAR_MAX_DEPTH = 14;

export const OPEN_BOT_AVATAR_MATERIALS = ["flat", "glass", "fluffy"] as const;
export type OpenBotAvatarMaterial = (typeof OPEN_BOT_AVATAR_MATERIALS)[number];

export interface OpenBotAvatarConfig {
  definition: AvatarDefinition;
  color: string;
  eyeColor: string;
  depth: number;
  material: OpenBotAvatarMaterial;
}

export type OpenBotAvatarValidationResult =
  | { ok: true; value: OpenBotAvatarConfig }
  | { ok: false; errors: string[] };

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_ENVELOPE_KEYS = new Set(["definition", "color", "eyeColor", "depth", "material"]);
const ALLOWED_DEF_KEYS = new Set(["version", "id", "name", "body", "eyes"]);
const SAFE_SVG_PATH_PATTERN = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\seE]+$/;
const EVENT_HANDLER_PATTERN = /\bon[a-z]{1,24} ?=/;

function containsUnsafeContent(value: string): boolean {
  if (value.includes("<") || value.includes(">")) return true;
  const lower = value.toLowerCase();
  const compact = lower.replace(/\s+/g, "");
  if (
    compact.includes("javascript:") ||
    compact.includes("data:") ||
    compact.includes("http:") ||
    compact.includes("https:") ||
    compact.includes("url(")
  ) {
    return true;
  }
  return EVENT_HANDLER_PATTERN.test(lower.replace(/\s+/g, " "));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasForbiddenKeys(value: unknown, depth = 0): boolean {
  if (depth > 6 || !isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys(value[key], depth + 1)) return true;
  }
  return false;
}

function isMaterial(value: unknown): value is OpenBotAvatarMaterial {
  return (
    typeof value === "string" && (OPEN_BOT_AVATAR_MATERIALS as readonly string[]).includes(value)
  );
}

function normalizeDepth(value: unknown): number | null {
  if (value === undefined) return DEFAULT_DEPTH;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < OPEN_BOT_AVATAR_MIN_DEPTH || value > OPEN_BOT_AVATAR_MAX_DEPTH) return null;
  return Math.round(value * 2) / 2;
}

/**
 * Validates either a bare Open Bot Avatar `AvatarDefinition` or a full `OpenBotAvatarConfig`
 * object, enforcing strict security checks (no scripts, external resources, SVG tags,
 * oversized paths, or unsupported fields) before calling upstream `validateAvatar`.
 */
export function validateOpenBotAvatarInput(
  input: unknown,
  defaults?: {
    color?: string;
    eyeColor?: string;
    depth?: number;
    material?: OpenBotAvatarMaterial;
  },
): OpenBotAvatarValidationResult {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["Avatar JSON must be an object."] };
  }
  if (hasForbiddenKeys(input)) {
    return { ok: false, errors: ["Avatar JSON contains forbidden property names."] };
  }

  const isEnvelope = "definition" in input;
  const rawDefinition = isEnvelope ? input.definition : input;

  if (isEnvelope) {
    for (const key of Object.keys(input)) {
      if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
        return { ok: false, errors: [`Unsupported avatar field: ${key}`] };
      }
    }
  } else {
    for (const key of Object.keys(input)) {
      if (!ALLOWED_DEF_KEYS.has(key)) {
        return { ok: false, errors: [`Unsupported avatar definition field: ${key}`] };
      }
    }
  }

  if (!isPlainRecord(rawDefinition)) {
    return { ok: false, errors: ["Avatar definition must be an object."] };
  }

  const rawBody = rawDefinition.body;
  if (!isPlainRecord(rawBody) || typeof rawBody.path !== "string") {
    return { ok: false, errors: ["Avatar body.path must be a string."] };
  }
  if (rawBody.path.length === 0 || rawBody.path.length > OPEN_BOT_AVATAR_MAX_PATH_LENGTH) {
    return {
      ok: false,
      errors: [
        `Avatar body.path must be between 1 and ${OPEN_BOT_AVATAR_MAX_PATH_LENGTH} characters.`,
      ],
    };
  }
  if (containsUnsafeContent(rawBody.path) || !SAFE_SVG_PATH_PATTERN.test(rawBody.path)) {
    return { ok: false, errors: ["Avatar body.path contains unsafe or unsupported SVG syntax."] };
  }
  if (typeof rawDefinition.name === "string" && containsUnsafeContent(rawDefinition.name)) {
    return { ok: false, errors: ["Avatar name contains unsafe markup."] };
  }

  const upstream = validateAvatar(rawDefinition);
  if (!upstream.ok) {
    return { ok: false, errors: upstream.errors };
  }

  const rawColor = isEnvelope ? input.color : undefined;
  const fallbackColor =
    defaults?.color && HEX_COLOR.test(defaults.color) ? defaults.color : DEFAULT_COLOR;
  if (rawColor !== undefined && (typeof rawColor !== "string" || !HEX_COLOR.test(rawColor))) {
    return { ok: false, errors: ["Avatar color must be a #rgb or #rrggbb hex string."] };
  }

  const rawEyeColor = isEnvelope ? input.eyeColor : undefined;
  const fallbackEyeColor =
    defaults?.eyeColor && HEX_COLOR.test(defaults.eyeColor) ? defaults.eyeColor : DEFAULT_EYE_COLOR;
  if (
    rawEyeColor !== undefined &&
    (typeof rawEyeColor !== "string" || !HEX_COLOR.test(rawEyeColor))
  ) {
    return { ok: false, errors: ["Avatar eyeColor must be a #rgb or #rrggbb hex string."] };
  }

  const depth = normalizeDepth(isEnvelope ? input.depth : defaults?.depth);
  if (depth === null) {
    return {
      ok: false,
      errors: [
        `Avatar depth must be a finite number between ${OPEN_BOT_AVATAR_MIN_DEPTH} and ${OPEN_BOT_AVATAR_MAX_DEPTH}.`,
      ],
    };
  }

  const rawMaterial = isEnvelope ? input.material : undefined;
  if (rawMaterial !== undefined && !isMaterial(rawMaterial)) {
    return { ok: false, errors: ["Avatar material must be flat, glass, or fluffy."] };
  }

  return {
    ok: true,
    value: {
      definition: upstream.value,
      color: rawColor ?? fallbackColor,
      eyeColor: rawEyeColor ?? fallbackEyeColor,
      depth,
      material: rawMaterial ?? defaults?.material ?? "flat",
    },
  };
}

/** Parses and strictly validates user-imported or AI-generated Open Bot Avatar JSON text. */
export function parseOpenBotAvatarJson(
  text: string,
  defaults?: {
    color?: string;
    eyeColor?: string;
    depth?: number;
    material?: OpenBotAvatarMaterial;
  },
): OpenBotAvatarValidationResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, errors: ["Avatar JSON is empty."] };
  if (trimmed.length > OPEN_BOT_AVATAR_MAX_LENGTH) {
    return {
      ok: false,
      errors: [`Avatar JSON exceeds the ${OPEN_BOT_AVATAR_MAX_LENGTH}-character limit.`],
    };
  }
  if (containsUnsafeContent(trimmed)) {
    return { ok: false, errors: ["Avatar JSON contains disallowed markup or external URLs."] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, errors: ["Invalid JSON syntax."] };
  }
  return validateOpenBotAvatarInput(parsed, defaults);
}

/** Encodes a validated Open Bot Avatar configuration into a compact `oba1:` storage string. */
export function encodeOpenBotAvatarValue(config: OpenBotAvatarConfig): string {
  const validated = validateOpenBotAvatarInput(config);
  if (!validated.ok) {
    throw new Error(`Invalid Open Bot Avatar config: ${validated.errors.join("; ")}`);
  }
  const encoded = `${OPEN_BOT_AVATAR_PREFIX}${JSON.stringify(validated.value)}`;
  if (encoded.length > OPEN_BOT_AVATAR_MAX_LENGTH) {
    throw new Error(`Encoded Open Bot Avatar exceeds ${OPEN_BOT_AVATAR_MAX_LENGTH} characters.`);
  }
  return encoded;
}

/** Decodes a persisted `oba1:` bot avatar value, returning null when absent or invalid. */
export function decodeOpenBotAvatarValue(
  raw: string | null | undefined,
): OpenBotAvatarConfig | null {
  if (typeof raw !== "string" || !raw.startsWith(OPEN_BOT_AVATAR_PREFIX)) return null;
  const payload = raw.slice(OPEN_BOT_AVATAR_PREFIX.length);
  const result = parseOpenBotAvatarJson(payload);
  return result.ok ? result.value : null;
}

/** True when `raw` is a valid, strictly verified `oba1:` persisted Open Bot Avatar value. */
export function isOpenBotAvatarValue(raw: string): boolean {
  return decodeOpenBotAvatarValue(raw) !== null;
}
