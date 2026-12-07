import type { BotAvatarSet, OpenBotAvatarConfig } from "@rakazo/contracts";
import { BOT_COLORS, encodeOpenBotAvatarValue, parseBotAvatarValue } from "@rakazo/contracts";
import {
  ORGANIC_AVATAR_HEART_FAMILY,
  ORGANIC_AVATAR_LOOKS,
  organicAvatarFamily,
  organicAvatarSampleIdentity,
} from "../avatars/avatar-shape.js";
import { DEFAULT_BOT_AVATAR_COLOR, resolvePersonaColorDef } from "../avatars/bot-avatar-colors.js";
import { newClientId } from "../primitives/client-id.js";

/** One preview identity per organic look, so a new bot can show a body before it has an id. */
export const ORGANIC_PREVIEW_IDENTITIES = ORGANIC_AVATAR_LOOKS.map(organicAvatarSampleIdentity);

function pick<T>(options: readonly T[]): T {
  return options[Math.floor(Math.random() * options.length)]!;
}

/** The look a bot being created starts with, before anyone picks. */
export interface NewBotLook {
  /** Reserved bot id; logo avatars draw from it, so creation keeps it. Never a heart body. */
  id: string;
  color: string;
  /** The organic body the preview draws. */
  identity: string;
}

export function newBotLook(): NewBotLook {
  let id: string;
  do {
    id = `c${newClientId().replaceAll("-", "").slice(0, 24)}`;
  } while (organicAvatarFamily(id) === ORGANIC_AVATAR_HEART_FAMILY);
  return { id, color: pick(BOT_COLORS), identity: pick(ORGANIC_PREVIEW_IDENTITIES) };
}

/** The identity the creation preview draws for the account's avatar set. */
export function newBotPreviewIdentity(avatarSet: BotAvatarSet, look: NewBotLook): string {
  return avatarSet === "rakazo" ? look.id : look.identity;
}

/** What `bots/create` needs so the new bot looks like its preview. */
export function newBotLookInput(
  avatarSet: BotAvatarSet,
  look: NewBotLook,
): { color: string; id?: string; avatarFamily?: number } {
  if (parseBotAvatarValue(look.color).kind === "open-bot-avatar") {
    return { color: look.color, id: look.id };
  }
  // The logo has no studio shapes, so a shape picked before the set was known is dropped.
  if (avatarSet === "rakazo") return { color: botLookState(look.color).color, id: look.id };
  // A studio shape replaces the organic body, so the family would mean nothing.
  if (botLookState(look.color).shapeIndex !== null) return { color: look.color };
  return { color: look.color, avatarFamily: organicAvatarFamily(look.identity) };
}

/** What a look picker shows as chosen for a stored avatar value. */
export interface BotLookState {
  photo: boolean;
  shapeIndex: number | null;
  openBotAvatar?: OpenBotAvatarConfig;
  /** The palette color; a bot saved with a color's earlier, deeper value still selects it. */
  color: string;
  /** Neither a photo, studio shape, nor Open Bot Avatar: the bot's own body. */
  defaultLook: boolean;
}

export function botLookState(value: string): BotLookState {
  const parsed = parseBotAvatarValue(value);
  const photo = parsed.kind === "image";
  const shapeIndex = parsed.kind === "shape" ? parsed.shapeIndex : null;
  const openBotAvatar = parsed.kind === "open-bot-avatar" ? parsed.config : undefined;
  const stored =
    parsed.kind === "color" || parsed.kind === "shape" || parsed.kind === "open-bot-avatar"
      ? parsed.color
      : DEFAULT_BOT_AVATAR_COLOR;
  return {
    photo,
    shapeIndex,
    ...(openBotAvatar ? { openBotAvatar } : {}),
    color: openBotAvatar ? openBotAvatar.color : resolvePersonaColorDef("preview", stored).hex,
    defaultLook: !photo && shapeIndex === null && !openBotAvatar,
  };
}

export function botLookWithShape(color: string, shapeIndex: number): string {
  return `${color}::shape_${shapeIndex}`;
}

/** Keeps a chosen shape or Open Bot Avatar when the color changes; a photo is replaced by the color. */
export function botLookWithColor(value: string, color: string): string {
  const { shapeIndex, openBotAvatar } = botLookState(value);
  if (openBotAvatar) return encodeOpenBotAvatarValue({ ...openBotAvatar, color });
  return shapeIndex === null ? color : botLookWithShape(color, shapeIndex);
}
