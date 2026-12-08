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

  it("applies SVG transform matrices (not unsupported matrix props) for all five expressions including Thinking and Blocked", async () => {
    const ghost = findOpenBotAvatarPreset("ghost")!;
    const states = ["idle", "thinking", "working", "waiting", "blocked"] as const;
    const root = createRoot(container);

    for (const state of states) {
      await act(async () => {
        root.render(
          createElement(OpenBotAvatarNative, {
            config: {
              definition: ghost,
              color: "#2A92FE",
              eyeColor: "#151515",
              depth: 8,
              material: "flat",
            },
            size: 120,
            state,
            animated: false,
          }),
        );
      });

      const groups = [...container.querySelectorAll("g")];
      expect(groups.length).toBeGreaterThan(1);
      for (const group of groups) {
        expect(group.getAttribute("matrix")).toBeNull();
        const transform = group.getAttribute("transform");
        expect(transform).toMatch(/^matrix\(/);
      }

      if (state === "thinking" || state === "blocked") {
        // Thinking dots and Blocked exclamation marks are authored around (0, 0) and positioned
        // into the center of the 100x100 viewBox via their affine transform translation (e, f).
        const shapeGroups = groups.slice(1);
        expect(shapeGroups.length).toBe(state === "thinking" ? 3 : 2);
        for (const group of shapeGroups) {
          const match = group.getAttribute("transform")?.match(/^matrix\(([^)]+)\)$/);
          const nums = match?.[1]?.split(/\s+/).map(Number) ?? [];
          expect(nums).toHaveLength(6);
          const [tx, ty] = [nums[4]!, nums[5]!];
          expect(tx).toBeGreaterThan(20);
          expect(tx).toBeLessThan(80);
          expect(ty).toBeGreaterThan(20);
          expect(ty).toBeLessThan(80);
        }
      }
    }

    await act(async () => root.unmount());
  });
});
