// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { i18n } from "@lingui/core";
import { tokensForAppearance } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetI18nForTests } from "../../lib/i18n/i18n";

const appearanceState = vi.hoisted(() => ({ current: "dark" as "light" | "dark" }));
const localeState = vi.hoisted(() => ({ current: "en" as "en" | "km" }));
const toggleLocaleMock = vi.hoisted(() =>
  vi.fn(async () => {
    localeState.current = localeState.current === "en" ? "km" : "en";
    return localeState.current;
  }),
);
const setAppearanceMock = vi.hoisted(() =>
  vi.fn(async (next: "light" | "dark") => {
    appearanceState.current = next;
    return next;
  }),
);
const menuActionsCapture = vi.hoisted(() => ({
  actions: [] as Array<{ id: string; title: string }>,
  onPressAction: null as null | ((event: { nativeEvent: { event: string } }) => void),
}));

vi.mock("react-native", () => {
  const Container = ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  );
  return {
    Platform: { OS: "ios" },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    View: Container,
    Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <span data-testid={testID}>{children}</span>
    ),
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
      testID,
    }: {
      children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
      onPress?: () => void;
      accessibilityLabel?: string;
      testID?: string;
    }) => (
      <button
        type="button"
        data-testid={testID}
        aria-label={accessibilityLabel}
        onClick={() => onPress?.()}
      >
        {typeof children === "function" ? children({ pressed: false }) : children}
      </button>
    ),
  };
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    children,
    actions,
    onPressAction,
  }: {
    children?: ReactNode;
    actions: Array<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => {
    menuActionsCapture.actions = actions;
    menuActionsCapture.onPressAction = onPressAction;
    return <div data-testid="create-menu-view">{children}</div>;
  },
}));

vi.mock("../../lib/appearance/appearance", () => ({
  setAppearancePreference: (next: "light" | "dark") => setAppearanceMock(next),
}));

vi.mock("../../lib/appearance/material-icons", () => ({
  materialIcons: { person_add: 1, group: 2, grid_view: 3 },
}));

vi.mock("../../lib/i18n/i18n", async (original) => {
  const actual = await original<typeof import("../../lib/i18n/i18n")>();
  return {
    ...actual,
    useUiLocale: () => localeState.current,
    toggleEnglishKhmerLocale: () => toggleLocaleMock(),
  };
});

vi.mock("../../lib/native/haptics", () => ({
  hapticSelection: vi.fn(),
}));

vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => tokensForAppearance(appearanceState.current),
  useResolvedAppearance: () => appearanceState.current,
}));

vi.mock("../native/glass-surface", () => ({
  GlassSurface: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../native/native-symbol", () => ({
  NativeSymbol: ({ ios }: { ios: string }) => <span data-symbol={ios} />,
}));

import { WorkspaceShell } from "./workspace-shell";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  appearanceState.current = "dark";
  localeState.current = "en";
  toggleLocaleMock.mockClear();
  setAppearanceMock.mockClear();
  menuActionsCapture.actions = [];
  menuActionsCapture.onPressAction = null;
  resetI18nForTests("en");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetI18nForTests();
});

