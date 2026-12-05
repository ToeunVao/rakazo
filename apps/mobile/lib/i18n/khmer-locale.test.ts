import { i18n } from "@lingui/core";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveUiLocale, setUiLocale, toggleEnglishKhmerLocale } from "./i18n";

const storage = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => storage.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    storage.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => {
    storage.delete(key);
  }),
}));

vi.mock("./ui-direction", () => ({
  applyMobileUiDirection: vi.fn(),
}));

const translate = (message: string, values?: Record<string, unknown>) =>
  i18n._({ id: generateMessageId(message), message, values });

describe("Khmer localization", () => {
  beforeEach(async () => {
    storage.clear();
    await setUiLocale("en");
  });

  it("toggles directly between English and Khmer and translates core SEDA AI copy", async () => {
    expect(getActiveUiLocale()).toBe("en");

    const next = await toggleEnglishKhmerLocale();
    expect(next).toBe("km");
    expect(getActiveUiLocale()).toBe("km");

    expect(translate("Welcome back")).toBe("សូមស្វាគមន៍ការត្រឡប់មកវិញ");
    expect(translate("Sign In")).toBe("ចូលគណនី");
    expect(translate("Home")).toBe("ទំព័រដើម");
    expect(translate("Settings")).toBe("ការកំណត់");
    expect(translate("Team Computer")).toBe("កុំព្យូទ័រក្រុម");
    expect(translate("Could not connect to the computer screen")).toBe(
      "មិនអាចភ្ជាប់ទៅអេក្រង់កុំព្យូទ័របានទេ",
    );

    const back = await toggleEnglishKhmerLocale();
    expect(back).toBe("en");
    expect(getActiveUiLocale()).toBe("en");
  });
});
