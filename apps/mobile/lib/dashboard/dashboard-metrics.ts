import type { Routine, RunActivityRow, SpaceBot, SpaceGroup } from "@rakazo/contracts";
import { chatSnoozed } from "@rakazo/core";
import type { MobileBot, MobileGroup } from "../api/mobile-types";
import type { InboxSpace } from "../inbox/inbox-spaces";

export type DashboardBot = MobileBot | SpaceBot;
export type DashboardGroup = MobileGroup | SpaceGroup;

export type TeamOverviewMetrics = {
  totalBots: number;
  activeBots: number;
  workingBots: number;
  pendingApprovals: number;
};

export type RecentConversationItem =
  | {
      kind: "bot";
      id: string;
      name: string;
      preview: string;
      updatedAt: string;
      unread: boolean;
      bot: DashboardBot;
    }
  | {
      kind: "group";
      id: string;
      name: string;
      preview: string;
      updatedAt: string;
      unread: boolean;
      group: DashboardGroup;
    };

export type ScheduledRoutineItem = {
  routine: Routine;
  botId: string;
  botName: string;
};

const WORKING_RUN_STATUSES = new Set(["running", "queued", "pending"]);
const APPROVAL_RUN_STATUSES = new Set([
  "waiting_approval",
  "waiting_input",
  "waiting_takeover",
  "waiting_user",
]);

/** Collects deduplicated bots and groups across all loaded workspace spaces. */
export function collectWorkspaceChats(spaces: readonly InboxSpace[]): {
  bots: DashboardBot[];
  groups: DashboardGroup[];
} {
  const botsById = new Map<string, DashboardBot>();
  const groupsById = new Map<string, DashboardGroup>();
  for (const space of spaces) {
    for (const bot of space.bots) {
      const archived = "archivedAt" in bot ? Boolean(bot.archivedAt) : false;
      if (!archived && !botsById.has(bot.id)) botsById.set(bot.id, bot);
    }
    for (const group of space.groups) {
      const archived = "archivedAt" in group ? Boolean(group.archivedAt) : false;
      if (!archived && !groupsById.has(group.id)) groupsById.set(group.id, group);
    }
  }
  return {
    bots: [...botsById.values()],
    groups: [...groupsById.values()],
  };
}

/** Computes real AI team overview metrics strictly from loaded backend state. */
export function computeTeamMetrics(
  bots: readonly DashboardBot[],
  activeRuns: readonly RunActivityRow[],
  now = Date.now(),
): TeamOverviewMetrics {
  const totalBots = bots.length;
  const activeBots = bots.filter((bot) => !chatSnoozed(bot, now)).length;

  const workingBotIds = new Set<string>();
  for (const bot of bots) {
    if (bot.threadStatus === "working" || bot.status === "working") {
      workingBotIds.add(bot.id);
    }
  }
  let pendingApprovals = 0;
  const approvalBotIds = new Set<string>();
  for (const run of activeRuns) {
    if (WORKING_RUN_STATUSES.has(run.status)) {
      workingBotIds.add(run.botId);
    }
    if (APPROVAL_RUN_STATUSES.has(run.status)) {
      pendingApprovals += 1;
      approvalBotIds.add(run.botId);
    }
  }
  // If a bot's thread status reports waiting for approval/user without a matching run row yet, count it once.
  for (const bot of bots) {
    if (
      !approvalBotIds.has(bot.id) &&
      (bot.threadStatus === "needs_approval" || bot.threadStatus === "needs_you")
    ) {
      pendingApprovals += 1;
    }
  }

  return {
    totalBots,
    activeBots,
    workingBots: workingBotIds.size,
    pendingApprovals,
  };
}

/** Selects the best bot to launch the Team Computer shortcut for. */
export function pickTeamComputerBot(bots: readonly DashboardBot[]): DashboardBot | null {
  return (
    bots.find((bot) => "computerMode" in bot && bot.computerMode === "team") ?? bots[0] ?? null
  );
}

/** Returns the most recently updated bot and group conversations. */
export function recentConversations(
  bots: readonly DashboardBot[],
  groups: readonly DashboardGroup[],
  limit = 4,
): RecentConversationItem[] {
  const items: RecentConversationItem[] = [
    ...bots.map((bot) => ({
      kind: "bot" as const,
      id: bot.id,
      name: bot.name,
      preview: bot.preview,
      updatedAt: bot.updatedAt,
      unread: bot.unread,
      bot,
    })),
    ...groups.map((group) => ({
      kind: "group" as const,
      id: group.id,
      name: group.name,
      preview: group.preview,
      updatedAt: group.updatedAt,
      unread: group.unread,
      group,
    })),
  ];
  items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return items.slice(0, limit);
}

/** Flattens active scheduled routines from batch mentions response, soonest next run first. */
export function scheduledRoutinesFromBatches(
  batches: readonly { botId: string; routines: readonly Routine[] }[] | undefined,
  bots: readonly DashboardBot[],
  limit = 4,
): ScheduledRoutineItem[] {
  if (!batches?.length) return [];
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const items: ScheduledRoutineItem[] = [];
  for (const batch of batches) {
    const botName = names.get(batch.botId) ?? "";
    for (const routine of batch.routines) {
      if (!routine.active) continue;
      items.push({ routine, botId: batch.botId, botName });
    }
  }
  items.sort((a, b) => {
    const aTime = a.routine.nextRunAt ? Date.parse(a.routine.nextRunAt) : Number.MAX_SAFE_INTEGER;
    const bTime = b.routine.nextRunAt ? Date.parse(b.routine.nextRunAt) : Number.MAX_SAFE_INTEGER;
    return aTime - bTime;
  });
  return items.slice(0, limit);
}
