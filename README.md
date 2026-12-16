# agent-roundtable

An autonomous multi-agent discussion system where Claude, Codex, and Gemini (via agy)
take turns researching and debating design questions until they reach consensus —
without requiring a human to copy prompts between rounds.

## Status

**Active pivot to `roundtable-mcp` (TypeScript MCP server).**

The earlier Elixir/Phoenix/LiveView/Jido Vaglio prototype has been archived intact on branch [`archive/elixir-vaglio-prototype`](https://github.com/deepwatrcreatur/agent-roundtable/tree/archive/elixir-vaglio-prototype) (tag `v0-elixir-vaglio-archive`). Active development now focuses on a lean, reusable **MCP server** under [`mcp/`](./mcp/README.md) that works across **`t3code`**, **Claude Code**, **Codex CLI**, **Antigravity (`agy`)**, and **OpenCode** using your existing local CLI subscriptions—with a Rust rewrite optional once the tool contract stabilizes.

Work items are tracked via `beads-q` on the orphan `beads-queue` branch (`beads-q ready`).

If you are leading a real discussion round—or want a copy-pasteable cue prompt to launch one in *any* repository—start with:

- [`mcp/README.md`](./mcp/README.md) (`roundtable-mcp` build, 5 MCP tools, and copy-paste configs for `t3code`, Claude Code, Codex, `agy`, and OpenCode)
- [`docs/design/ROUNDTABLE_CUE_PROMPT.md`](./docs/design/ROUNDTABLE_CUE_PROMPT.md) (copy-paste cue prompts + one-screen verified CLI runbook)
- [`docs/design/DISCUSSION_LEADER_SUMMARY.md`](./docs/design/DISCUSSION_LEADER_SUMMARY.md)
- [`docs/design/ORCHESTRATION_GUIDE.md`](./docs/design/ORCHESTRATION_GUIDE.md)

## What This Is

A thin orchestrator that wraps the existing blackboard discussion format
(`ACTIVE_DISCUSSION.md`) and drives it forward automatically:

1. An IC agent (Claude) opens a discussion with a BRIEF and an initial set
   of questions.
2. The orchestrator invokes each participant agent in sequence, passing the
   current discussion file as context.
3. Each agent appends a signed position and updates their satisfaction status.
4. The orchestrator detects when all agents are satisfied and closes the round,
   or opens another if questions remain.
5. The IC produces a DECISION document.

No human is needed between rounds.

## Prior Art

Before building, we surveyed:

- [claude_code_bridge](https://github.com/bfly123/claude_code_bridge) — daemon-based
  real-time multi-AI collaboration (Claude + Codex + Gemini), persistent context, tmux panes
- [Claude-Code-Workflow](https://github.com/catlog22/Claude-Code-Workflow) — JSON-driven
  cadence-team orchestration, event-driven beat model, message bus
- [AutoGen GroupChat / SelectorGroupChat](https://microsoft.github.io/autogen/) — FSM-based
  speaker selection, termination conditions, Python framework
- [Multi-Agent Debate (MAD)](https://github.com/Skytliang/Multi-Agents-Debate) — structured
  debate rounds, consensus detection for factuality improvements
- [AgentsMesh](https://agentsmesh.ai) — AI Agent Workforce Platform, channels and pod bindings

## Difference From Prior Art

All of the above are either:
- Real-time collaborative coding tools (not structured deliberation), or
- Python frameworks requiring LLM API calls (not CLI agent invocation), or
- Academic debate for factuality (not design consensus with satisfaction protocol)

This project targets a specific gap: **autonomous structured deliberation using
the existing CLI agents a developer already has installed**, with a proven
discussion format (blackboard + satisfaction protocol) and a minimal orchestrator
that introduces no new runtime dependencies beyond shell and the agent CLIs.

## The Blackboard Format

Defined in [nix-agent-guides](https://github.com/deepwatrcreatur/nix-agent-guides)
`guides/agentic-orchestration/`. The satisfaction protocol (each agent marks
`[satisfied]`, `[satisfied-conditional]`, or `[needs more evidence]` per question)
is the termination signal the orchestrator reads.

## Contributing

The architecture is determined by the agents in `docs/design/`. Human review
happens at the decision stage, not between rounds.

## Standalone Vaglio deployment

This repo now contains a **standalone** Nix flake and NixOS modules so users do
not need to fork `unified-nix-configuration` just to run Vaglio.

### Quick start: generic LXC-style profile

From this repository root:

```bash
sudo nixos-rebuild switch --flake .#vaglio
```

Before any live deploy on a shared `vaglio` host, run the read-only preflight:

```bash
./scripts/vaglio-readonly-preflight.sh
nix run .#vaglio-readonly-preflight
```

If another agent is already rebuilding or restarting services on the same CT,
stop and hand off. Parallel branch work is fine; overlapping live deploy actions
against the same host are not.

After a live deploy, run the smoke check:

```bash
./scripts/vaglio-post-deploy-smoke.sh
nix run .#vaglio-post-deploy-smoke
```

That smoke check now validates the public `forgejo`, `kubernetes`, and
`nixpkgs` demo surfaces, not just one sample route. It treats the local
container endpoint as authoritative and uses the router/public hostname probe as
best-effort.

Helper script notes live in:

```bash
./scripts/README.md
```

That profile gives you:

- the Phoenix / LiveView web service on port `4000`
- the `roundtable` CLI
- a local maintainer toolchain for CLI/TUI-style workflows:
  `git`, `gh`, `dolt`, `jj`, and `tmux`
- no dependency on private homelab inventory or aspects

### What it does **not** require

- `unified-nix-configuration`
- your homelab inventory
- agenix
- Authentik / OIDC

### Standalone installer ISO

If you want an installer image from this repo directly, build:

```bash
nix build .#nixosConfigurations.vaglio-installer.config.system.build.isoImage
```

That gives you a minimal NixOS installer ISO with:

- SSH enabled
- your existing public SSH key authorized for the `nixos` user
- `git`, `curl`, `wget`, and `vim`
- no dependency on `unified-nix-configuration`

The ISO is only an install/bootstrap environment. The actual Vaglio service
configuration still lives in this flake's modules and profiles.

If you do not provide a `SECRET_KEY_BASE`, the standalone module will generate
one in its state directory automatically on first start.

### Optional credentials

The standalone service can run with no model credentials at all, but GitHub and
multi-model features become available if you set any of these module options:

- `services.roundtable.githubTokenFile`
- `services.roundtable.anthropicApiKeyFile`
- `services.roundtable.openaiApiKeyFile`
- `services.roundtable.geminiApiKeyFile`
- `services.roundtable.deepseekApiKeyFile`

These should point at **local or encrypted secret files**, not checked-in raw
credentials. For example:

```nix
services.roundtable = {
  githubTokenFile = "/var/lib/roundtable-secrets/github-token";
  geminiApiKeyFile = "/var/lib/roundtable-secrets/gemini-api-key";
  deepseekApiKeyFile = "/var/lib/roundtable-secrets/deepseek-api-key";
};
```

Do not commit plaintext secrets to this repository, even if the service itself
is public.

### Reusing the module in your own flake

You can also import the service/profile modules directly:

- `nixosModules.roundtable`
- `nixosModules.vaglio-base`
- `nixosModules.vaglio-lxc`
- `nixosModules.vaglio-installer-iso`

The current focus is the **Elixir app** and a **CLI/TUI-capable environment**.
The richer OpenCode/dmux TUI remains a later work item, but the standalone
profile already ships the local tools that workflow depends on.
