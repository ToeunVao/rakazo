import type {
  Bot,
  Routine,
  RunActivityRow,
  RunStatus,
  ThreadSnapshot,
  UsageBreakdown,
  UsageDateRange,
} from "@rakazo/contracts";
import { useCallback, useMemo } from "react";
import { fetchSpaceActivity } from "../inbox/activity";
import { rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

const RUNNING_STATUSES = new Set<RunStatus>(["running", "queued", "leased"]);
const APPROVAL_STATUSES = new Set<RunStatus>(["waiting_input", "waiting_takeover"]);

export type BotPresenceKind = "online" | "working" | "offline";

export type BotDashboardStats = {
  presence: BotPresenceKind;
  /** Exact message count or `${count}+` when older history exists; null when unavailable. */
  messagesDisplay: string | null;
  /** Completed tasks in the selected date range; null when activity data is unavailable. */
  completedTasks: number | null;
  /** Currently running/queued tasks for this bot; null when activity data is unavailable. */
  runningTasks: number | null;
  /** Active routines for this bot; null when routine data is unavailable. */
  activeRoutines: number | null;
  /** Runs awaiting user input or approval for this bot; null when activity data is unavailable. */
  pendingApprovals: number | null;
  /** Token total in the selected date range; null when unavailable or unreported. */
  totalTokens: number | null;
  /** AI usage cost in USD for the selected date range; null when unavailable or unreported. */
  costUsd: number | null;
  /** Latest ISO timestamp of bot activity; null when unavailable. */
  lastActiveAt: string | null;
};

function rangeCutoffMs(range: UsageDateRange, nowMs: number): number | null {
  if (range === "all") return null;
  if (range === "today") {
    const start = new Date(nowMs);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  const days = range === "7d" ? 7 : 30;
  return nowMs - days * 24 * 60 * 60 * 1000;
}

function isWithinRange(iso: string, cutoffMs: number | null): boolean {
  if (cutoffMs === null) return true;
  const time = Date.parse(iso);
  return !Number.isNaN(time) && time >= cutoffMs;
}

/** Formats a non-negative integer compactly (e.g. 1.2K, 3.4M) for stat cards. */
export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    const scaled = value / 1_000_000;
    return `${scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const scaled = value / 1_000;
    return `${scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1)}K`;
  }
  return String(Math.round(value));
}

/** Formats a USD cost cleanly without inventing zero when unavailable. */
export function formatUsdCost(costUsd: number): string {
  if (costUsd === 0) return "$0.00";
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(2)}`;
}

/**
 * Pure computation of live and historical Bot Settings dashboard statistics from real backend
 * responses. Never invents data or substitutes 0 when a source is unavailable.
 */
