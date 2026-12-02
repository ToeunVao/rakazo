import { z } from "zod";

/** Token counts both execution modes report, in the CLI's own names. */
export const taskUsageSchema = z.object({
  input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
  thinking_tokens: z.number().optional(),
  cache_read_tokens: z.number().optional(),
  total_tokens: z.number().optional(),
});
export type TaskUsage = z.infer<typeof taskUsageSchema>;

/** The CLI's terminal statuses, from its headless output. */
export const RESULT_STATUSES = [
  "SUCCESS",
  "ERROR",
  "CANCELED",
  "INTERRUPTED",
  "INVALID",
  "WAITING",
  "RUNNING",
] as const;

const initEvent = z.object({
  event: z.literal("init"),
  conversation_id: z.string().optional(),
  init: z.looseObject({
    cwd: z.string().optional(),
    tools: z.array(z.string()).optional(),
    permission_mode: z.string().optional(),
    model: z.string().optional(),
  }),
});

const stepUpdateEvent = z.object({
  event: z.literal("step_update"),
  step_update: z.looseObject({
    conversation_id: z.string().optional(),
    step_index: z.number(),
    state: z.string(),
    step_type: z.string(),
    tool_name: z.string().optional(),
    text_delta: z.string().optional(),
    tool_info: z
      .looseObject({
        name: z.string().optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        output: z.unknown().optional(),
        error: z.looseObject({ message: z.string().optional() }).optional(),
      })
      .optional(),
  }),
});

const resultEvent = z.object({
  event: z.literal("result"),
  result: z.looseObject({
    conversation_id: z.string().optional(),
    status: z.string(),
    response: z.string().optional(),
    error: z.string().optional(),
    duration_seconds: z.number().optional(),
    num_turns: z.number().optional(),
    structured_output: z.unknown().optional(),
    usage: taskUsageSchema.optional(),
  }),
});

const headlessEvent = z.discriminatedUnion("event", [initEvent, stepUpdateEvent, resultEvent]);
export type HeadlessEvent = z.infer<typeof headlessEvent>;

/**
 * One line of `agy --output-format stream-json`. Lines of event types this version does not know
 * are skipped, as the CLI itself does with input it does not know, so a newer CLI keeps working.
 */
export function parseHeadlessLine(line: string): HeadlessEvent | undefined {
  if (!line.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const parsed = headlessEvent.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** What a running task reports, the same for either execution mode. */
export type TaskUpdate =
  | { type: "started"; conversationId?: string; permissionMode?: string; model?: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; state: "running" | "done"; command?: string; error?: string }
  | { type: "refused"; tool: string; reason: string };

export type TaskStatus =
  | (typeof RESULT_STATUSES)[number]
  | "REFUSED"
  | "TIMED_OUT"
  | "NOT_INSTALLED"
  | "FAILED";

export interface TaskOutcome {
  status: TaskStatus;
  conversationId?: string;
  response: string;
  error?: string;
  usage?: TaskUsage;
  durationSeconds?: number;
  /** Every command the agent ran, in order, as it reported them. */
  commands: string[];
}
