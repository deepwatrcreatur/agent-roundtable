/**
 * Seat adapters: how each roundtable seat is invoked, read-only, for one turn.
 *
 * This module only describes invocations and checks availability. Executing
 * them (timeouts, fan-out, transcripts) is runner.ts's job.
 */

import { join } from "node:path";

import type { SeatId, SeatPreflightResult } from "./types.js";

export const DEFAULT_DEEPSEEK_MODEL = "deepseek-chat";
export const DEFAULT_OPENCODE_MODEL = "opencode/deepseek-v4.1-flash-free";
export const DEEPSEEK_API_URL = "https://api.deepseek.com/v1/chat/completions";

/**
 * Linux refuses any single argument of 128 KiB or more (MAX_ARG_STRLEN, which
 * counts the trailing NUL), however much total argv space is left.
 */
export const MAX_ARG_BYTES = 128 * 1024 - 1;

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Written to the child's stdin, which is then closed. */
  stdin?: string;
  timeoutMs?: number;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut?: boolean;
}

/**
 * Runs a process to completion. Non-zero exits and timeouts resolve; only a
 * failure to start the process rejects.
 */
export type ExecFn = (
  command: string,
  args: string[],
  options?: ExecOptions,
) => Promise<ExecResult>;

export interface ExecSeatCommand {
  kind: "exec";
  command: string;
  args: string[];
  cwd: string;
  stdin?: string;
  /** Extra variables layered over the runner's environment. */
  env?: Record<string, string>;
  /** File the runner must write before the seat starts and delete afterwards. */
  promptFile?: { path: string; content: string };
}

export interface HttpSeatCommand {
  kind: "http";
  url: string;
  headers: Record<string, string>;
  body: string;
}

export type SeatCommand = ExecSeatCommand | HttpSeatCommand;

export interface SeatCommandOptions {
  opencodeModel?: string;
  deepseekModel?: string;
  /**
   * DeepSeek transport; defaults to ROUNDTABLE_DEEPSEEK_TRANSPORT, then "http".
   * dsh has no read-only flag, so it is only ever used when explicitly chosen.
   */
  deepseekTransport?: "http" | "dsh";
  env?: NodeJS.ProcessEnv;
  /** Private directory for prompts too large for argv (seats without stdin). */
  handoffDir?: string;
}

export interface SeatAdapter {
  seat: SeatId;
  /** Binary that must be on PATH, or undefined when the seat needs none. */
  binary(opts: SeatCommandOptions): string | undefined;
  /** Environment variable that must be non-empty, if any. */
  requiredEnv?(opts: SeatCommandOptions): string | undefined;
  build(prompt: string, repoPath: string, opts: SeatCommandOptions): SeatCommand;
}

function usesDsh(opts: SeatCommandOptions): boolean {
  const env = opts.env ?? process.env;
  return (opts.deepseekTransport ?? env.ROUNDTABLE_DEEPSEEK_TRANSPORT) === "dsh";
}