export function computeBotDashboardStats({
  botId,
  bot,
  range,
  thread,
  activeRuns,
  recentRuns,
  routines,
  usage,
  nowMs = Date.now(),
}: {
  botId: string;
  bot: Pick<Bot, "status" | "archivedAt" | "updatedAt"> | null | undefined;
  range: UsageDateRange;
  thread: Pick<ThreadSnapshot, "messages" | "olderCursor"> | null | undefined;
  activeRuns: readonly RunActivityRow[] | null | undefined;
  recentRuns: readonly RunActivityRow[] | null | undefined;
  routines: readonly Routine[] | null | undefined;
  usage: UsageBreakdown | null | undefined;
  nowMs?: number;
}): BotDashboardStats {
  const cutoff = rangeCutoffMs(range, nowMs);

  const botActiveRuns = Array.isArray(activeRuns)
    ? activeRuns.filter((run) => run.botId === botId)
    : null;
  const botRecentRuns = Array.isArray(recentRuns)
    ? recentRuns.filter((run) => run.botId === botId)
    : null;

  const runningTasks = botActiveRuns
    ? botActiveRuns.filter((run) => RUNNING_STATUSES.has(run.status)).length
    : null;
  const pendingApprovals = botActiveRuns
    ? botActiveRuns.filter((run) => APPROVAL_STATUSES.has(run.status)).length
    : null;
  const completedTasks = botRecentRuns
    ? botRecentRuns.filter(
        (run) => run.status === "completed" && isWithinRange(run.updatedAt, cutoff),
      ).length
    : null;

  const activeRoutines = Array.isArray(routines)
    ? routines.filter((routine) => routine.active).length
    : null;

  const threadMessages = Array.isArray(thread?.messages) ? thread.messages : null;
  const messagesDisplay = threadMessages
    ? thread?.olderCursor !== null && thread?.olderCursor !== undefined
      ? `${threadMessages.length}+`
      : String(threadMessages.length)
    : null;

  let totalTokens: number | null = null;
  let costUsd: number | null = null;
  if (usage?.totals) {
    const totals = usage.totals;
    if (totals.totalTokens !== null && totals.totalTokens !== undefined) {
      totalTokens = totals.totalTokens;
    } else if (
      totals.inputTokens !== null &&
      totals.inputTokens !== undefined &&
      totals.outputTokens !== null &&
      totals.outputTokens !== undefined
    ) {
      totalTokens = totals.inputTokens + totals.outputTokens;
    }
    if (totals.costUsd !== null && totals.costUsd !== undefined) {
      costUsd = totals.costUsd;
    }
  }

  let presence: BotPresenceKind = "offline";
  if (bot && !bot.archivedAt) {
    if (bot.status === "working" || (runningTasks !== null && runningTasks > 0)) {
      presence = "working";
    } else {
      presence = "online";
    }
  }

  const timestamps: string[] = [];
  if (bot?.updatedAt) timestamps.push(bot.updatedAt);
  if (botActiveRuns) {
    for (const run of botActiveRuns) timestamps.push(run.updatedAt);
  }
  if (botRecentRuns) {
    for (const run of botRecentRuns) timestamps.push(run.updatedAt);
  }
  if (threadMessages?.length) {
    const lastMessage = threadMessages[threadMessages.length - 1];
    if (lastMessage?.createdAt) timestamps.push(lastMessage.createdAt);
  }

  let lastActiveAt: string | null = null;
  let bestMs = -1;
  for (const iso of timestamps) {
    const ms = Date.parse(iso);
    if (!Number.isNaN(ms) && ms > bestMs) {
      bestMs = ms;
      lastActiveAt = iso;
    }
  }

  return {
    presence,
    messagesDisplay,
    completedTasks,
    runningTasks,
    activeRoutines,
    pendingApprovals,
    totalTokens,
    costUsd,
    lastActiveAt,
  };
}

/** Live query hook for a single bot's dashboard statistics and computer status. */
export function useBotDashboardStats(
  botId: string,
  range: UsageDateRange,
  bot: Pick<Bot, "status" | "archivedAt" | "updatedAt"> | null | undefined,
) {
  const enabled = Boolean(botId);
  const threadQuery = useScreenQuery(rpcQuery("threads/get", { botId }), { enabled });
  const activityQuery = useScreenQuery(
    {
      queryKey: ["space-activity"] as const,
      queryFn: fetchSpaceActivity,
    },
    { enabled },
  );
  const usageQuery = useScreenQuery(rpcQuery("usage/breakdown", { botId, range }), { enabled });
  const computerQuery = useScreenQuery(rpcQuery("computer/status", { botId }), { enabled });
  const routinesQuery = useScreenQuery(rpcQuery("routines/list", { botId }), { enabled });

  const refetchAll = useCallback(() => {
    if (!enabled) return;
    void Promise.all([
      threadQuery.refetch(),
      activityQuery.refetch(),
      usageQuery.refetch(),
      computerQuery.refetch(),
      routinesQuery.refetch(),
    ]);
  }, [
    enabled,
    threadQuery.refetch,
    activityQuery.refetch,
    usageQuery.refetch,
    computerQuery.refetch,
    routinesQuery.refetch,
  ]);

  const stats = useMemo(
    () =>
      computeBotDashboardStats({
        botId,
        bot,
        range,
        thread: threadQuery.data,
        activeRuns: activityQuery.data?.active,
        recentRuns: activityQuery.data?.recent,
        routines: routinesQuery.data,
        usage: usageQuery.data,
      }),
    [botId, bot, range, threadQuery.data, activityQuery.data, routinesQuery.data, usageQuery.data],
  );

  return {
    stats,
    computer:
      computerQuery.isFetchedAfterMount && !computerQuery.isError
        ? (computerQuery.data ?? null)
        : null,
    isUsageLoading: usageQuery.isLoading,
    refetch: refetchAll,
  };
}
