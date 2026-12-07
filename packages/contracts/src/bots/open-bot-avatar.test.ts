import { describe, expect, it } from "vitest";
import { UpdateBotInput } from "./bot.js";
import { parseBotAvatarValue } from "./bot-avatar.js";
import {
  decodeOpenBotAvatarValue,
  encodeOpenBotAvatarValue,
  OPEN_BOT_AVATAR_MAX_PATH_LENGTH,
  parseOpenBotAvatarJson,
  validateOpenBotAvatarInput,
} from "./open-bot-avatar.js";

const VALID_GHOST = {
  version: 1 as const,
  id: "ghost",
  name: "Ghost",
  body: {
    path: "M50 14C68 14 78 28 78 48V78C78 83 73 86 68 83C64 80 60 80 56 83C52 86 48 86 44 83C40 80 36 80 32 83C27 86 22 83 22 78V48C22 28 32 14 50 14Z",
  },
  eyes: { x: 50, y: 46, spacing: 18, scale: 1.1 },
};

describe("open-bot-avatar contract validation & security", () => {
  it("validates, encodes, decodes, and accepts valid Open Bot Avatar payloads in UpdateBotInput", () => {
    const validated = validateOpenBotAvatarInput(VALID_GHOST, {
      color: "#2A92FE",
      eyeColor: "#151515",
      depth: 8,
      material: "glass",
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const encoded = encodeOpenBotAvatarValue(validated.value);
    expect(encoded.startsWith("oba1:")).toBe(true);
    expect(UpdateBotInput.safeParse({ botId: "bot-1", color: encoded }).success).toBe(true);

    const parsed = parseBotAvatarValue(encoded);
    expect(parsed.kind).toBe("open-bot-avatar");
    if (parsed.kind !== "open-bot-avatar") return;
    expect(parsed.color).toBe("#2A92FE");
    expect(parsed.config.material).toBe("glass");
    expect(parsed.config.depth).toBe(8);
    expect(parsed.config.definition.id).toBe("ghost");
    expect(decodeOpenBotAvatarValue(encoded)).toEqual(validated.value);
  });

  it("rejects malformed JSON, scripts, external URLs, oversized paths, and unsupported fields", () => {
    expect(parseOpenBotAvatarJson("{not valid json").ok).toBe(false);
    expect(
      parseOpenBotAvatarJson(
        JSON.stringify({
          ...VALID_GHOST,
          name: "<script>alert(1)</script>",
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseOpenBotAvatarJson(
        JSON.stringify({
          ...VALID_GHOST,
          body: { path: `${VALID_GHOST.body.path} https://evil.example/x.svg` },
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseOpenBotAvatarJson(
        JSON.stringify({
          ...VALID_GHOST,
          body: { path: `M10 10 ${"L20 20 ".repeat(OPEN_BOT_AVATAR_MAX_PATH_LENGTH)}` },
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseOpenBotAvatarJson(
        JSON.stringify({
          ...VALID_GHOST,
          extraField: "not-allowed",
        }),
      ).ok,
    ).toBe(false);
    expect(
      UpdateBotInput.safeParse({
        botId: "bot-1",
        color:
          'oba1:{"version":1,"id":"x","name":"<svg onload=alert(1)>","body":{"path":"M0 0"},"eyes":{"x":50,"y":50,"spacing":10,"scale":1}}',
      }).success,
    ).toBe(false);
  });

  it("preserves existing hex, shape, and data-image avatar formats unchanged", () => {
    expect(parseBotAvatarValue("#FF781C")).toEqual({ kind: "color", color: "#FF781C" });
    expect(parseBotAvatarValue("#A97EFE::shape_3")).toEqual({
      kind: "shape",
      color: "#A97EFE",
      shapeIndex: 3,
    });
    expect(parseBotAvatarValue("data:image/png;base64,abc")).toEqual({
      kind: "image",
      imageUrl: "data:image/png;base64,abc",
    });
  });
});