describe("WorkspaceShell (GlobalHeader + GlobalFloatingFooter)", () => {
  it("renders signed-in account name, icon-only right controls, and zero header create button", () => {
    const onPressAccount = vi.fn();
    const onPressSearch = vi.fn();
    const onSelectTab = vi.fn();

    act(() => {
      root.render(
        <WorkspaceShell
          activeTab="chats"
          accountName="Toeun Vao"
          initials="TV"
          notificationCount={4}
          attentionCount={0}
          routineCount={2}
          columnInsets={{ left: 0, right: 0 }}
          onSelectTab={onSelectTab}
          onPressAccount={onPressAccount}
          onPressSearch={onPressSearch}
          onPressRoutines={vi.fn()}
          onCreateAction={vi.fn()}
        >
          <div data-testid="chats-body">Chats</div>
        </WorkspaceShell>,
      );
    });

    const header = host.querySelector('[data-testid="global-header"]')!;
    expect(header.textContent).toContain("Toeun Vao");
    // Language control shows the English flag when English is active.
    const langBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="global-header-language"]',
    )!;
    expect(langBtn.textContent).toBe("🇺🇸");
    expect(langBtn.getAttribute("aria-label")).toBe("Switch language to Khmer");

    // Notification badge shows live count.
    expect(
      host.querySelector('[data-testid="global-header-notifications-badge"]')?.textContent,
    ).toBe("4");

    // No + create button inside the header.
    expect(header.querySelector('[data-symbol="plus"]')).toBeNull();

    // Tapping account, language, theme, notifications, and search triggers the right callbacks.
    act(() =>
      host.querySelector<HTMLButtonElement>('[data-testid="global-header-account"]')!.click(),
    );
    expect(onPressAccount).toHaveBeenCalledOnce();

    act(() => langBtn.click());
    expect(toggleLocaleMock).toHaveBeenCalledOnce();

    const themeBtn = host.querySelector<HTMLButtonElement>('[data-testid="global-header-theme"]')!;
    expect(themeBtn.getAttribute("aria-label")).toBe("Switch to light mode");
    act(() => themeBtn.click());
    expect(setAppearanceMock).toHaveBeenCalledWith("light");

    act(() =>
      host.querySelector<HTMLButtonElement>('[data-testid="global-header-notifications"]')!.click(),
    );
    expect(onSelectTab).toHaveBeenCalledWith("activity");

    act(() => host.querySelector<HTMLButtonElement>('[data-testid="home-search-button"]')!.click());
    expect(onPressSearch).toHaveBeenCalledOnce();
  });

  it("renders All quiet vs Needs Attention states, live routine count, and all three create actions", () => {
    const onSelectTab = vi.fn();
    const onPressRoutines = vi.fn();
    const onCreateAction = vi.fn();

    act(() => {
      root.render(
        <WorkspaceShell
          activeTab="chats"
          accountName=""
          initials="?"
          notificationCount={0}
          attentionCount={0}
          routineCount={0}
          columnInsets={{ left: 0, right: 0 }}
          onSelectTab={onSelectTab}
          onPressAccount={vi.fn()}
          onPressSearch={vi.fn()}
          onPressRoutines={onPressRoutines}
          onCreateAction={onCreateAction}
        >
          <div />
        </WorkspaceShell>,
      );
    });

    // Safe fallback when account name is empty.
    expect(host.querySelector('[data-testid="global-header-account-name"]')?.textContent).toBe(
      "Account",
    );
    // Quiet state.
    const attentionBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="footer-needs-attention"]',
    )!;
    expect(attentionBtn.textContent).toContain("All quiet");
    expect(attentionBtn.textContent).toContain("Nothing needs you");
    expect(host.querySelector('[data-testid="footer-routines-badge"]')).toBeNull();

    // Active attention + routines state in Khmer locale.
    localeState.current = "km";
    act(() => {
      root.render(
        <WorkspaceShell
          activeTab="activity"
          accountName="Toeun"
          initials="T"
          notificationCount={3}
          attentionCount={3}
          routineCount={5}
          columnInsets={{ left: 0, right: 0 }}
          onSelectTab={onSelectTab}
          onPressAccount={vi.fn()}
          onPressSearch={vi.fn()}
          onPressRoutines={onPressRoutines}
          onCreateAction={onCreateAction}
        >
          <div />
        </WorkspaceShell>,
      );
    });
    expect(host.querySelector('[data-testid="global-header-language"]')?.textContent).toBe("🇰🇭");

    expect(host.querySelector('[data-testid="footer-needs-attention"]')?.textContent).toContain(
      "Needs Attention",
    );
    expect(host.querySelector('[data-testid="footer-attention-count"]')?.textContent).toBe("3");
    expect(host.querySelector('[data-testid="footer-routines-badge"]')?.textContent).toBe("5");

    // Secondary view renders a back button that returns to Chats.
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="global-header-back"]')!.click());
    expect(onSelectTab).toHaveBeenCalledWith("chats");

    // Routines button opens routines.
    act(() =>
      host.querySelector<HTMLButtonElement>('[data-testid="footer-routines-button"]')!.click(),
    );
    expect(onPressRoutines).toHaveBeenCalledOnce();

    // Create + menu exposes all three actions (bot, group, space).
    expect(menuActionsCapture.actions.map((a) => a.id)).toEqual(["bot", "group", "space"]);
    for (const id of ["bot", "group", "space"] as const) {
      act(() => menuActionsCapture.onPressAction?.({ nativeEvent: { event: id } }));
      expect(onCreateAction).toHaveBeenCalledWith(id);
    }
  });

  it("interpolates English and Khmer dashboard and footer strings without raw placeholders", () => {
    for (const loc of ["en", "km"] as const) {
      resetI18nForTests(loc);
      const welcome = i18n._("Welcome back, {firstName}", { firstName: "Toeun" });
      const computer = i18n._("Open {name} desktop", { name: "Astra" });
      const waiting = i18n._("{count} items waiting", { count: 3 });
      expect(welcome).toContain("Toeun");
      expect(welcome).not.toMatch(/\{.*\}/);
      expect(computer).toContain("Astra");
      expect(computer).not.toMatch(/\{.*\}/);
      expect(waiting).toContain("3");
      expect(waiting).not.toMatch(/\{.*\}/);
    }
  });
});
