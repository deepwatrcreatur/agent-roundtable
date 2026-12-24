/**
 * Preflight and parallel execution of one roundtable round.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { buildSeatCommand, checkSeatAvailable, MAX_ARG_BYTES } from "./adapters.js";
import type {
  ExecFn,
  ExecResult,
  ExecSeatCommand,
  HttpSeatCommand,
} from "./adapters.js";
import type {
  PreflightReport,
  RunRoundInput,
  RunRoundResult,
  SeatId,
  SeatTurnResult,
} from "./types.js";

export type { ExecFn, ExecOptions, ExecResult } from "./adapters.js";

export const DEFAULT_TIMEOUT_MS = 180_000;
const KILL_GRACE_MS = 2_000;

export interface RunnerInternals {
  exec?: ExecFn;
  fetch?: typeof globalThis.fetch;
  env?: NodeJS.ProcessEnv;
  /** Called as each seat finishes, whatever its status. */
  onSeatDone?: (turn: SeatTurnResult) => void;
}

/**
 * Default ExecFn. Each child leads its own process group so that a timeout also
 * reaches the helpers agent CLIs spawn, not just the launcher.
 */
export const execProcess: ExecFn = (command, args, options = {}) =>
  new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let termTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    const signalGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The whole group has already exited.
      }
    };

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(termTimer);
      clearTimeout(killTimer);
      finish();
    };

    const finishWith = (exitCode: number | null) =>
      settle(() => {
        if (timedOut) signalGroup("SIGKILL");
        resolve({ stdout, stderr, exitCode, timedOut });
      });

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (err) => settle(() => reject(err)));
    child.on("close", (code) => finishWith(code));

    // A child may exit without reading its prompt; its exit code tells the story.
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");

    if (options.timeoutMs !== undefined) {
      termTimer = setTimeout(() => {
        timedOut = true;
        signalGroup("SIGTERM");
        killTimer = setTimeout(() => {
          finishWith(null);
          // Anything that escaped the group must not hold our pipes open.
          child.stdout.destroy();
          child.stderr.destroy();
        }, KILL_GRACE_MS);
      }, options.timeoutMs);
    }
  });

/** `ok` only when every requested seat is available; missing seats are named. */
export async function roundtablePreflight(
  roster: SeatId[],
  opts: { exec?: ExecFn; env?: NodeJS.ProcessEnv } = {},
): Promise<PreflightReport> {
  const exec = opts.exec ?? execProcess;
  const env = opts.env ?? process.env;
  const seats = await Promise.all(
    roster.map((seat) => checkSeatAvailable(seat, exec, { env })),
  );
  const missing = seats.filter((s) => !s.available).map((s) => s.seat);
  return {
    ok: roster.length > 0 && missing.length === 0,
    requested: [...roster],
    missing,
    seats,
  };
}

/** The shared prompt: every seat in a round receives exactly this text. */
export function buildRoundPrompt(input: RunRoundInput): string {
  const sections = [
    `You are one independent voice in round ${input.roundNumber} of a multi-agent roundtable.`,
    "Respond in prose only. Do not modify files or run commands that change state.",
    `## Brief\n\n${input.brief.trim()}`,
  ];
  if (input.priorSynthesis?.trim()) {
    sections.push(`## Synthesis of prior rounds\n\n${input.priorSynthesis.trim()}`);
  }
  sections.push(
    [
      "## Satisfaction protocol",
      "",
      "Mark every question you address with exactly one of:",
      "- `[satisfied]` - you accept the current answer",
      "- `[satisfied-conditional: X]` - you accept, pending resolution of X",
      "- `[no objection]` - you have no strong view and will not block",
      "- `[needs more evidence: X]` - you are not satisfied; say specifically what X is",
    ].join("\n"),
  );
  return sections.join("\n\n") + "\n";
}

interface RawTurn {
  status: SeatTurnResult["status"];
  exitCode: number | null;
  stdout: string;
  stderr?: string;
  error?: string;
}

async function runExec(
  command: ExecSeatCommand,
  timeoutMs: number,
  exec: ExecFn,
  env: NodeJS.ProcessEnv,
): Promise<RawTurn> {
  const { stdout, stderr, exitCode, timedOut } = await exec(command.command, command.args, {
    cwd: command.cwd,
    env: { ...env, ...command.env },
    stdin: command.stdin,
    timeoutMs,
  });
  if (timedOut) {
    return { status: "timeout", exitCode, stdout, stderr, error: `Timed out after ${timeoutMs} ms` };
  }
  if (exitCode !== 0) {
    return {
      status: "error",
      exitCode,
      stdout,
      stderr,
      error: `${command.command} exited with ${exitCode === null ? "a signal" : `code ${exitCode}`}`,
    };
  }
  return { status: "ok", exitCode, stdout, stderr };
}

