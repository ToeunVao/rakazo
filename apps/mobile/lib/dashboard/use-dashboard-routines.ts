import { ROUTINE_MENTION_BATCH_MAX } from "@rakazo/contracts";
import { useMemo } from "react";
import { rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";
import type { DashboardBot } from "./dashboard-metrics";
import { scheduledRoutinesFromBatches } from "./dashboard-metrics";

/** Reads active scheduled routines across the current Space's bots using the batch RPC. */
export function useDashboardRoutines(bots: readonly DashboardBot[], enabled: boolean) {
  const botIds = useMemo(
    () => bots.slice(0, ROUTINE_MENTION_BATCH_MAX).map((bot) => bot.id),
    [bots],
  );
  const canQuery = enabled && botIds.length > 0;
  const query = useScreenQuery(
    canQuery
      ? rpcQuery("routines/listForMentions", { botIds })
      : {
          queryKey: ["dashboard", "routines", "empty"] as const,
          queryFn: async () => [],
        },
    { enabled: canQuery },
  );
  const totalActiveCount = useMemo(
    () =>
      (query.data ?? []).reduce(
        (sum, batch) => sum + batch.routines.filter((routine) => routine.active).length,
        0,
      ),
    [query.data],
  );
  const routines = useMemo(
    () => scheduledRoutinesFromBatches(query.data, bots, 5),
    [query.data, bots],
  );
  return {
    routines,
    totalActiveCount,
    isLoading: canQuery && query.isLoading,
    refetch: query.refetch,
  };
}
