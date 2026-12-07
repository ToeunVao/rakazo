import type { Routine, RunActivityRow } from "@rakazo/contracts";
import { ROUTINE_MENTION_BATCH_MAX } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { DashboardBot } from "../dashboard/dashboard-metrics";

vi.mock("../api/api", () => ({ rpc: vi.fn() }));
vi.mock("../query/query", () => ({
  queryClient: { invalidateQueries: vi.fn() },
}));
vi.mock("../query/screen-query", () => ({
  useScreenQuery: vi.fn(),
}));

import {
  buildGlobalRoutines,
  chunkBotIds,
  computeRoutineStats,
  fetchAllBotRoutines,
} from "./global-routines";

function makeBot(id: string, name: string): DashboardBot {
  return {
    id,
    name,
    preview: "",
    color: "blue",
    computerMode: "team",
    notifyOnFinish: true,
    threadId: `thread-${id}`,
    pinned: false,
    status: "idle",
    sectionId: null,
    archivedAt: null,
    unread: false,
    updatedAt: "2026-12-01T00:00:00.000Z",
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    autoSpeak: false,
    fleetManagement: false,
    memoryReview: true,
  };
}

function makeRoutine(overrides: Partial<Routine> & { id: string; name: string }): Routine {
  return {
    botId: "bot-default",
    prompt: "Run daily check",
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

function makeRun(
  overrides: Partial<RunActivityRow> & { runId: string; botId: string },
): RunActivityRow {
  return {
    botName: "Bot",
    groupId: null,
    groupName: null,
    threadId: "thread-1",
    status: "running",
    trigger: "routine",
    notificationsEnabled: true,
    promptSnippet: "Check",
    agentMessage: null,
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

describe("global-routines", () => {
  it("keeps badge count and global routine list in exact agreement when bots[0] has 0 routines and bots[1] has 1 active routine", () => {
    const bots = [makeBot("bot-first", "Astra"), makeBot("bot-second", "Forge")];
    const r1 = makeRoutine({
      id: "routine-1",
      botId: "bot-second",
      name: "Daily Standup",
      active: true,
    });
    const batches = [
      { botId: "bot-first", routines: [] },
      { botId: "bot-second", routines: [r1] },
    ];

    const items = buildGlobalRoutines(batches, bots);
    const stats = computeRoutineStats(items);

    expect(stats).toEqual({ active: 1, running: 0, paused: 0, total: 1 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      botId: "bot-second",
      botName: "Forge",
      isRunning: false,
      routine: { id: "routine-1", name: "Daily Standup", active: true },
    });
  });

  it("distinguishes Active, Running, and Paused routines across multiple bots and attaches last run status", () => {
    const bots = [
      makeBot("bot-1", "Astra"),
      makeBot("bot-2", "Forge"),
      makeBot("bot-3", "Sentinel"),
    ];
    const activeRoutine = makeRoutine({
      id: "r-active",
      botId: "bot-2",
      name: "Morning Sync",
      active: true,
    });
    const runningRoutine = makeRoutine({
      id: "r-running",
      botId: "bot-3",
      name: "Build Watcher",
      active: true,
    });
    const pausedRoutine = makeRoutine({
      id: "r-paused",
      botId: "bot-1",
      name: "Weekly Cleanup",
      active: false,
    });
    const batches = [
      { botId: "bot-1", routines: [pausedRoutine] },
      { botId: "bot-2", routines: [activeRoutine] },
      { botId: "bot-3", routines: [runningRoutine] },
    ];
    const activeRuns = [
      makeRun({ runId: "run-1", botId: "bot-3", trigger: "routine", status: "running" }),
    ];
    const recentRuns = [
      makeRun({ runId: "run-2", botId: "bot-2", trigger: "routine", status: "completed" }),
    ];

    const items = buildGlobalRoutines(batches, bots, activeRuns, recentRuns);
    const stats = computeRoutineStats(items);

    expect(stats).toEqual({ active: 2, running: 1, paused: 1, total: 3 });
    // Running routine sorts first, then active, then paused.
    expect(items.map((item) => item.routine.id)).toEqual(["r-running", "r-active", "r-paused"]);
    expect(items[0]?.isRunning).toBe(true);
    expect(items[1]?.lastRunStatus).toBe("completed");
    expect(items[2]?.routine.active).toBe(false);
  });

  it("batches requests past ROUTINE_MENTION_BATCH_MAX without truncating routines", async () => {
    const totalBots = ROUTINE_MENTION_BATCH_MAX + 5;
    const botIds = Array.from({ length: totalBots }, (_, index) => `bot-${index + 1}`);
    const chunks = chunkBotIds(botIds);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= ROUTINE_MENTION_BATCH_MAX)).toBe(true);

    const lastBotId = botIds[totalBots - 1]!;
    const lastRoutine = makeRoutine({ id: "r-tail", name: "Tail Bot Routine", active: true });
    const fetchBatch = vi.fn(async (ids: string[]) =>
      ids.map((botId) => ({
        botId,
        routines: botId === lastBotId ? [lastRoutine] : [],
      })),
    );

    const allBatches = await fetchAllBotRoutines(botIds, fetchBatch);
    expect(fetchBatch).toHaveBeenCalledTimes(chunks.length);
    const bots = botIds.map((id) => makeBot(id, id));
    const items = buildGlobalRoutines(allBatches, bots);
    expect(items).toHaveLength(1);
    expect(items[0]?.botId).toBe(lastBotId);
    expect(computeRoutineStats(items).active).toBe(1);
  });
});
