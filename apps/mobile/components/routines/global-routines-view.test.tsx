// @vitest-environment jsdom
import type { Routine } from "@rakazo/contracts";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  push: vi.fn(),
  runSave: vi.fn(),
  alert: vi.fn(),
  removeBotRoutine: vi.fn(async () => undefined),
  setRoutineActive: vi.fn(),
  refetch: vi.fn(async () => undefined),
  bots: [
    {
      id: "bot-astra",
      name: "Astra — CEO",
      description: "Executive Operations",
      color: "#2A92FE",
      avatarSet: null,
      archivedAt: null,
    },
    {
      id: "bot-forge",
      name: "Forge — Dev",
      description: "Engineering",
      color: "#F97316",
      avatarSet: null,
      archivedAt: null,
    },
  ],
  items: [] as Array<{
    routine: Routine;
    botId: string;
    botName: string;
    bot: unknown;
    isRunning: boolean;
    lastRunStatus: string | null;
    lastRunError: string | null;
  }>,
  isLoading: false,
  error: null as Error | null,
}));

vi.mock("@lingui/core/macro", () => ({
  ph: (v: Record<string, string>) => Object.values(v).join(""),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((acc, s, i) => acc + s + (values[i] ?? ""), ""),
  }),
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    children,
    actions,
    onPressAction,
  }: {
    children: unknown;
    actions: Array<{ id: string; title: string }>;
    onPressAction?: (e: { nativeEvent: { event: string } }) => void;
  }) =>
    createElement(
      "div",
      { "data-testid": "menu-view" },
      children as never,
      ...actions.map((action) =>
        createElement(
          "button",
          {
            key: action.id,
            type: "button",
            "data-menu-action": action.id,
            onClick: () => onPressAction?.({ nativeEvent: { event: action.id } }),
          },
          action.title,
        ),
      ),
    ),
}));
vi.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useFocusEffect: () => undefined,
  useRouter: () => ({ push: state.push }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => createElement("span", { "data-testid": "spinner" }),
  Alert: { alert: state.alert },
  Modal: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? createElement("div", { "data-testid": "modal" }, children as never) : null,
  Platform: { OS: "ios" },
  Pressable: ({
    children,
    testID,
    onPress,
    accessibilityLabel,
  }: {
    children?: unknown;
    testID?: string;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        "data-testid": testID,
        "aria-label": accessibilityLabel,
        onClick: onPress,
      },
      children as never,
    ),
  RefreshControl: () => null,
  ScrollView: ({ children }: { children: unknown }) =>
    createElement("div", null, children as never),
  StyleSheet: { create: <T,>(s: T) => s, hairlineWidth: 1, absoluteFill: {} },
  Text: ({ children }: { children: unknown }) => createElement("span", null, children as never),
  View: ({ children, testID }: { children?: unknown; testID?: string }) =>
    createElement("div", { "data-testid": testID }, children as never),
}));
vi.mock("../../lib/appearance/brand", () => ({
  useBrandTokens: () => ({
    canvas: "#F6F7F9",
    surface: "#FFFFFF",
    surfaceMuted: "#F1F2F4",
    hairline: "#E5E7EB",
    accent: "#EA580C",
    accentFill: "#EA580C",
    accentSoft: "rgba(234, 88, 12, 0.12)",
    accentForeground: "#FFFFFF",
  }),
}));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({
    foreground: "#111214",
    mutedForeground: "#6B7280",
    success: "#16A34A",
    destructive: "#DC2626",
  }),
  useResolvedAppearance: () => "light",
}));
vi.mock("../../lib/native/native-controls", () => ({ iosAtLeast: () => false }));
vi.mock("../../lib/native/haptics", () => ({ hapticSelection: vi.fn() }));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/i18n/i18n", () => ({ useDateLocale: () => "en-US" }));
vi.mock("../../lib/inbox/activity", () => ({
  fetchSpaceActivity: vi.fn(async () => ({ active: [], recent: [] })),
}));
vi.mock("../../lib/query/query", () => ({
  rpcQuery: (key: string) => ({ queryKey: [key], queryFn: async () => state.bots }),
  useSave: () => ({ run: state.runSave, pending: false, input: null }),
}));
vi.mock("../../lib/query/screen-query", () => ({
  useScreenQuery: (q: { queryKey: readonly unknown[] }) =>
    q.queryKey[0] === "bots/list"
      ? { data: state.bots, isLoading: state.isLoading, error: state.error, refetch: state.refetch }
      : { data: { active: [], recent: [] }, isLoading: false, error: null, refetch: state.refetch },
}));
vi.mock("../../lib/routines/global-routines", () => ({
  invalidateGlobalRoutines: vi.fn(),
  useGlobalRoutines: () => ({
    items: state.items,
    stats: {
      active: state.items.filter((i) => i.routine.active).length,
      running: state.items.filter((i) => i.isRunning).length,
      paused: state.items.filter((i) => !i.routine.active).length,
      total: state.items.length,
    },
    isLoading: state.isLoading,
    error: state.error,
    refetch: state.refetch,
  }),
}));
vi.mock("../../lib/routines/routine", () => ({
  deviceTimeZone: () => "UTC",
  routineRowDetail: () => "Every day at 8:00 AM",
}));
vi.mock("../../lib/routines/routine-store", () => ({
  removeBotRoutine: state.removeBotRoutine,
  setRoutineActive: state.setRoutineActive,
}));
vi.mock("../bots/bot-avatar", () => ({
  BotAvatar: ({ identity }: { identity: string }) =>
    createElement("span", { "data-testid": `avatar-${identity}` }),
}));
vi.mock("../native/glass-icon-button", () => ({
  GlassIconButton: ({ onPress }: { onPress: () => void }) =>
    createElement("button", { type: "button", onClick: onPress }),
}));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement("button", { type: "button", onClick: onPress }, label),
}));
vi.mock("../native/native-symbol", () => ({
  NativeSymbol: ({ ios }: { ios: string }) => createElement("span", { "data-symbol": ios }),
}));

