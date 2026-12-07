// @vitest-environment jsdom
import { encodeOpenBotAvatarValue } from "@rakazo/contracts";
import { findOpenBotAvatarPreset, resolveOpenBotAvatarState } from "@rakazo/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove: vi.fn() }),
  },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: vi.fn() }),
  },
  View: ({ children, testID, ...rest }: Record<string, unknown>) =>
    createElement("div", { "data-testid": testID, ...rest }, children as never),
}));

vi.mock("react-native-svg", () => ({
  default: ({ children, ...rest }: Record<string, unknown>) =>
    createElement("svg", rest, children as never),
  G: ({ children, ...rest }: Record<string, unknown>) =>
    createElement("g", rest, children as never),
  Path: (props: Record<string, unknown>) => createElement("path", props),
  Rect: (props: Record<string, unknown>) => createElement("rect", props),
}));

import { OpenBotAvatarNative } from "./open-bot-avatar-native";

describe("OpenBotAvatarNative", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it("renders static react-native-svg slices and eyes for multiple bots and materials without DOM/WebGL", async () => {
    const ghost = findOpenBotAvatarPreset("ghost")!;
    const rocket = findOpenBotAvatarPreset("rocket")!;
    const encodedGhost = encodeOpenBotAvatarValue({
      definition: ghost,
      color: "#2A92FE",
      eyeColor: "#151515",
      depth: 6,
      material: "glass",
    });
    expect(encodedGhost.startsWith("oba1:")).toBe(true);

    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement("div", null, [
          createElement(OpenBotAvatarNative, {
            key: "a",
            config: {
              definition: ghost,
              color: "#2A92FE",
              eyeColor: "#151515",
              depth: 6,
              material: "glass",
            },
            size: 40,
            state: resolveOpenBotAvatarState({ status: "idle" }),
            animated: false,
          }),
          createElement(OpenBotAvatarNative, {
            key: "b",
            config: {
              definition: rocket,
              color: "#FF781C",
              eyeColor: "#FFFFFF",
              depth: 10,
              material: "fluffy",
            },
            size: 40,
            state: resolveOpenBotAvatarState({ status: "working" }),
            animated: false,
          }),
        ]),
      );
    });

    const ghostEl = container.querySelector('[data-testid="open-bot-avatar-ghost"]');
    const rocketEl = container.querySelector('[data-testid="open-bot-avatar-rocket"]');
    expect(ghostEl).not.toBeNull();
    expect(rocketEl).not.toBeNull();
    expect(ghostEl?.querySelectorAll("path").length).toBeGreaterThan(0);
    expect(rocketEl?.querySelectorAll("path").length).toBeGreaterThan(0);

    await act(async () => root.unmount());
  });
});
