import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { ClientError } from "@rakazo/core";

/** How far a task may reach: read and answer only, or also change files inside its workspace. */
export type TaskAccess = "read-only" | "edit-workspace";

/**
 * Commands a bot never runs on its own, whatever its access: each changes something outside the
 * workspace or cannot be undone. Both execution modes enforce this one list.
 */
export const OWNER_APPROVAL_COMMANDS: readonly { pattern: string; reason: string }[] = [
  { pattern: String.raw`\bgit\s+push\b`, reason: "Pushing to a remote" },
  { pattern: String.raw`\bgit\s+merge\b`, reason: "Merging branches" },
  {
    pattern: String.raw`\bgh\s+pr\s+(create|merge)\b`,
    reason: "Opening or merging a pull request",
  },
  { pattern: String.raw`(^|[\s;&|(])(sudo|su|doas)\s`, reason: "Running as another user" },
  {
    pattern: String.raw`\b(npm|pnpm|yarn|bun)\s+(install|i|add)\b|\bpip3?\s+install\b|\bapt(-get)?\s+install\b`,
    reason: "Installing dependencies",
  },
  {
    pattern: String.raw`\b(deploy|kubectl\s+apply|docker\s+push|terraform\s+apply)\b`,
    reason: "Deploying",
  },
];

const OWNER_APPROVAL = OWNER_APPROVAL_COMMANDS.map(({ pattern, reason }) => ({
  pattern: new RegExp(pattern),
  reason,
}));

/** Why a command needs the owner first, or undefined when the bot may run it. */
export function commandNeedsOwner(command: string): string | undefined {
  return OWNER_APPROVAL.find(({ pattern }) => pattern.test(command))?.reason;
}

export class WorkspaceRefusedError extends ClientError {
  constructor(message: string) {
    super("FORBIDDEN", message, "workspace_refused");
    this.name = "WorkspaceRefusedError";
  }
}

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The real folder a task runs in. It must already exist and sit inside one of the allowed roots
 * once every symlink is followed, so a link inside an allowed root cannot point the task elsewhere.
 */
export async function resolveWorkspace(
  requested: string,
  allowedRoots: readonly string[],
): Promise<string> {
  if (!isAbsolute(requested)) throw new WorkspaceRefusedError("The workspace must be a full path.");
  let real: string;
  try {
    real = await realpath(requested);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new WorkspaceRefusedError("The workspace does not exist.");
  }
  for (const root of allowedRoots) {
    let realRoot: string;
    try {
      realRoot = await realpath(root);
    } catch (error) {
      // A configured root that is gone allows nothing; the others still apply.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (isInside(realRoot, real)) return real;
  }
  throw new WorkspaceRefusedError("The workspace is outside the allowed folders.");
}

/**
 * Where a path a tool names really lands: its nearest existing folder with symlinks followed, and
 * the rest as written, since a file being created does not exist yet.
 */
function landingPath(workspace: string, path: string): string {
  let existing = resolve(workspace, path.replace(/^file:\/\//, ""));
  const rest: string[] = [];
  for (;;) {
    try {
      return resolve(realpathSync(existing), ...rest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(existing);
      if (parent === existing) return resolve(existing, ...rest);
      rest.unshift(existing.slice(parent.length).replace(/^[\\/]/, ""));
      existing = parent;
    }
  }
}

/** The argument names the agent's file tools put a path in. */
const PATH_KEYS = [
  "path",
  "file_path",
  "directory_path",
  "TargetFile",
  "AbsolutePath",
  "output_path",
  "script_path",
  "ScriptPath",
];
const READ_TOOLS = new Set(["view_file", "list_directory", "search_directory", "find_file"]);
const CHANGING_TOOL = /write|edit|create|replace|delete|move|rename/i;

export interface ToolCallView {
  name: string;
  parameters: Record<string, unknown>;
}

/**
 * Why Rakazo stops this tool call, or undefined when it may go ahead. The agent's own permission
 * mode decides first; this is the check outside the model that holds even if that mode is wrong.
 */
export function refuseToolCall(
  call: ToolCallView,
  workspace: string,
  access: TaskAccess,
): string | undefined {
  if (call.name === "run_command") {
    const command = String(call.parameters.CommandLine ?? call.parameters.command ?? "");
    const owner = commandNeedsOwner(command);
    if (owner) return `${owner} needs the owner's approval.`;
    if (access === "read-only") return "This bot cannot run commands.";
    return undefined;
  }
  const paths = PATH_KEYS.map((key) => call.parameters[key]).filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  const changes = !READ_TOOLS.has(call.name) && CHANGING_TOOL.test(call.name);
  if (changes && access === "read-only") return "This bot cannot change files.";
  if (paths.some((path) => !isInside(workspace, landingPath(workspace, path)))) {
    return "Files outside the workspace are refused.";
  }
  return undefined;
}
