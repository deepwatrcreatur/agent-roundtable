# Agent-Roundtable Cue Prompts & One-Screen Leader Runbook

Use this page when you want an AI agent (`t3code`, Antigravity/Gemini, Claude Code, Codex, OpenCode, or GitHub Copilot) to lead a **real, multi-round, multi-agent deliberation** in *any* repository—fast, read-only per seat, with zero simulated voices.

> **MCP-first option:** If you have **`roundtable-mcp`** configured in `t3code`, Claude Code, Codex, `agy`, or OpenCode (see [`mcp/README.md`](../../mcp/README.md)), the leader agent can call `roundtable_preflight`, `roundtable_run_round`, `roundtable_check_quorum`, and `roundtable_archive` directly instead of shelling out manually. The cue prompts below work with *both* the MCP server and the manual CLI runbook.

---

## 1. Suggested Cue Prompts (Copy-Paste for Humans)

### Option A — Compact Cue Prompt (Fast Everyday Use)

```text
Lead a 2-round agent-roundtable deliberation on <TARGET FILES / DESIGN DOC> in this repo.
Follow deepwatrcreatur/agent-roundtable/docs/design/ROUNDTABLE_CUE_PROMPT.md (worktree: ~/Projects/worktrees/agent-roundtable/main).
Rules:
- Genuine voices only (never simulate a missing seat; record any failure as a degraded roster).
- Run all available external seats in parallel in read-only prose mode (Codex CLI, Claude CLI, DeepSeek API, GitHub Copilot CLI, plus your own independent leader voice; skip whichever CLI is your own active session).
- Pack the reviewed text verbatim into one shared prompt file in /tmp so API and CLI seats review the exact same baseline.
- Round 1: independent critique, blind spots, and concrete edits. Round 2: cross-examine disagreements and lock consensus (preserving real dissents).
- Archive the deliberation in docs/discussions/NN-<slug>.md (and docs/discussions/README.md), update the target document per consensus, run a consistency grep for removed/revised claims, commit, and push.
```

### Option B — Targeted Architecture Review Cue Prompt

```text
Run a 2-round agent-roundtable architecture review of <REPO / BASELINE SHA>.
Read ~/Projects/worktrees/agent-roundtable/main/docs/design/ROUNDTABLE_CUE_PROMPT.md first.

Focus questions:
1. What is misclassified between security/correctness invariants, product objectives, and implementation bets?
2. What are the top 2–3 weakest seams, contradictions, or unaddressed failure modes?
3. What is the sharpest falsifiable v1 slice vs. scope traps?
4. Give 3–5 concrete edits to apply to the document.

Deliverables:
- Genuine multi-seat Round 1 + Round 2 (parallel read-only invocations; zero simulated voices).
- Embedded discussion archive under docs/discussions/ (including participation table, preserved dissents, and model-review epistemic caveat).
- Consensus edits applied to the design docs, consistency-audited, committed, and pushed.
```

---

## 2. One-Screen Leader Runbook (For Agents)

### Step 0 — Preflight (1 command)

Verify clean git state in the target repo, check installed CLIs, and confirm whether the DeepSeek key exists (**never print the key**):

```bash
for bin in codex claude copilot agy opencode; do
  command -v "$bin" >/dev/null && echo "$bin: OK ($(command -v "$bin"))" || echo "$bin: ABSENT"
done
test -r ~/.local/share/agenix-user-secrets/deepseek-api-key && echo "deepseek-key: PRESENT" \
  || (test -r /run/agenix/deepseek-api-key && echo "deepseek-key: PRESENT (/run)" || echo "deepseek-key: ABSENT")
```

**Leader identity rule:** Whichever harness is hosting the *current conversation* contributes its own explicit independent position directly (do not invoke a redundant subprocess for your own seat); invoke every *other* available seat via its real CLI or API.

### Step 1 — Pack One Self-Contained Shared Prompt (`/tmp/<slug>_r1_prompt.txt`)

- Extract or concatenate the reviewed document(s) cleanly into `/tmp/<slug>_r1_prompt.txt` (plain text/Markdown; strip heavy HTML/SVG boilerplate if reviewing webpages).
- **Why pack verbatim?** Direct API seats (DeepSeek) have no filesystem access, and read-only prose flags (`claude -p --tools ""`) skip file-reading turns—packing guarantees **every seat answers the exact same baseline** in one shot.
- Include explicit prose-only rules, numbered focus questions, and a required final line:
  `SATISFACTION: <SATISFIED | SATISFIED_WITH_CONCERNS | NEEDS_REVISION | STRONG_OBJECTION>`

