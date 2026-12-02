import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { ClientError } from "@rakazo/core";

/** How far a task may reach: read and answer only, or also change files inside its workspace. */
export type TaskAccess = "read-only" | "edit-workspace";

/**
 * Commands a bot never runs on its own, whatever its access: each changes something outside the
 * workspace, escalates privilege, or cannot be undone. Both execution modes enforce this one list.
 */
export const OWNER_APPROVAL_COMMANDS: readonly { pattern: string; reason: string }[] = [
  { pattern: String.raw`\bgit\b[\s\S]*\bpush\b`, reason: "Pushing to a remote" },
  { pattern: String.raw`\bgit\b[\s\S]*\bmerge\b`, reason: "Merging branches" },
  {
    pattern: String.raw`\bgit\b[\s\S]*\bremote\s+(add|set-url|remove)\b`,
    reason: "Changing git remotes",
  },
  {
    pattern: String.raw`\bgit\b[\s\S]*\bconfig\s+--global\b`,
    reason: "Changing global git config",
  },
  {
    pattern: String.raw`\bgit\b\s+(-[Cc]|--git-dir|--work-tree)\b`,
    reason: "Targeting git outside workspace",
  },
  {
    pattern: String.raw`\b(GIT_DIR|GIT_WORK_TREE|GIT_SSH_COMMAND)\s*=`,
    reason: "Overriding git environment",
  },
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

/**
 * Shell bypass patterns blocked in autonomous mode unless explicitly approved by the owner:
 * chaining, command substitution, nested shells/interpreters, and indirect script runners.
 */
const SHELL_BYPASS_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /[;\r\n]|&&|\|\||\|/, reason: "Shell command chaining" },
  { pattern: /\$\(|`|[<>]\(/, reason: "Command substitution" },
  {
    pattern:
      /(^|\s)(ba|z|da|k|c)?sh\s+-[a-z]*c\b|(^|\s)(fish|pwsh|powershell)\s+-[a-z]*c\b|(^|\s)cmd(\.exe)?\s+\/c\b/i,
    reason: "Nested shell execution",
  },
  {
    pattern:
      /(^|\s)(eval|exec)\s|(^|\s)(python3?|node|perl|ruby)\s+-[a-z]*[ec]\b|(^|\s)xargs\b|\bfind\b[\s\S]*-exec\b/,
    reason: "Indirect or dynamic code execution",
  },
  {
    pattern:
      /(^|\s)(npm|pnpm|yarn|bun)\s+(run|exec)\b|(^|\s)(npx|pnpx|make)\b|(^|\s)(\.\/|\.\.\/|source\s|\.\s)[^\s]*/,
    reason: "Indirect script execution",
  },
];

const OWNER_APPROVAL = OWNER_APPROVAL_COMMANDS.map(({ pattern, reason }) => ({
  pattern: new RegExp(pattern),
  reason,
}));

/**
 * Hardened git/credential environment overrides applied to child agent processes so an agent
 * cannot silently use the host operator's SSH keys, git credential helpers, or global git config.
 */
export const ISOLATED_CHILD_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_SSH_COMMAND: "/bin/false",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/** Why a command needs the owner first, or undefined when the bot may run it. */
export function commandNeedsOwner(command: string): string | undefined {
  if (command.includes("\0")) return "Control characters in command";
  const bypass = SHELL_BYPASS_PATTERNS.find(({ pattern }) => pattern.test(command));
  if (bypass) return bypass.reason;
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
  if (requested.includes("\0") || !isAbsolute(requested)) {
    throw new WorkspaceRefusedError("The workspace must be a full path.");
  }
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
 * Where a path a tool names really lands: follows symlinks (including dangling symlinks whose
 * target does not yet exist!) and resolves relative to the workspace.
 */
function landingPath(workspace: string, rawPath: string): string {
  const cleaned = rawPath.replace(/^file:\/\//, "");
  let current = resolve(workspace, cleaned);
  const rest: string[] = [];
  for (let depth = 0; depth < 32; depth += 1) {
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(current);
        current = resolve(dirname(current), target);
        continue;
      }
      return resolve(realpathSync(current), ...rest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(current, ...rest);
      rest.unshift(current.slice(parent.length).replace(/^[\\/]/, ""));
      current = parent;
    }
  }
  return resolve(current, ...rest);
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
  if (paths.some((p) => p.includes("\0"))) return "Invalid path.";
  const changes = !READ_TOOLS.has(call.name) && CHANGING_TOOL.test(call.name);
  if (changes && access === "read-only") return "This bot cannot change files.";
  if (paths.some((path) => !isInside(workspace, landingPath(workspace, path)))) {
    return "Files outside the workspace are refused.";
  }
  return undefined;
}
