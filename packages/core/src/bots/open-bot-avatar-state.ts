import type { AvatarState } from "@rakazo/contracts";

/**
 * Maps real Rakazo bot runtime status/activity values to the 6 Open Bot Avatar expression states
 * (`idle`, `thinking`, `working`, `waiting`, `blocked`, `done`).
 *
 * Never simulates activity or displays false working states: unknown or absent statuses
 * always resolve calmly to `idle`.
 */
export function resolveOpenBotAvatarState({
  status,
  activity,
  composing,
}: {
  status?: string | null;
  activity?: string | null;
  composing?: boolean;
}): AvatarState {
  const normalizedActivity = activity?.trim().toLowerCase() ?? "";
  if (normalizedActivity === "thinking" || normalizedActivity === "reasoning") {
    return "thinking";
  }
  if (
    normalizedActivity === "working" ||
    normalizedActivity === "running" ||
    normalizedActivity === "tool" ||
    normalizedActivity === "searching" ||
    normalizedActivity === "executing"
  ) {
    return "working";
  }
  if (
    normalizedActivity === "waiting" ||
    normalizedActivity === "waiting_input" ||
    normalizedActivity === "waiting_takeover"
  ) {
    return "waiting";
  }
  if (
    normalizedActivity === "blocked" ||
    normalizedActivity === "error" ||
    normalizedActivity === "failed"
  ) {
    return "blocked";
  }
  if (normalizedActivity === "done" || normalizedActivity === "completed") {
    return "done";
  }

  if (composing) return "working";

  const normalizedStatus = status?.trim().toLowerCase() ?? "";
  if (normalizedStatus === "thinking") return "thinking";
  if (
    normalizedStatus === "working" ||
    normalizedStatus === "running" ||
    normalizedStatus === "busy" ||
    normalizedStatus === "queued" ||
    normalizedStatus === "leased"
  ) {
    return "working";
  }
  if (
    normalizedStatus === "waiting" ||
    normalizedStatus === "waiting_input" ||
    normalizedStatus === "waiting_takeover"
  ) {
    return "waiting";
  }
  if (
    normalizedStatus === "blocked" ||
    normalizedStatus === "error" ||
    normalizedStatus === "failed"
  ) {
    return "blocked";
  }
  if (normalizedStatus === "done" || normalizedStatus === "completed") {
    return "done";
  }
  return "idle";
}
