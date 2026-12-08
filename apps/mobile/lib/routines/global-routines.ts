import type { Routine, RunActivityRow, RunStatus } from "@rakazo/contracts";
import { ROUTINE_MENTION_BATCH_MAX } from "@rakazo/contracts";
import { useMemo } from "react";
import { rpc } from "../api/api";
import type { DashboardBot } from "../dashboard/dashboard-metrics";
import { queryClient } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

const RUNNING_STATUSES = new Set<RunStatus>(["running", "queued", "leased"]);

export type RoutineBatch = {
  botId: string;
  routines: readonly Routine[];
};

export type GlobalRoutineItem = {
  routine: Routine;
  botId: string;
  botName: string;
  bot: DashboardBot | null;
  isRunning: boolean;
  lastRunStatus: RunStatus | null;
  lastRunError: string | null;
};

export type GlobalRoutineStats = {
  active: number;
  running: number;
  paused: number;
  total: number;
};

/** Splits bot IDs into chunks of `batchSize` so workspaces exceeding the batch RPC limit never truncate. */
export function chunkBotIds(
  botIds: readonly string[],
  batchSize = ROUTINE_MENTION_BATCH_MAX,
): string[][] {
  if (botIds.length === 0) return [];
  const size = Math.max(1, batchSize);
  const chunks: string[][] = [];
  for (let i = 0; i < botIds.length; i += size) {
    chunks.push(botIds.slice(i, i + size));
  }
  return chunks;
}

/**
 * Fetches routines across all accessible bots by batching `routines/listForMentions` requests
 * in parallel without truncating at `ROUTINE_MENTION_BATCH_MAX`.
 */
export async function fetchAllBotRoutines(
  botIds: readonly string[],
  fetchBatch: (ids: string[]) => Promise<RoutineBatch[]> = (ids) =>
    rpc("routines/listForMentions", { botIds: ids }),
): Promise<RoutineBatch[]> {
  const chunks = chunkBotIds(botIds);
  if (chunks.length === 0) return [];
  const results = await Promise.all(chunks.map((chunk) => fetchBatch(chunk)));
  return results.flat();
}

/**
 * Builds the authoritative deduplicated list of routines across all workspace bots,
 * enriched with live running state and latest routine run status from activity runs.
 */
export function buildGlobalRoutines(
  batches: readonly RoutineBatch[] | undefined,
  bots: readonly DashboardBot[],
  activeRuns: readonly RunActivityRow[] = [],
  recentRuns: readonly RunActivityRow[] = [],
): GlobalRoutineItem[] {
  if (!batches?.length) return [];
  const botsById = new Map(bots.map((bot) => [bot.id, bot]));
  const runningBotIds = new Set<string>();
  const statusByBotId = new Map<string, RunStatus>();

  for (const run of activeRuns) {
    if (run.trigger !== "routine") continue;
    if (RUNNING_STATUSES.has(run.status)) runningBotIds.add(run.botId);
    if (!statusByBotId.has(run.botId)) {
      statusByBotId.set(run.botId, run.status);
    }
  }
  for (const run of recentRuns) {
    if (run.trigger !== "routine" || statusByBotId.has(run.botId)) continue;
    statusByBotId.set(run.botId, run.status);
  }

  const seen = new Set<string>();
  const items: GlobalRoutineItem[] = [];
  for (const batch of batches) {
    const bot = botsById.get(batch.botId) ?? null;
    const botName = bot?.name ?? "";
    for (const routine of batch.routines) {
      if (seen.has(routine.id)) continue;
      seen.add(routine.id);
      const watchError =
        routine.watchState?.outcome === "failed" ? (routine.watchState.detail ?? null) : null;
      items.push({
        routine,
        botId: batch.botId,
        botName,
        bot,
        isRunning:
          Boolean(routine.activeRunId) || (routine.active && runningBotIds.has(batch.botId)),
        lastRunStatus: statusByBotId.get(batch.botId) ?? null,
        lastRunError: watchError,
      });
    }
  }

  items.sort((a, b) => {
    if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
    if (a.routine.active !== b.routine.active) return a.routine.active ? -1 : 1;
    const aNext = a.routine.nextRunAt ? Date.parse(a.routine.nextRunAt) : Number.MAX_SAFE_INTEGER;
    const bNext = b.routine.nextRunAt ? Date.parse(b.routine.nextRunAt) : Number.MAX_SAFE_INTEGER;
    if (aNext !== bNext) return aNext - bNext;
    return a.routine.name.localeCompare(b.routine.name);
  });
  return items;
}

/** Computes real Active, Running, and Paused counts from the authoritative global routine list. */
export function computeRoutineStats(items: readonly GlobalRoutineItem[]): GlobalRoutineStats {
  let active = 0;
  let running = 0;
  let paused = 0;
  for (const item of items) {
    if (item.isRunning) running += 1;
    if (item.routine.active) active += 1;
    else paused += 1;
  }
  return { active, running, paused, total: items.length };
}

/** Invalidates the shared global routines cache after any create, toggle, edit, or delete. */
export function invalidateGlobalRoutines(): void {
  void queryClient.invalidateQueries({ queryKey: ["global-routines"] });
}

/**
 * Shared hook used by both the floating footer badge and the Global Routines page so counts
 * and routine lists always come from the exact same live backend data.
 */
export function useGlobalRoutines(
  bots: readonly DashboardBot[],
  enabled: boolean,
  activeRuns: readonly RunActivityRow[] = [],
  recentRuns: readonly RunActivityRow[] = [],
) {
  const botIds = useMemo(() => [...new Set(bots.map((bot) => bot.id))].sort(), [bots]);
  const canQuery = enabled && botIds.length > 0;
  const query = useScreenQuery(
    {
      queryKey: ["global-routines", ...botIds] as const,
      queryFn: () => fetchAllBotRoutines(botIds),
    },
    { enabled: canQuery },
  );

  const items = useMemo(
    () => buildGlobalRoutines(query.data, bots, activeRuns, recentRuns),
    [query.data, bots, activeRuns, recentRuns],
  );
  const stats = useMemo(() => computeRoutineStats(items), [items]);
  const scheduledPreview = useMemo(
    () =>
      items
        .filter((item) => item.routine.active)
        .slice(0, 5)
        .map(({ routine, botId, botName }) => ({ routine, botId, botName })),
    [items],
  );

  return {
    items,
    stats,
    scheduledPreview,
    isLoading: canQuery && query.isLoading,
    error: canQuery ? query.error : null,
    refetch: query.refetch,
  };
}
