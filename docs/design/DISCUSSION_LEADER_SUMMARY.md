# Discussion Leader Summary

If you are leading a real Vaglio / `agent-roundtable` discussion round and you
only read one operational document, start with:

- **`docs/design/ROUNDTABLE_CUE_PROMPT.md`** (copy-paste cue prompts + verified parallel read-only CLI commands)
- **`docs/design/DISCUSSION_LEADER_SUMMARY.md`** (this file)

For full detail, then continue to:

- `AGENTS.md`
- `docs/design/ORCHESTRATION_GUIDE.md`
- `docs/design/rounds/historical-synthesis.md`

*(Local layout note: on this host, `~/Projects/flakes/agent-roundtable` is a **bare** repo; the `main` worktree lives at `~/Projects/worktrees/agent-roundtable/main`.)*

---

## 1. Non-negotiable rule

**Never simulate a missing voice.**

If a round claims to include `Codex`, `Gemini`, `DeepSeek`, `Claude`, or
`Copilot`, that voice must have been obtained from the real tool or API.

If one seat is unavailable:

- say which seat is missing
- say why
- record the round as a degraded roster, not a normal complete quorum

---

## 2. Current practical roster

For recent real rounds in this repo, the practical roster has been:

- `Codex`
- `Gemini`
- `Claude`
- `DeepSeek`
- `Copilot` synthesis / independent position

DeepSeek is **not** a local CLI seat here.
It is normally accessed through the repo's direct HTTP integration or an
equivalent direct API call using the local decrypted key.

Free-model / OpenCode-style seats are **not** part of the mandatory core roster,
but they are still worth remembering as optional enrichment seats when they can
add a useful extra angle at low cost. Use them to enrich a round, not to replace
the main vendor/direct-API quorum.

---

## 3. Where to look first

Before running a new round, read:

1. `AGENTS.md`
2. `docs/design/DISCUSSION_LEADER_SUMMARY.md`
3. `docs/design/ORCHESTRATION_GUIDE.md`
4. `docs/design/rounds/historical-synthesis.md`
5. the most recent relevant round files

---

## 4. DeepSeek recovery recipe that actually worked

This knowledge should not be lost again.

### 4.1 Expected local key path

On this host, the decrypted key was present at:

```bash
/home/deepwatrcreatur/.local/share/agenix-user-secrets/deepseek-api-key
```

Do **not** print the key itself.

### 4.2 Why the first attempt failed

Plain `curl` to `https://api.deepseek.com/v1/chat/completions` initially failed
with:

- `curl: (60) SSL certificate ... unable to get local issuer certificate`

The fix was **not** to disable verification.
The fix was to pass the explicit CA bundle:

```bash
--cacert /etc/ssl/certs/ca-certificates.crt
```

### 4.3 Proven direct API pattern

This pattern worked for recovering the DeepSeek seat:

```bash
python - <<'PY'
import json, pathlib, subprocess

key = pathlib.Path.home() / '.local/share/agenix-user-secrets/deepseek-api-key'
prompt = pathlib.Path('/tmp/round_prompt.txt').read_text()

cmd = [
    'curl', '-sS', '--max-time', '120',
    '--cacert', '/etc/ssl/certs/ca-certificates.crt',
    'https://api.deepseek.com/v1/chat/completions',
    '-H', 'Content-Type: application/json',
    '-H', f'Authorization: Bearer {key.read_text().strip()}',
    '-d', json.dumps({
        'model': 'deepseek-chat',
        'messages': [{'role': 'user', 'content': prompt}],
        'temperature': 0.2
    }),
]

proc = subprocess.run(cmd, capture_output=True, text=True)
print(proc.stdout)
PY
```

Observed result during recovery:

- request succeeded
- DeepSeek responded with model name `deepseek-v4-flash`

That seat is acceptable as a real DeepSeek API voice and should be recorded as
such in the round note.

---

## 5. Real-round workflow

### 5.1 Build one self-contained shared prompt

Write the shared prompt to a temp file, for example:

```bash
/tmp/round104_prompt.txt
```