async function runHttp(
  command: HttpSeatCommand,
  timeoutMs: number,
  fetchFn: typeof globalThis.fetch,
): Promise<RawTurn> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(command.url, {
      method: "POST",
      headers: command.headers,
      body: command.body,
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      return {
        status: "error",
        exitCode: null,
        stdout: "",
        stderr: text,
        error: `HTTP ${response.status} from ${command.url}`,
      };
    }
    const content: unknown = JSON.parse(text)?.choices?.[0]?.message?.content;
    return { status: "ok", exitCode: null, stdout: typeof content === "string" ? content : "" };
  } catch (err) {
    if (controller.signal.aborted) {
      return {
        status: "timeout",
        exitCode: null,
        stdout: "",
        error: `Timed out after ${timeoutMs} ms`,
      };
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  // Only seats without a stdin or file handoff (dsh) can still hit this.
  if ((err as NodeJS.ErrnoException).code === "E2BIG") {
    return "Prompt is too large to pass to this CLI as an argument (E2BIG)";
  }
  // fetch() hides the useful part ("ECONNREFUSED ...") in `cause`.
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

function clean(text: string): string {
  return stripVTControlCharacters(text).trim();
}

export async function roundtableRunRound(
  input: RunRoundInput,
  deps: RunnerInternals = {},
): Promise<RunRoundResult> {
  if (input.roster.length === 0) throw new Error("Roster must name at least one seat");

  const exec = deps.exec ?? execProcess;
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const env = deps.env ?? process.env;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // A repeated seat would be one voice counted twice, on one transcript path.
  const roster = [...new Set(input.roster)];
  const prompt = buildRoundPrompt(input);

  const started = new Date();
  const stamp = started.toISOString().replace(/[:.]/g, "-");
  const roundId = `round-${input.roundNumber}-${stamp}-${randomBytes(3).toString("hex")}`;
  // Created on first use and shared by all seats. Never defaults to repoPath:
  // a round must leave the target repository clean.
  let transcriptDir: Promise<string> | undefined;
  const ensureTranscriptDir = () =>
    (transcriptDir ??= (async () => {
      if (!input.transcriptDir) return mkdtemp(join(tmpdir(), `roundtable-${roundId}-`));
      const dir = join(resolvePath(input.repoPath, input.transcriptDir), roundId);
      await mkdir(dir, { recursive: true });
      return dir;
    })());

  const runSeat = async (seat: SeatId): Promise<SeatTurnResult> => {
    const seatStart = performance.now();
    let raw: RawTurn;
    let handoffDir: string | undefined;
    try {
      if (Buffer.byteLength(prompt) > MAX_ARG_BYTES) {
        handoffDir = await mkdtemp(join(tmpdir(), "roundtable-prompt-"));
      }
      const command = buildSeatCommand(seat, prompt, input.repoPath, {
        opencodeModel: input.opencodeModel,
        deepseekModel: input.deepseekModel,
        env,
        handoffDir,
      });
      if (command.kind === "exec" && command.promptFile) {
        await writeFile(command.promptFile.path, command.promptFile.content, "utf8");
      }
      raw =
        command.kind === "http"
          ? await runHttp(command, timeoutMs, fetchFn)
          : await runExec(command, timeoutMs, exec, env);
    } catch (err) {
      raw = { status: "error", exitCode: null, stdout: "", error: errorMessage(err) };
    } finally {
      // A leftover temp file must not lose the turn.
      if (handoffDir) await rm(handoffDir, { recursive: true, force: true }).catch(() => {});
    }

    const output = clean(raw.stdout);
    if (raw.status === "ok" && !output) {
      raw = { ...raw, status: "error", error: "Seat returned no output" };
    }

    const turn: SeatTurnResult = {
      seat,
      status: raw.status,
      exitCode: raw.exitCode,
      durationMs: Math.round(performance.now() - seatStart),
      output,
    };
    const stderr = clean(raw.stderr ?? "");
    if (stderr) turn.stderr = stderr;
    if (raw.error) turn.error = raw.error;

    if (input.saveTranscripts !== false) {
      // Failed seats carry a footer so a partial transcript can't pass as a full turn.
      const footer =
        turn.status === "ok"
          ? ""
          : `\n\n---\n\n[roundtable] ${turn.status}: ${turn.error}\n${stderr ? `\n${stderr}\n` : ""}`;
      try {
        const path = join(await ensureTranscriptDir(), `${seat}.md`);
        await writeFile(path, raw.stdout + footer, "utf8");
        turn.transcriptPath = path;
      } catch (err) {
        // Losing the file must not lose the turn.
        const note = `Transcript not saved: ${errorMessage(err)}`;
        turn.error = turn.error ? `${turn.error}; ${note}` : note;
      }
    }
    deps.onSeatDone?.(turn);
    return turn;
  };

  const settled = await Promise.allSettled(roster.map(runSeat));
  const turns = settled.map((result, i): SeatTurnResult =>
    result.status === "fulfilled"
      ? result.value
      : {
          seat: roster[i],
          status: "error",
          exitCode: null,
          durationMs: Date.now() - started.getTime(),
          output: "",
          error: errorMessage(result.reason),
        },
  );
  const missingOrFailedSeats = turns.filter((t) => t.status !== "ok").map((t) => t.seat);

  return {
    roundId,
    roundNumber: input.roundNumber,
    repoPath: input.repoPath,
    startedAt: started.toISOString(),
    completedAt: new Date().toISOString(),
    degraded: missingOrFailedSeats.length > 0,
    missingOrFailedSeats,
    turns,
  };
}