### Step 2 — Verified Parallel Read-Only Invocations (Launch Concurrently)

Run all external seats **in parallel** from `/tmp` so no seat mutates the repo or wastes turns browsing unrelated files:

| Seat | Verified Non-Interactive Read-Only Command | Timeout & Notes |
| :--- | :--- | :--- |
| **Codex CLI** | `cd /tmp && codex exec --skip-git-repo-check --sandbox read-only - < /tmp/r1_prompt.txt > /tmp/r1_codex.txt 2> /tmp/r1_codex.err` | Allow **240s+** on large Round 1 prompts; check `tail /tmp/r1_codex.err` before assuming a hang. Do **not** use `--full-auto` or pass a filename as a positional arg. |
| **Claude CLI** | `cd /tmp && claude -p --tools "" < /tmp/r1_prompt.txt > /tmp/r1_claude.txt 2> /tmp/r1_claude.err` | `--tools ""` enforces pure prose with zero tool-permission prompts (~45–90s). |
| **GitHub Copilot CLI** | `cd /tmp && copilot -p "$(cat /tmp/r1_prompt.txt)" -s --no-ask-user > /tmp/r1_copilot.txt 2> /tmp/r1_copilot.err` | `-s --no-ask-user` returns clean non-interactive prose (~20–60s). Skip if Copilot is the active leader. |
| **Gemini (`agy`)** | `PROMPT="$(cat /tmp/r1_prompt.txt)" && agy -p "$PROMPT" > /tmp/r1_gemini.txt 2> /tmp/r1_gemini.err` | Keychain warnings on stderr are usually non-fatal; inspect stdout. Skip if Antigravity/Gemini is the active leader. |
| **DeepSeek API** | Direct HTTPS to `https://api.deepseek.com/v1/chat/completions` using `~/.local/share/agenix-user-secrets/deepseek-api-key` and `--cacert /etc/ssl/certs/ca-certificates.crt` (never `curl -k`, never print key). | Fast (~10–40s). Record the exact returned `model` field (e.g., `deepseek-flash`). |

*(Optional enrichment: `opencode run -m <free-model> ...` may be added as a clearly labeled experimental seat, never as a substitute for a failed core seat.)*

### Step 3 — Round 2 Cross-Examination (`/tmp/<slug>_r2_prompt.txt`)

- Read **every** Round 1 output file completely before synthesizing.
- Write a tight Round 2 brief (~5–8 KB) summarizing: (a) genuine convergence, (b) concrete disagreements/tensions, (c) the discussion leader's own independent Round 1 position, and (d) 3–4 decisive questions to lock consensus or record explicit dissents.
- Re-run all external seats **in parallel** using the same verified commands on `/tmp/<slug>_r2_prompt.txt`.

### Step 4 — Archive Embedded Discussion (`docs/discussions/`)

For repo-local deliberations outside `agent-roundtable` itself (pattern used in `unified-nix-configuration`, `nix-router-optimized`, and `next-gen-code-forge`):

- Create/update `docs/discussions/README.md` (index of rounds).
- Create `docs/discussions/NN-<slug>.md` containing:
  1. **Header metadata:** Status, Date, Baseline commit SHA, Protocol.
  2. **Epistemic caveat:** State explicitly that multi-LLM agreement is model-generated review—useful architectural pressure-testing, not empirical validation or independent human security review.
  3. **Participation record table:** Exact harness/model, byte/size or status, and satisfaction marker per round; explicitly flag any degraded/failed seat (**never simulate**).
  4. **Round 1 voice summaries** (per seat, preserving distinctive critiques).
  5. **Round 2 convergence & Preserved dissents** (never flatten real disagreements into fake unanimity).

### Step 5 — Apply Consensus Edits & Consistency Audit

- Update the target design documents/pages per agreed consensus.
- Run a fast `grep` consistency audit across all edited files for every claim, metric, or term the council agreed to remove or narrow (e.g., unsourced percentages, absolute security claims, renamed concepts) before committing.
- Commit from a clean branch/worktree (see `ORCHESTRATION_GUIDE.md` Section 10), push, and verify any live deployment (e.g., GitHub Pages).
