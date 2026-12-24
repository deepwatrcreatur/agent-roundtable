import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { archiveDiscussion, listDiscussions } from "./archive.js";
import { checkQuorum } from "./quorum.js";
import type {
  PreflightReport, RunRoundInput, RunRoundResult, SeatId, SeatTurnResult,
} from "./types.js";

/** Well under the 60 s request timeout most MCP clients default to. */
export const HEARTBEAT_MS = 15_000;

export interface RoundtableServerDeps {
  preflight: (roster: SeatId[]) => Promise<PreflightReport>;
  runRound: (
    input: RunRoundInput,
    hooks: { onSeatDone: (turn: SeatTurnResult) => void },
  ) => Promise<RunRoundResult>;
  heartbeatMs?: number;
}

const seat = z.enum(["codex", "claude", "copilot", "agy", "deepseek", "opencode"]);
const roster = z.array(seat).min(1);
const repoPath = z.string().min(1);
const roundNumber = z.number().int().positive();
const optionalText = z.string().optional();
const turns = z.array(z.object({
  seat, status: z.enum(["ok", "error", "timeout"]),
  exitCode: z.number().int().nullable(), durationMs: z.number().nonnegative(),
  output: z.string(), stderr: optionalText, transcriptPath: optionalText, error: optionalText,
}));
const round = z.object({
  roundId: z.string(), roundNumber, repoPath, startedAt: z.string(), completedAt: z.string(),
  degraded: z.boolean(), missingOrFailedSeats: z.array(seat), turns,
});

function result(value: object) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

/**
 * Reports a round's progress: at once, on a timer, and as each seat finishes.
 * The spec only allows this when the client sent a progress token.
 */
function startProgress(
  roster: SeatId[],
  intervalMs: number,
  send: ((params: { progress: number; message: string }) => Promise<void>) | undefined,
) {
  if (!send) return { onSeatDone: () => {}, stop: () => {} };
  const pending = new Set(roster);
  const total = pending.size;
  const started = performance.now();
  let progress = 0;
  const beat = () => {
    const seconds = Math.round((performance.now() - started) / 1000);
    const waiting = pending.size ? `; waiting on ${[...pending].join(", ")}` : "";
    // `progress` must rise on every notification, so it counts beats, not seats.
    // A client that has gone away must not fail the round.
    send({
      progress: ++progress,
      message: `${total - pending.size}/${total} seats done after ${seconds}s${waiting}`,
    }).catch(() => {});
  };
  beat();
  const timer = setInterval(beat, intervalMs);
  return {
    onSeatDone: (turn: SeatTurnResult) => {
      pending.delete(turn.seat);
      beat();
    },
    stop: () => clearInterval(timer),
  };
}

export function createRoundtableServer(deps: RoundtableServerDeps): McpServer {
  const server = new McpServer({ name: "roundtable-mcp", version: "0.1.0" });

  server.registerTool("roundtable_preflight", {
    description: "Check availability of every requested seat before running a round.",
    inputSchema: { roster },
  }, async ({ roster }) => result(await deps.preflight(roster)));

  server.registerTool("roundtable_run_round", {
    description: "Run a shared brief across the roster and return the round and its quorum report.",
    inputSchema: {
      repoPath, brief: z.string().min(1), roundNumber, roster, priorSynthesis: optionalText,
      timeoutMs: z.number().int().positive().optional(), opencodeModel: optionalText,
      deepseekModel: optionalText, saveTranscripts: z.boolean().optional(),
      transcriptDir: z.string().min(1).optional().describe(
        "Parent directory for transcripts, relative to repoPath. Default: a private OS temp directory.",
      ),
    },
  }, async (input, extra) => {
    const progressToken = extra._meta?.progressToken;
    const progress = startProgress(
      input.roster,
      deps.heartbeatMs ?? HEARTBEAT_MS,
      progressToken === undefined ? undefined : params =>
        extra.sendNotification({
          method: "notifications/progress", params: { progressToken, ...params },
        }),
    );
    try {
      const round = await deps.runRound(input, { onSeatDone: progress.onSeatDone });
      return result({ round, quorum: checkQuorum(round) });
    } finally {
      progress.stop();
    }
  });

  server.registerTool("roundtable_check_quorum", {
    description: "Evaluate a completed round for blockers, missing markers and conditions for closure.",
    inputSchema: { round },
  }, ({ round }) => result(checkQuorum(round)));

  server.registerTool("roundtable_archive", {
    description: "Write a numbered discussion and update the repository index. Supply the same number and slug to revise it.",
    inputSchema: {
      repoPath, slug: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i), title: z.string().min(1),
      summary: z.string(), roster, discussionNumber: z.number().int().positive().optional(),
      rounds: z.array(z.object({ roundNumber, brief: z.string(), turns, synthesis: z.string() })),
      decisions: z.array(z.string()), dissents: z.array(z.string()).optional(),
    },
  }, async input => result(await archiveDiscussion(input)));

  server.registerTool("roundtable_list", {
    description: "List archived discussions in docs/discussions by ascending discussion number.",
    inputSchema: { repoPath },
  }, async ({ repoPath }) => result(await listDiscussions(repoPath)));

  return server;
}
