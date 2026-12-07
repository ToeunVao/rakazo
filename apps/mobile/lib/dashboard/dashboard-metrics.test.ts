import type { Routine, RunActivityRow } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { MobileBot, MobileGroup } from "../api/mobile-types";
import type { InboxSpace } from "../inbox/inbox-spaces";
import {
  collectWorkspaceChats,
  computeTeamMetrics,
  pickTeamComputerBot,
  recentConversations,
  scheduledRoutinesFromBatches,
} from "./dashboard-metrics";

function makeBot(overrides: Partial<MobileBot> = {}): MobileBot {
  return {
    id: "bot-1",
    name: "Nova",
    preview: "Ready to help",
    color: "#FA7042",
    avatarSet: "organic",
    instructionHistory: [],
    notifyOnFinish: true,
    threadId: "thread-1",
    pinned: false,
    status: "idle",
    threadStatus: "idle",
    sectionId: null,
    archivedAt: null,
    unread: false,
    updatedAt: "2026-12-01T10:00:00.000Z",
    computerMode: "team",
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    autoSpeak: false,
    fleetManagement: false,
    memoryReview: true,
    crossSpaceCommunication: false,
    dailyCheckIns: false,
    meetingsEnabled: false,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MobileGroup> = {}): MobileGroup {
  return {
    id: "group-1",
    name: "Ops Team",
    preview: "Daily standup complete",
    pinned: false,
    sectionId: null,
    archivedAt: null,
    unread: true,
    updatedAt: "2026-12-01T11:00:00.000Z",
    members: [],
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunActivityRow> = {}): RunActivityRow {
  return {
    runId: "run-1",
    botId: "bot-1",
    botName: "Nova",
    groupId: null,
    groupName: null,
    threadId: "thread-1",
    status: "running",
    trigger: "user",
    promptSnippet: "Analyze sales metrics",
    startedAt: "2026-12-01T11:30:00.000Z",
    updatedAt: "2026-12-01T11:30:00.000Z",
    ...overrides,
  } as RunActivityRow;
}

describe("dashboard metrics", () => {
  it("deduplicates bots and groups across spaces and excludes archived entries", () => {
    const bot1 = makeBot({ id: "b1", name: "Alpha" });
    const archived = makeBot({ id: "b2", name: "Old", archivedAt: "2026-11-01T00:00:00.000Z" });
    const group1 = makeGroup({ id: "g1" });
    const spaces: InboxSpace[] = [
      {
        id: "s1",
        name: "Personal",
        isDefault: true,
        hasContent: true,
        bots: [bot1, archived],
        groups: [group1],
        botSections: [],
      },
      {
        id: "s2",
        name: "Team",
        isDefault: false,
        hasContent: true,
        bots: [bot1],
        groups: [group1],
        botSections: [],
      },
    ];
    const collected = collectWorkspaceChats(spaces);
    expect(collected.bots.map((b) => b.id)).toEqual(["b1"]);
    expect(collected.groups.map((g) => g.id)).toEqual(["g1"]);
  });

  it("computes real total, active, working, and pending approval counts", () => {
    const now = Date.parse("2026-12-01T12:00:00.000Z");
    const bots = [
      makeBot({ id: "b1", threadStatus: "working" }),
      makeBot({ id: "b2", snoozedUntil: "2026-12-02T00:00:00.000Z" }),
      makeBot({ id: "b3", threadStatus: "needs_approval" }),
    ];
    const activeRuns = [
      makeRun({ runId: "r1", botId: "b1", status: "running" }),
      makeRun({ runId: "r2", botId: "b2", status: "waiting_input" }),
    ];
    expect(computeTeamMetrics(bots, activeRuns, now)).toEqual({
      totalBots: 3,
      activeBots: 2,
      workingBots: 1,
      pendingApprovals: 2,
    });
  });

  it("picks a team-computer bot first for the Team Computer shortcut", () => {
    const dedicated = makeBot({ id: "b1", computerMode: "dedicated" });
    const team = makeBot({ id: "b2", computerMode: "team" });
    expect(pickTeamComputerBot([dedicated, team])?.id).toBe("b2");
    expect(pickTeamComputerBot([dedicated])?.id).toBe("b1");
    expect(pickTeamComputerBot([])).toBeNull();
  });

  it("orders recent conversations by newest updatedAt across bots and groups", () => {
    const olderBot = makeBot({ id: "b1", updatedAt: "2026-12-01T08:00:00.000Z" });
    const newerGroup = makeGroup({ id: "g1", updatedAt: "2026-12-01T11:30:00.000Z" });
    const newestBot = makeBot({ id: "b2", updatedAt: "2026-12-01T12:00:00.000Z" });
    const recent = recentConversations([olderBot, newestBot], [newerGroup], 2);
    expect(recent.map((item) => `${item.kind}:${item.id}`)).toEqual(["bot:b2", "group:g1"]);
  });

  it("collects enabled scheduled routines sorted by nextRunAt", () => {
    const bots = [makeBot({ id: "b1", name: "Nova" })];
    const routines = [
      { id: "r-later", name: "Weekly", active: true, nextRunAt: "2026-12-05T09:00:00.000Z" },
      { id: "r-off", name: "Disabled", active: false, nextRunAt: "2026-12-01T09:00:00.000Z" },
      { id: "r-soon", name: "Daily", active: true, nextRunAt: "2026-12-02T09:00:00.000Z" },
    ] as Routine[];
    const scheduled = scheduledRoutinesFromBatches([{ botId: "b1", routines }], bots, 5);
    expect(scheduled.map((entry) => entry.routine.id)).toEqual(["r-soon", "r-later"]);
    expect(scheduled[0]?.botName).toBe("Nova");
  });
});
