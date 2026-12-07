import { encodeOpenBotAvatarValue } from "@rakazo/contracts";
import { findOpenBotAvatarPreset } from "@rakazo/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotAvatar } from "./bot-avatar.js";

describe("OpenBotAvatarWeb integration in BotAvatar", () => {
  it("renders a valid Open Bot Avatar SVG on web SSR and maps runtime status", () => {
    const ghost = findOpenBotAvatarPreset("ghost")!;
    const encoded = encodeOpenBotAvatarValue({
      definition: ghost,
      color: "#2A92FE",
      eyeColor: "#151515",
      depth: 6,
      material: "glass",
    });

    const html = renderToString(
      <BotAvatar color={encoded} identity="bot-creative" status="thinking" size={64} />,
    );
    expect(html).toContain('data-open-bot-avatar="ghost"');
    expect(html).toContain('data-avatar-state="thinking"');
    expect(html).toContain('data-avatar-material="glass"');
    expect(html).toContain("<svg");
  });

  it("keeps existing Rakazo avatars untouched when color is plain hex", () => {
    const html = renderToString(<BotAvatar color="#FF781C" identity="bot-legacy" size={40} />);
    expect(html).not.toContain("data-open-bot-avatar");
    expect(html).toContain("<svg");
  });
});
