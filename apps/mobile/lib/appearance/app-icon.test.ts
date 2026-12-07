import { APP_ICONS, DEFAULT_APP_ICON } from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nativeMock = vi.hoisted(() => ({
  supported: vi.fn(async () => true),
  current: vi.fn<() => Promise<string | null>>(async () => null),
  set: vi.fn(async (_name: string | null) => undefined),
}));

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => nativeMock,
}));

vi.mock("../../assets/app-icons/default.png", () => ({ default: "default.png" }));
vi.mock("../../assets/app-icons/sunset.png", () => ({ default: "sunset.png" }));
vi.mock("../../assets/app-icons/ocean.png", () => ({ default: "ocean.png" }));
vi.mock("../../assets/app-icons/galaxy.png", () => ({ default: "galaxy.png" }));
vi.mock("../../assets/app-icons/light.png", () => ({ default: "light.png" }));
vi.mock("../../assets/app-icons/glass.png", () => ({ default: "glass.png" }));
vi.mock("../../assets/app-icons/forest.png", () => ({ default: "forest.png" }));
vi.mock("../../assets/app-icons/fire.png", () => ({ default: "fire.png" }));
vi.mock("../../assets/app-icons/cloud.png", () => ({ default: "cloud.png" }));
vi.mock("../../assets/app-icons/sakura.png", () => ({ default: "sakura.png" }));

import { APP_ICON_IMAGES, appIconSupported, currentAppIcon, setAppIcon } from "./app-icon";

describe("SEDA Bot alternate app icons", () => {
  beforeEach(() => {
    nativeMock.supported.mockReset().mockResolvedValue(true);
    nativeMock.current.mockReset().mockResolvedValue(null);
    nativeMock.set.mockReset().mockResolvedValue(undefined);
  });

  it("exposes all 10 SEDA Bot icons with matching image assets", () => {
    expect(APP_ICONS).toEqual([
      "default",
      "sunset",
      "ocean",
      "galaxy",
      "light",
      "glass",
      "forest",
      "fire",
      "cloud",
      "sakura",
    ]);
    for (const icon of APP_ICONS) {
      expect(APP_ICON_IMAGES[icon]).toBeDefined();
    }
  });

  it("switches to native alternate icon sets and resets to null for Original", async () => {
    expect(await appIconSupported()).toBe(true);
    await setAppIcon("sakura");
    expect(nativeMock.set).toHaveBeenCalledWith("AppIcon-sakura");

    await setAppIcon("default");
    expect(nativeMock.set).toHaveBeenCalledWith(null);
  });

  it("reads persisted alternate icons and falls back safely for removed legacy icons", async () => {
    nativeMock.current.mockResolvedValueOnce("AppIcon-galaxy");
    expect(await currentAppIcon()).toBe("galaxy");

    // Legacy icons from earlier builds fall back cleanly to Original without throwing.
    nativeMock.current.mockResolvedValueOnce("AppIcon-sunglasses");
    expect(await currentAppIcon()).toBe(DEFAULT_APP_ICON);

    nativeMock.current.mockResolvedValueOnce("AppIcon-beanie");
    expect(await currentAppIcon()).toBe(DEFAULT_APP_ICON);
  });
});
