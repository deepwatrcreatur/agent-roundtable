# agent-roundtable work queue

This orphan branch holds only the beads queue (`.beads/`), not code. Agents
read and write it through `beads-q` from any worktree of the repo:

```sh
beads-q ready --json
beads-q update <id> --claim --actor <you>
beads-q close <id> --reason "<what was done, commit/PR>" --actor <you>
```