export const SEAT_ADAPTERS: Record<SeatId, SeatAdapter> = {
  codex: {
    seat: "codex",
    binary: () => "codex",
    build: (prompt, cwd) => ({
      kind: "exec",
      command: "codex",
      args: ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-"],
      cwd,
      stdin: prompt,
    }),
  },
  claude: {
    seat: "claude",
    binary: () => "claude",
    build: (prompt, cwd) => ({
      kind: "exec",
      command: "claude",
      args: ["-p", "--permission-mode", "plan", "--tools", ""],
      cwd,
      stdin: prompt,
    }),
  },
  copilot: {
    seat: "copilot",
    binary: () => "copilot",
    build: (prompt, cwd) => ({
      kind: "exec",
      command: "copilot",
      args: [
        "--silent",
        "--no-ask-user",
        "--deny-tool",
        "write",
        "--deny-tool",
        "shell",
      ],
      cwd,
      // Without -p, copilot takes piped stdin as the whole prompt.
      stdin: prompt,
    }),
  },
  agy: {
    seat: "agy",
    binary: () => "agy",
    // agy has no `chat` subcommand or `--no-write` flag; plan mode plus the
    // terminal sandbox are its read-only controls.
    build: (prompt, cwd, opts) => {
      const base = ["--mode", "plan", "--sandbox"];
      if (Buffer.byteLength(prompt) <= MAX_ARG_BYTES || !opts.handoffDir) {
        return { kind: "exec", command: "agy", args: [...base, "-p", prompt], cwd };
      }
      // agy ignores piped stdin in print mode, but plan mode can read files.
      const path = join(opts.handoffDir, "agy-prompt.md");
      return {
        kind: "exec",
        command: "agy",
        args: [
          ...base,
          "--add-dir",
          opts.handoffDir,
          "-p",
          `Read the file ${path} in full and respond to it as if its contents were this prompt.`,
        ],
        cwd,
        promptFile: { path, content: prompt },
      };
    },
  },
  deepseek: {
    seat: "deepseek",
    binary: (opts) => (usesDsh(opts) ? "dsh" : undefined),
    requiredEnv: (opts) => (usesDsh(opts) ? undefined : "DEEPSEEK_API_KEY"),
    build: (prompt, cwd, opts) => {
      if (usesDsh(opts)) {
        return {
          kind: "exec",
          command: "dsh",
          args: ["--profile", "headless", prompt],
          cwd,
        };
      }
      const apiKey = (opts.env ?? process.env).DEEPSEEK_API_KEY?.trim();
      if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not set");
      return {
        kind: "http",
        url: DEEPSEEK_API_URL,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: opts.deepseekModel ?? DEFAULT_DEEPSEEK_MODEL,
          messages: [{ role: "user", content: prompt }],
          stream: false,
        }),
      };
    },
  },
  opencode: {
    seat: "opencode",
    binary: () => "opencode",
    build: (prompt, cwd, opts) => ({
      kind: "exec",
      command: "opencode",
      args: ["run", "-m", opts.opencodeModel ?? DEFAULT_OPENCODE_MODEL],
      cwd,
      stdin: prompt,
      // `opencode run` has no read-only flag and its default agent may edit.
      env: { OPENCODE_PERMISSION: JSON.stringify({ edit: "deny", bash: "deny" }) },
    }),
  },
};

export function buildSeatCommand(
  seat: SeatId,
  prompt: string,
  repoPath: string,
  opts: SeatCommandOptions = {},
): SeatCommand {
  const adapter = SEAT_ADAPTERS[seat];
  if (!adapter) throw new Error(`Unknown seat: ${String(seat)}`);
  return adapter.build(prompt, repoPath, opts);
}

/** Checks prerequisites only; never contacts the seat's model. */
export async function checkSeatAvailable(
  seat: SeatId,
  execFn: ExecFn,
  opts: SeatCommandOptions = {},
): Promise<SeatPreflightResult> {
  const adapter = SEAT_ADAPTERS[seat];
  if (!adapter) {
    return { seat, available: false, reason: `Unknown seat: ${String(seat)}` };
  }

  const env = opts.env ?? process.env;
  const requiredEnv = adapter.requiredEnv?.(opts);
  if (requiredEnv && !env[requiredEnv]?.trim()) {
    return { seat, available: false, reason: `${requiredEnv} is not set` };
  }

  const binary = adapter.binary(opts);
  if (!binary) return { seat, available: true, command: DEEPSEEK_API_URL };

  try {
    const result = await execFn("sh", ["-c", 'command -v "$1"', "sh", binary], {
      env,
      timeoutMs: 5_000,
    });
    const path = result.stdout.trim();
    if (result.exitCode === 0 && path) {
      return { seat, available: true, command: path };
    }
    return {
      seat,
      available: false,
      reason: result.timedOut
        ? `Timed out looking up ${binary} on PATH`
        : `${binary} not found on PATH`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { seat, available: false, reason: `Could not look up ${binary}: ${message}` };
  }
}
