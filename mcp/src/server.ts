import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { archiveDiscussion, listDiscussions } from "./archive.js";
import { checkQuorum } from "./quorum.js";
import type { PreflightReport, RunRoundInput, RunRoundResult, SeatId } from "./types.js";

export interface RoundtableServerDeps {
  preflight: (roster: SeatId[]) => Promise<PreflightReport>;
  runRound: (input: RunRoundInput) => Promise<RunRoundResult>;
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
    },
  }, async input => {
    const round = await deps.runRound(input);
    return result({ round, quorum: checkQuorum(round) });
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
