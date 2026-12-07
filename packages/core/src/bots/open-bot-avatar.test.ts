import { encodeOpenBotAvatarValue, validateOpenBotAvatarInput } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { botLookState, botLookWithColor, newBotLookInput } from "./bot-look.js";
import { buildOpenBotAvatarPrompt } from "./open-bot-avatar.prompt.js";
import { findOpenBotAvatarPreset, OPEN_BOT_AVATAR_GALLERY } from "./open-bot-avatar-gallery.js";
import { resolveOpenBotAvatarState } from "./open-bot-avatar-state.js";

describe("Open Bot Avatar gallery, status mapping, and look integration", () => {
  it("imports the reviewed upstream gallery and starter examples and every preset validates", () => {
    expect(OPEN_BOT_AVATAR_GALLERY.length).toBeGreaterThanOrEqual(20);
    expect(findOpenBotAvatarPreset("ghost")).toBeDefined();
    expect(findOpenBotAvatarPreset("rocket")).toBeDefined();
    expect(findOpenBotAvatarPreset("controller")).toBeDefined();

    for (const preset of OPEN_BOT_AVATAR_GALLERY) {
      const result = validateOpenBotAvatarInput(preset);
      expect(result.ok, `Preset ${preset.id} failed validation`).toBe(true);
    }
  });

  it("maps real runtime states to the 6 Open Bot Avatar states without faking activity", () => {
    expect(resolveOpenBotAvatarState({})).toBe("idle");
    expect(resolveOpenBotAvatarState({ status: "idle" })).toBe("idle");
    expect(resolveOpenBotAvatarState({ status: "thinking" })).toBe("thinking");
    expect(resolveOpenBotAvatarState({ status: "working" })).toBe("working");
    expect(resolveOpenBotAvatarState({ status: "waiting_input" })).toBe("waiting");
    expect(resolveOpenBotAvatarState({ status: "error" })).toBe("blocked");
    expect(resolveOpenBotAvatarState({ status: "completed" })).toBe("done");
    expect(resolveOpenBotAvatarState({ activity: "thinking", status: "working" })).toBe("thinking");
    expect(resolveOpenBotAvatarState({ composing: true })).toBe("working");
  });

  it("preserves Open Bot Avatar config in botLookState, botLookWithColor, and newBotLookInput", () => {
    const ghost = findOpenBotAvatarPreset("ghost")!;
    const encoded = encodeOpenBotAvatarValue({
      definition: ghost,
      color: "#2A92FE",
      eyeColor: "#151515",
      depth: 6,
      material: "glass",
    });

    const state = botLookState(encoded);
    expect(state.openBotAvatar?.definition.id).toBe("ghost");
    expect(state.color).toBe("#2A92FE");
    expect(state.defaultLook).toBe(false);

    const recolored = botLookWithColor(encoded, "#FF781C");
    expect(botLookState(recolored).color).toBe("#FF781C");
    expect(botLookState(recolored).openBotAvatar?.definition.id).toBe("ghost");

    const createInput = newBotLookInput("rakazo", {
      id: "bot-new",
      color: encoded,
      identity: "bot-new",
    });
    expect(createInput.color).toBe(encoded);
  });

  it("builds a concise AI generation prompt containing the user description", () => {
    const prompt = buildOpenBotAvatarPrompt("A friendly coffee mug robot");
    expect(prompt).toContain("A friendly coffee mug robot");
    expect(prompt).toContain('"version":1');
  });
});