import { GlobalRoutinesView } from "./global-routines-view";

function makeRoutine(id: string, name: string, active: boolean): Routine {
  return {
    id,
    name,
    active,
    crons: ["0 8 * * *"],
    nextRunAt: "2026-12-09T08:00:00.000Z",
    prompt: "Sync dashboard",
  } as unknown as Routine;
}

describe("GlobalRoutinesView", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    state.push.mockClear();
    state.runSave.mockClear();
    state.alert.mockClear();
    state.setRoutineActive.mockClear();
    state.isLoading = false;
    state.error = null;
    state.items = [
      {
        routine: makeRoutine("r-1", "SEDA AI Dashboard Sync", true),
        botId: "bot-astra",
        botName: "Astra — CEO",
        bot: state.bots[0],
        isRunning: false,
        lastRunStatus: "completed",
        lastRunError: null,
      },
      {
        routine: makeRoutine("r-2", "Nightly Build Check", false),
        botId: "bot-forge",
        botName: "Forge — Dev",
        bot: state.bots[1],
        isRunning: false,
        lastRunStatus: "failed",
        lastRunError: "Provider timeout",
      },
    ];
  });

  afterEach(() => {
    container.remove();
  });

  it("combines bot bottom-sheet filter and status segmented filter, and triggers Run Now and Delete confirmation", async () => {
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(GlobalRoutinesView));
    });

    // Both routines visible initially + accurate stats (1 active, 0 running, 1 paused)
    expect(container.querySelector('[data-testid="routine-card-r-1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="routine-card-r-2"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="routines-stat-active"]')?.textContent).toContain(
      "1",
    );
    expect(container.querySelector('[data-testid="routines-stat-paused"]')?.textContent).toContain(
      "1",
    );
    expect(container.textContent).toContain("Provider timeout");

    // Open bot selector bottom sheet and pick Forge
    await act(async () => {
      (
        container.querySelector('[data-testid="routines-bot-selector"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="routines-bot-picker-sheet"]')).not.toBeNull();
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="routines-bot-option-bot-forge"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="routine-card-r-1"]')).toBeNull();
    expect(container.querySelector('[data-testid="routine-card-r-2"]')).not.toBeNull();

    // Combine with Active filter -> empty filtered state with Clear filters button
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="routines-filter-status-active"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="global-routines-empty"]')).not.toBeNull();

    // Clear filters -> both cards return; trigger Run Now and Delete confirmation
    const clearBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Clear filters"),
    ) as HTMLButtonElement;
    await act(async () => clearBtn.click());
    expect(container.querySelector('[data-testid="routine-card-r-1"]')).not.toBeNull();

    const runNowBtn = container.querySelector(
      '[data-testid="routine-card-r-1"] button[data-menu-action="run_now"]',
    ) as HTMLButtonElement;
    await act(async () => runNowBtn.click());
    expect(state.runSave).toHaveBeenCalledWith("r-1");

    const deleteBtn = container.querySelector(
      '[data-testid="routine-card-r-1"] button[data-menu-action="delete"]',
    ) as HTMLButtonElement;
    await act(async () => deleteBtn.click());
    expect(state.alert).toHaveBeenCalledOnce();

    await act(async () => root.unmount());
  });
});
