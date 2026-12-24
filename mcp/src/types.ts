/**
 * Shared TypeScript contracts for roundtable-mcp.
 *
 * Kept intentionally small so adapters/runner (seat execution) and
 * quorum/archive/server (protocol parsing & MCP surface) stay cleanly decoupled.
 */

export type SeatId =
  | "codex"
  | "claude"
  | "copilot"
  | "agy"
  | "deepseek"
  | "opencode";

export type SatisfactionKind =
  | "satisfied"
  | "satisfied-conditional"
  | "no-objection"
  | "needs-more-evidence"
  | "missing";

export interface SatisfactionMarker {
  kind: SatisfactionKind;
  detail?: string;
  raw?: string;
}

export interface SeatPreflightResult {
  seat: SeatId;
  available: boolean;
  command?: string;
  version?: string;
  reason?: string;
}

export interface PreflightReport {
  ok: boolean;
  requested: SeatId[];
  missing: SeatId[];
  seats: SeatPreflightResult[];
}

export interface RunRoundInput {
  repoPath: string;
  brief: string;
  roundNumber: number;
  roster: SeatId[];
  priorSynthesis?: string;
  timeoutMs?: number;
  opencodeModel?: string;
  deepseekModel?: string;
  saveTranscripts?: boolean;
  /**
   * Parent directory for this round's transcripts; relative paths are resolved
   * against repoPath. Defaults to a private directory under the OS temp dir.
   */
  transcriptDir?: string;
}

export interface SeatTurnResult {
  seat: SeatId;
  status: "ok" | "error" | "timeout";
  exitCode: number | null;
  durationMs: number;
  output: string;
  stderr?: string;
  transcriptPath?: string;
  error?: string;
}

export interface RunRoundResult {
  roundId: string;
  roundNumber: number;
  repoPath: string;
  startedAt: string;
  completedAt: string;
  degraded: boolean;
  missingOrFailedSeats: SeatId[];
  turns: SeatTurnResult[];
}

export interface SeatQuorumStatus {
  seat: SeatId;
  turnStatus: SeatTurnResult["status"];
  markers: SatisfactionMarker[];
  effectiveStatus: SatisfactionKind;
}

export interface QuorumReport {
  quorumMet: boolean;
  degraded: boolean;
  canClose: boolean;
  needsAnotherRound: boolean;
  blockingSeats: SeatId[];
  missingMarkerSeats: SeatId[];
  conditions: Array<{ seat: SeatId; condition: string }>;
  seats: SeatQuorumStatus[];
}

export interface ArchiveDiscussionInput {
  repoPath: string;
  slug: string;
  title: string;
  summary: string;
  roster: SeatId[];
  rounds: Array<{
    roundNumber: number;
    brief: string;
    turns: SeatTurnResult[];
    synthesis: string;
  }>;
  decisions: string[];
  dissents?: string[];
  discussionNumber?: number;
}

export interface ArchiveDiscussionResult {
  discussionPath: string;
  readmePath: string;
  discussionNumber: number;
}

export interface ExistingDiscussionEntry {
  number: number;
  filename: string;
  path: string;
  title: string;
}
