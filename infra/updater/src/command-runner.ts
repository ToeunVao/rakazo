import type { ExecFileException } from "node:child_process";
import { execFile, spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { truncateOutput } from "./updater-logic.js";

export interface CommandResult {
  ok: boolean;
  exitCode: number | null;
  /** Complete machine-readable stdout, bounded by the child process maxBuffer. */
  stdout: string;
  /** Truncated stdout/stderr for diagnostics and update step logs. */
  output: string;
}

export type UpdaterCommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; env?: Record<string, string> },
) => Promise<CommandResult>;

const PASSTHROUGH_ENV = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
] as const;

/** Child processes get connectivity and Docker settings, never the application's secret-filled env. */
export function commandEnvironment(
  source: NodeJS.ProcessEnv,
  overrides: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of PASSTHROUGH_ENV) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  const deployDir = source.RAKAZO_DEPLOY_DIR?.trim();
  const gitConfigs: Array<{ key: string; value: string }> = [];
  if (deployDir !== undefined && deployDir !== "") {
    gitConfigs.push({ key: "safe.directory", value: deployDir });
  }
  const overrideCount = Number(overrides.GIT_CONFIG_COUNT ?? "0");
  if (Number.isInteger(overrideCount) && overrideCount > 0) {
    for (let i = 0; i < overrideCount; i += 1) {
      const key = overrides[`GIT_CONFIG_KEY_${i}`];
      const value = overrides[`GIT_CONFIG_VALUE_${i}`];
      if (key !== undefined && value !== undefined) {
        gitConfigs.push({ key, value });
      }
    }
  }
  const mergedGitConfig: Record<string, string> = {};
  if (gitConfigs.length > 0) {
    mergedGitConfig.GIT_CONFIG_COUNT = String(gitConfigs.length);
    for (const [index, entry] of gitConfigs.entries()) {
      mergedGitConfig[`GIT_CONFIG_KEY_${index}`] = entry.key;
      mergedGitConfig[`GIT_CONFIG_VALUE_${index}`] = entry.value;
    }
  }
  return {
    ...env,
    ...overrides,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "true",
    CI: "1",
    ...mergedGitConfig,
  };
}

function directArguments(args: readonly string[]): string[] | undefined {
  if (!Array.isArray(args)) return undefined;
  if (args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) return undefined;
  return [...args];
}

/**
 * git and docker only, each as argv with `shell: false`. A repository URL or a branch reaches
 * git as one argument and reaches Compose not at all, so there is no string a caller can craft
 * that becomes part of a command line, a build argument, or a service definition.
 */
export const runHostCommand: UpdaterCommandRunner = (command, args, options) => {
  const argv = directArguments(args);
  if ((command !== "git" && command !== "docker") || !argv) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      stdout: "",
      output: "Refusing to run an unexpected program.",
    });
  }
  return new Promise((resolve) => {
    const execOptions = {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      shell: false as const,
      env: commandEnvironment(process.env, options.env),
    };
    const done = (
      error: ExecFileException | null,
      stdout: string | Buffer,
      stderr: string | Buffer,
    ) => {
      const output = truncateOutput(`${stdout}${stderr}`);
      if (!error) {
        resolve({ ok: true, exitCode: 0, stdout: String(stdout), output });
        return;
      }
      const exitCode = typeof error.code === "number" ? error.code : null;
      const timedOut = Boolean(error.killed);
      const signal = error.signal ? String(error.signal) : "killed";
      const reason = timedOut
        ? `Timed out after ${options.timeoutMs}ms (${signal}).`
        : error.message;
      resolve({
        ok: false,
        exitCode,
        stdout: String(stdout),
        output: output ? `${output}\n${reason}` : reason,
      });
    };
    if (command === "git") execFile("git", argv, execOptions, done);
    else execFile("docker", argv, execOptions, done);
  });
};

/**
 * Streams raw binary stdout from `docker` directly to a 0600 file so `pg_dump -Fc` custom
 * archives are never corrupted by UTF-8 decoding or bounded by an in-memory buffer.
 */