Every voice should answer the **same** prompt. When reviewing documents or web pages in another repo, pack the distilled plain-text baseline directly into `/tmp/<slug>_r1_prompt.txt` so direct API seats (DeepSeek) and read-only prose CLI seats (`claude -p --tools ""`) review the exact same text in one shot.

### 5.2 Run the voices in parallel (read-only prose mode)

Whichever harness hosts the active conversation contributes its own explicit independent position directly; invoke every *other* available seat concurrently from `/tmp` so no seat mutates the repo:

- `Codex`: `cd /tmp && codex exec --skip-git-repo-check --sandbox read-only - < /tmp/round_prompt.txt > /tmp/codex_round.txt 2> /tmp/codex_round.err` *(allow 240s+ for reasoning models; never pass `--full-auto` or a bare filename as a positional arg)*
- `Claude`: `cd /tmp && claude -p --tools "" < /tmp/round_prompt.txt > /tmp/claude_round.txt 2> /tmp/claude_round.err`
- `GitHub Copilot`: `cd /tmp && copilot -p "$(cat /tmp/round_prompt.txt)" -s --no-ask-user > /tmp/copilot_round.txt 2> /tmp/copilot_round.err` *(when another harness is leading; otherwise Copilot writes its independent voice directly)*
- `Gemini`: `agy -p "$(cat /tmp/round_prompt.txt)" > /tmp/gemini_round.txt 2> /tmp/gemini_round.err` *(when another harness is leading; skip if Antigravity/Gemini is the active leader)*
- `DeepSeek`: repo Elixir action or direct HTTP API with `--cacert /etc/ssl/certs/ca-certificates.crt` above
- optional enrichment seat: a real OpenCode/free-model voice when it is
  available and likely to add value

### 5.3 Save raw artifacts temporarily

Use `/tmp/` for raw outputs while working, e.g.:

- `/tmp/codex_round.txt`
- `/tmp/gemini_round.txt`
- `/tmp/claude_round.txt`
- `/tmp/deepseek_round.json`

### 5.4 Persist only the durable synthesis

For `agent-roundtable` itself, write the durable round note in:

```text
docs/design/rounds/
```

and update `docs/design/rounds/historical-synthesis.md`.

For **embedded discussions inside other repositories** (e.g., `unified-nix-configuration`, `nix-router-optimized`, `next-gen-code-forge`), archive under:

```text
docs/discussions/NN-<slug>.md
docs/discussions/README.md
```

When applying consensus edits to a design document, run a fast `grep` consistency audit across all edited files to ensure zero removed/revised claims survive before committing.

Before declaring the round finished, commit and push the archival update unless
the maintainer explicitly asked you to stop before publication.

### 5.5 Archive from a clean integration worktree

Do **not** treat a dirty visible checkout as the publication surface just because
it is the repo you can see in the file browser.

Default pattern:

- create a clean worktree from `origin/main`
- archive the round there
- push from there
- then refresh a clean local `main` view if the maintainer wants immediate file
  browser visibility

If the visible checkout itself must be cleaned afterward, preserve its dirty
state first and only then repoint it to clean `main`.

---

## 6. Vaglio web app note

The Vaglio VM and Phoenix / LiveView surface may exist and may be partially
working, but do **not** assume the web app is currently the authoritative way to
verify roster readiness.

For now, roster readiness should still be confirmed by:

- checking the actual CLI/API path for each requested voice
- verifying the credential path where relevant
- and capturing the real output before claiming a complete round

Until that changes, the repo documents and direct tool invocations remain the
source of truth for discussion leadership.

---

## 7. What to write in the round note

Each durable round note should say:

- which voices actually ran (exact harness/model and satisfaction marker per round)
- whether any seat was degraded or retried
- the main convergence
- real disagreements that remained (preserved by seat)
- whether a rerun happened
- an explicit **epistemic caveat**: multi-LLM agreement is useful architectural pressure-testing, not empirical validation or independent human security review

Do **not** flatten real disagreement away just to make the round look neat.

---

## 8. One-sentence operating principle

The discussion leader's job is not to make the round look complete; it is to
make the round's **actual roster and evidence trail** explicit and recoverable.

That includes remembering when an experimental free-model seat could enrich the
discussion, and then labeling that seat honestly if it is used.
