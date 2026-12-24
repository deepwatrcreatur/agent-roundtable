# roundtable-mcp

A lean TypeScript MCP (Model Context Protocol) server for running multi-agent
roundtable deliberations from any MCP-capable coding interface.

It replaces the archived Elixir/Phoenix prototype (kept on the
`archive/elixir-vaglio-prototype` branch) with a small stdio server that drives
your existing local CLI subscriptions and configured API seats. No hosted
orchestrator or extra subscription is required: the MCP client invokes this
server, and this server runs the requested seats in parallel read-only prose mode.

## Installation & Build

Requires Node.js >= 20.

```bash
cd mcp && npm install && npm run build
```

Run the server over stdio:

```bash
node /path/to/agent-roundtable/mcp/dist/index.js
```

Point MCP clients at that exact `node .../dist/index.js` command (see
[Client Configuration](#client-configuration)).

With Nix, no checkout or build is needed: `nix run
github:deepwatrcreatur/agent-roundtable#roundtable-mcp` starts the server, and an
installed package provides a `roundtable-mcp` command to use in place of
`node .../dist/index.js` below.

## MCP Tools

All five tools return MCP structured content plus a readable JSON summary. Seat
IDs are: `codex`, `claude`, `copilot`, `agy`, `deepseek`, `opencode`.

### `roundtable_preflight`

Check that the requested seats are installed, runnable, and (for API seats)
configured before starting a round.

- **Input:** `roster` (`SeatId[]`, at least one).
- **Output:** `{ ok, requested, missing, seats }`, where each seat entry has
  `{ seat, available, command?, version?, reason? }`.
- Fails fast: any unavailable seat is listed in `missing` and `ok` is `false`.

### `roundtable_run_round`

Run one round of the deliberation, invoking every requested seat in parallel in
read-only prose mode.

- **Input:** `repoPath` (`string`), `brief` (`string`), `roundNumber` (`number`),
  `roster` (`SeatId[]`), and optional `priorSynthesis`, `timeoutMs`,
  `opencodeModel`, `deepseekModel`, `saveTranscripts`, `transcriptDir`.
- **Output:** `{ roundId, roundNumber, repoPath, startedAt, completedAt,
  degraded, missingOrFailedSeats, turns }`. Each turn reports
  `{ seat, status, exitCode, durationMs, output, stderr?, transcriptPath?, error? }`.
- **Transcripts** go to a private directory under the OS temp directory, so the
  target repository stays clean; `transcriptPath` says where. Set `transcriptDir`
  (relative paths are resolved against `repoPath`) to keep them, or
  `saveTranscripts: false` to write none.
- **Long rounds:** a round can take minutes, longer than the 60 s request timeout
  many clients default to. When the client sends a progress token, the server
  sends `notifications/progress` at once, every 15 s and as each seat finishes.
  A client that ignores progress needs a longer tool timeout instead.
- **Large briefs:** Linux limits one command argument to 128 KiB. Prompts go to
  `codex`, `claude`, `copilot` and `opencode` on stdin, and to `agy` through a
  temporary file above that size. Only the opt-in `dsh` transport keeps the limit.

### `roundtable_check_quorum`

Parse satisfaction markers from a completed round and decide whether the round
can close or needs another round.

- **Input:** the round turns plus requested roster (or the output of
  `roundtable_run_round`).
- **Output:** `{ quorumMet, degraded, canClose, needsAnotherRound,
  blockingSeats, missingMarkerSeats, conditions, seats }`. Each seat entry
  includes `{ seat, turnStatus, markers, effectiveStatus }`; markers cover
  `satisfied`, `satisfied-conditional`, `no-objection`, `needs-more-evidence`,
  and `missing`.

### `roundtable_archive`

Write a durable discussion record into the target repository
(`docs/discussions/NN-<slug>.md` and the discussions index).

- **Input:** `repoPath`, `slug`, `title`, `summary`, `roster`, `rounds`
  (`{ roundNumber, brief, turns, synthesis }[]`), `decisions`, and optional
  `dissents`, `discussionNumber`.
- **Output:** `{ discussionPath, readmePath, discussionNumber }`.

### `roundtable_list`

List existing archived discussions in a repository.

- **Input:** `repoPath` (`string`).
- **Output:** array of `{ number, filename, path, title }` entries.

## Supported Seats & Read-Only Guarantees

| Seat ID | Backend | Notes |
| :--- | :--- | :--- |
| `codex` | Codex CLI | Read-only sandbox, non-interactive `codex exec` |
| `claude` | Claude Code CLI | Non-interactive `claude -p`, tools disabled |
| `copilot` | GitHub Copilot CLI | Non-interactive `copilot -p --no-ask-user` |
| `agy` | Antigravity / Gemini CLI | Non-interactive `agy -p` |
| `deepseek` | DeepSeek API | Direct HTTPS call using configured API key |
| `opencode` | OpenCode CLI | Any configured model, including free models such as `opencode/deepseek-v4.1-flash-free` |

Guarantees:

- **Read-only seats:** external seats are invoked in read-only prose mode and
  cannot mutate the target repository.
- **Fail-fast preflight:** run `roundtable_preflight` first. Missing CLIs,
  unreachable models, missing API keys, or auth failures are reported before a
  round starts rather than being hidden.
- **No silent degradation:** failed, timed-out, or missing seats are surfaced in
  `missingOrFailedSeats` / `degraded` and in quorum results. The roster is never
  silently narrowed or padded with simulated voices.
- **Real subscriptions:** seats use your existing local CLI sessions and
  configured API keys; the server never prints or persists secrets.

## Client Configuration

Replace `/path/to/agent-roundtable` with the absolute path to your checkout.
MCP clients launch the server over stdio; no extra network port is opened.

### t3code

Add to t3code's MCP server JSON configuration:

```json
{
  "mcpServers": {
    "roundtable": {
      "command": "node",
      "args": ["/path/to/agent-roundtable/mcp/dist/index.js"]
    }
  }
}
```

### Claude Code

CLI:

```bash
claude mcp add roundtable -- node /path/to/agent-roundtable/mcp/dist/index.js
```

Or add to `~/.claude.json` (or `.mcp.json` in a project):

```json
{
  "mcpServers": {
    "roundtable": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/agent-roundtable/mcp/dist/index.js"]
    }
  }
}
```

### Codex CLI

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.roundtable]
command = "node"
args = ["/path/to/agent-roundtable/mcp/dist/index.js"]
```

### Antigravity (`agy`)

Add to Antigravity's MCP configuration (typically
`~/.gemini/antigravity/mcp_config.json`) via the MCP settings UI or directly:

```json
{
  "mcpServers": {
    "roundtable": {
      "command": "node",
      "args": ["/path/to/agent-roundtable/mcp/dist/index.js"]
    }
  }
}
```

### OpenCode

Add to `opencode.json` (project or global `~/.config/opencode/opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "roundtable": {
      "type": "local",
      "command": ["node", "/path/to/agent-roundtable/mcp/dist/index.js"],
      "enabled": true
    }
  }
}
```
