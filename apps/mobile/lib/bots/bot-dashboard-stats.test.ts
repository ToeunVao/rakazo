import type { Routine, RunActivityRow, UsageBreakdown } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ useFocusEffect: vi.fn() }));
vi.mock("../api/roster-signals", () => ({ useSpaceChanges: vi.fn() }));
vi.mock("../inbox/activity", () => ({ fetchSpaceActivity: vi.fn() }));
vi.mock("../query/query", () => ({ rpcQuery: vi.fn() }));
vi.mock("../query/screen-query", () => ({ useScreenQuery: vi.fn() }));
vi.mock("../routines/routine-store", () => ({ useBotRoutines: vi.fn() }));

import {
  computeBotDashboardStats,
  formatCompactNumber,
  formatUsdCost,
} from "./bot-dashboard-stats";

function makeRun(
  overrides: Partial<RunActivityRow> & { runId: string; botId: string },
): RunActivityRow {
  return {
    botName: "Bot",
    groupId: null,
    groupName: null,
    threadId: "thread-1",
    status: "completed",
    trigger: "user",
    notificationsEnabled: true,
    promptSnippet: "Work",
    agentMessage: null,
    updatedAt: "2026-12-06T12:00:00.000Z",
    ...overrides,
  };
}

function makeRoutine(overrides: Partial<Routine> & { id: string; botId: string }): Routine {
  return {
    name: "Daily Sync",
    prompt: "Check status",
    active: true,
    notify: true,
    crons: ["0 9 * * *"],
    timezone: "Asia/Phnom_Penh",
    inChat: false,
    webhookEnabled: false,
    githubEnabled: false,
    messageProvider: null,
    emailSenders: null,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    watch: null,
    watchState: null,
    lastRunAt: null,
    nextRunAt: "2026-12-07T02:00:00.000Z",
    endsAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
    eventFilters: overrides.eventFilters ?? {},
  };
}

function makeUsage(totalTokens: number | null, costUsd: number | null): UsageBreakdown {
  return {
    range: "7d",
    bots: [],
    modelOptions: [],
    totals: {
      inputTokens: totalTokens !== null ? Math.floor(totalTokens * 0.6) : null,
      outputTokens: totalTokens !== null ? Math.ceil(totalTokens * 0.4) : null,
      totalTokens,
      costUsd,
      modelCalls: 4,
      runs: 2,
    },
    models: [],
    routines: [],
    overTimeUnit: "day",
    overTime: [],
  };
}

describe("bot-dashboard-stats", () => {
  const nowMs = Date.parse("2026-12-06T18:00:00.000Z");

  it("isolates metrics strictly to the requested bot across multiple bots", () => {
    const activeRuns = [
      makeRun({ runId: "r1", botId: "bot-a", status: "running" }),
      makeRun({ runId: "r2", botId: "bot-b", status: "waiting_input" }),
      makeRun({ runId: "r3", botId: "bot-b", status: "running" }),
    ];
    const recentRuns = [
      makeRun({
        runId: "c1",
        botId: "bot-a",
        status: "completed",
        updatedAt: "2026-12-06T15:00:00.000Z",
      }),
      makeRun({
        runId: "c2",
        botId: "bot-b",
        status: "completed",
        updatedAt: "2026-12-05T15:00:00.000Z",
      }),
      makeRun({
        runId: "c3",
        botId: "bot-b",
        status: "completed",
        updatedAt: "2026-10-01T15:00:00.000Z",
      }),
    ];

    const statsA = computeBotDashboardStats({
      botId: "bot-a",
      bot: { status: "idle", archivedAt: null, updatedAt: "2026-12-06T10:00:00.000Z" },
      range: "7d",
      thread: {
        messages: [{ createdAt: "2026-12-06T16:00:00.000Z" }] as never[],
        olderCursor: null,
      },
      activeRuns,
      recentRuns,
      routines: [makeRoutine({ id: "rt-1", botId: "bot-a", active: true })],
      usage: makeUsage(12500, 0.42),
      nowMs,
    });

    const statsB = computeBotDashboardStats({
      botId: "bot-b",
      bot: { status: "idle", archivedAt: null, updatedAt: "2026-12-06T10:00:00.000Z" },
      range: "7d",
      thread: {
        messages: Array(50).fill({ createdAt: "2026-12-05T10:00:00.000Z" }) as never[],
        olderCursor: 12,
      },
      activeRuns,
      recentRuns,
      routines: [makeRoutine({ id: "rt-2", botId: "bot-b", active: false })],
      usage: makeUsage(450, 0.005),
      nowMs,
    });

    expect(statsA).toMatchObject({
      presence: "working",
      messagesDisplay: "1",
      completedTasks: 1,
      runningTasks: 1,
      activeRoutines: 1,
      pendingApprovals: 0,
      totalTokens: 12500,
      costUsd: 0.42,
      lastActiveAt: "2026-12-06T16:00:00.000Z",
    });

    expect(statsB).toMatchObject({
      presence: "working",
      messagesDisplay: "50+",
      // c3 is outside 7d range, so only c2 counts
      completedTasks: 1,
      runningTasks: 1,
      activeRoutines: 0,
      pendingApprovals: 1,
      totalTokens: 450,
      costUsd: 0.005,
    });
  });

  it("never treats unavailable backend data as zero", () => {
    const stats = computeBotDashboardStats({
      botId: "bot-x",
      bot: { status: "idle", archivedAt: null, updatedAt: "2026-12-06T10:00:00.000Z" },
      range: "30d",
      thread: undefined,
      activeRuns: undefined,
      recentRuns: undefined,
      routines: undefined,
      usage: makeUsage(null, null),
      nowMs,
    });

    expect(stats).toEqual({
      presence: "online",
      messagesDisplay: null,
      completedTasks: null,
      runningTasks: null,
      activeRoutines: null,
      pendingApprovals: null,
      totalTokens: null,
      costUsd: null,
      lastActiveAt: "2026-12-06T10:00:00.000Z",
    });
  });

  it("formats compact token counts and USD costs cleanly", () => {
    expect(formatCompactNumber(248)).toBe("248");
    expect(formatCompactNumber(1250)).toBe("1.3K");
    expect(formatCompactNumber(1460000)).toBe("1.5M");
    expect(formatUsdCost(0)).toBe("$0.00");
    expect(formatUsdCost(0.0042)).toBe("$0.0042");
    expect(formatUsdCost(1.25)).toBe("$1.25");
  });
});