export function runDockerStdoutToFile(
  args: readonly string[],
  outputPath: string,
  options: { cwd: string; timeoutMs: number; env?: Record<string, string> },
): Promise<CommandResult> {
  const argv = directArguments(args);
  if (!argv) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      stdout: "",
      output: "Refusing to run docker with invalid arguments.",
    });
  }
  return new Promise((resolve) => {
    const child = spawn("docker", argv, {
      cwd: options.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: commandEnvironment(process.env, options.env),
    });
    const fileStream = createWriteStream(outputPath, { mode: 0o600 });
    const stderrChunks: Buffer[] = [];
    let bytesWritten = 0;
    let settled = false;
    let timedOut = false;

    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, options.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      bytesWritten += chunk.length;
    });
    child.stdout.pipe(fileStream);
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    fileStream.on("error", (error) => {
      child.kill("SIGTERM");
      finish({
        ok: false,
        exitCode: 1,
        stdout: "",
        output: truncateOutput(`Failed to write backup file: ${error.message}`),
      });
    });

    child.on("error", (error) => {
      fileStream.destroy();
      finish({
        ok: false,
        exitCode: null,
        stdout: "",
        output: truncateOutput(error.message),
      });
    });

    child.on("close", (code, signal) => {
      const stderrText = Buffer.concat(stderrChunks).toString("utf8");
      fileStream.end(() => {
        if (timedOut) {
          finish({
            ok: false,
            exitCode: code,
            stdout: "",
            output: truncateOutput(
              `${stderrText}\nTimed out after ${options.timeoutMs}ms (${signal ?? "SIGTERM"}).`,
            ),
          });
          return;
        }
        if (code !== 0) {
          finish({
            ok: false,
            exitCode: code,
            stdout: "",
            output: truncateOutput(stderrText || `docker exited with code ${code ?? "null"}`),
          });
          return;
        }
        if (bytesWritten <= 0) {
          finish({
            ok: false,
            exitCode: 1,
            stdout: "",
            output: "PostgreSQL backup produced an empty dump file.",
          });
          return;
        }
        finish({
          ok: true,
          exitCode: 0,
          stdout: outputPath,
          output: `Backup written to ${outputPath} (${bytesWritten} bytes).`,
        });
      });
    });
  });
}

/**
 * Streams a file on disk into `docker` stdin (e.g. `pg_restore --list` to verify a `pg_dump -Fc`
 * archive is intact and readable before applying migrations or recreating containers).
 */
export function runDockerFileToStdin(
  args: readonly string[],
  inputPath: string,
  options: { cwd: string; timeoutMs: number; env?: Record<string, string> },
): Promise<CommandResult> {
  const argv = directArguments(args);
  if (!argv) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      stdout: "",
      output: "Refusing to run docker with invalid arguments.",
    });
  }
  return new Promise((resolve) => {
    const child = spawn("docker", argv, {
      cwd: options.cwd,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      env: commandEnvironment(process.env, options.env),
    });
    const fileStream = createReadStream(inputPath);
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;

    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, options.timeoutMs);

    fileStream.on("error", (error) => {
      child.kill("SIGTERM");
      finish({
        ok: false,
        exitCode: 1,
        stdout: "",
        output: truncateOutput(`Failed to read backup file: ${error.message}`),
      });
    });
    fileStream.pipe(child.stdin);
    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (error) => {
      fileStream.destroy();
      finish({
        ok: false,
        exitCode: null,
        stdout: "",
        output: truncateOutput(error.message),
      });
    });

    child.on("close", (code, signal) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (timedOut) {
        finish({
          ok: false,
          exitCode: code,
          stdout: "",
          output: truncateOutput(
            `${stderr}\nTimed out after ${options.timeoutMs}ms (${signal ?? "SIGTERM"}).`,
          ),
        });
        return;
      }
      if (code !== 0) {
        finish({
          ok: false,
          exitCode: code,
          stdout: "",
          output: truncateOutput(stderr || stdout || `docker exited with code ${code ?? "null"}`),
        });
        return;
      }
      finish({
        ok: true,
        exitCode: 0,
        stdout,
        output: truncateOutput(stdout || "Backup archive verified."),
      });
    });
  });
}
