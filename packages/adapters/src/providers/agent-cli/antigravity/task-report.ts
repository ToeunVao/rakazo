import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { TaskOutcome, TaskStatus, TaskUsage } from "./task-events.js";

const execFileAsync = promisify(execFile);

export interface DevelopmentReport {
  status: TaskStatus;
  workspace: string;
  conversationId?: string;
  headCommit?: string;
  filesModified: string[];
  diffSummary?: string;
  commandsExecuted: string[];
  durationSeconds?: number;
  usage?: TaskUsage;
  error?: string;
}

async function gitLines(workspace: string, args: readonly string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("git", [...args], { cwd: workspace, timeout: 5_000 });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter(Boolean);
  } catch {
    // Non-git workspaces simply report no git metadata rather than failing the task report.
    return [];
  }
}

/**
 * Builds a structured development report strictly from observed task output and real git state
 * in `workspace`. Never estimates or invents files, test passes, or token counts.
 */
export async function buildDevelopmentReport(
  workspace: string,
  outcome: TaskOutcome,
): Promise<DevelopmentReport> {
  const [statusLines, diffLines, headLines] = await Promise.all([
    gitLines(workspace, ["status", "--porcelain"]),
    gitLines(workspace, ["diff", "--stat"]),
    gitLines(workspace, ["rev-parse", "--short", "HEAD"]),
  ]);

  const filesModified = statusLines.map((line) => line.slice(3).trim()).filter(Boolean);

  return {
    status: outcome.status,
    workspace,
    conversationId: outcome.conversationId,
    headCommit: headLines[0],
    filesModified,
    diffSummary: diffLines.length > 0 ? diffLines.join("\n") : undefined,
    commandsExecuted: [...outcome.commands],
    durationSeconds: outcome.durationSeconds,
    usage: outcome.usage,
    error: outcome.error,
  };
}
