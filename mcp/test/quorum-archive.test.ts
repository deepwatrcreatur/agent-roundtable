import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { checkQuorum, parseSatisfactionMarkers } from "../src/quorum.ts";
import { archiveDiscussion, listDiscussions } from "../src/archive.ts";
import type { ArchiveDiscussionInput, RunRoundResult } from "../src/types.ts";

// Native Node runs the sources directly. Resolve the server's emitted JS imports to TS.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === new URL("../src/server.ts", import.meta.url).href &&
        specifier.startsWith("./")) specifier = specifier.replace(/\.js$/, ".ts");
    return next(specifier, context);
  },
});
const { createRoundtableServer } = await import("../src/server.ts");
hooks.deregister();

const round: RunRoundResult = {
  roundId: "r1", roundNumber: 1, repoPath: ".", startedAt: "", completedAt: "",
  degraded: false, missingOrFailedSeats: [],
  turns: [{ seat: "codex", status: "ok", exitCode: 0, durationMs: 1, output: "[satisfied]" }],
};

test("markers preserve detail, order and original spelling", () => {
  const markers = parseSatisfactionMarkers(
    "**[SATISFIED]** `[No Objection]` [Satisfied-Conditional: Keep API ] [needs more evidence: Tests]",
  );
  assert.deepEqual(markers.map(m => m.kind), [
    "satisfied", "no-objection", "satisfied-conditional", "needs-more-evidence",
  ]);
  assert.equal(markers[0].raw, "[SATISFIED]");
  assert.equal(markers[2].detail, "Keep API");
  assert.equal(markers[3].detail, "Tests");
  assert.deepEqual(parseSatisfactionMarkers("unmarked [satisfied-conditional: ]"), []);
});

test("degradation, absent seats, failed turns and missing markers prevent closure", () => {
  assert.equal(checkQuorum(round).canClose, true);
  assert.equal(checkQuorum({ ...round, degraded: true }).canClose, false);
  assert.equal(checkQuorum({ ...round, turns: [] }).canClose, false);
  assert.equal(checkQuorum({ ...round, missingOrFailedSeats: ["agy"] }).canClose, false);
  for (const status of ["ok", "error", "timeout"] as const) {
    const output = status === "ok" ? "no marker" : "[satisfied]";
    const report = checkQuorum({ ...round, turns: [{ ...round.turns[0], status, output }] });
    assert.equal(report.canClose, false);
    assert.deepEqual(report.missingMarkerSeats, ["codex"]);
    assert.equal(report.seats[0].effectiveStatus, "missing");
  }
});

test("evidence requests override conditions and approval", () => {
  const turn = { ...round.turns[0], output: "[satisfied-conditional: document it] [satisfied]" };
  const conditional = checkQuorum({ ...round, turns: [turn] });
  assert.equal(conditional.seats[0].effectiveStatus, "satisfied-conditional");
  assert.deepEqual(conditional.conditions, [{ seat: "codex", condition: "document it" }]);
  turn.output += " [needs more evidence: latency]";
  const report = checkQuorum({ ...round, turns: [turn] });
  assert.equal(report.canClose, false);
  assert.deepEqual(report.blockingSeats, ["codex"]);
  assert.equal(report.seats[0].effectiveStatus, "needs-more-evidence");
});

test("archive creates, revises and lists numbered discussions", async t => {
  const repoPath = await mkdtemp(join(tmpdir(), "roundtable-"));
  t.after(() => rm(repoPath, { recursive: true, force: true }));
  assert.deepEqual(await listDiscussions(repoPath), []);
  const input: ArchiveDiscussionInput = {
    repoPath, slug: "design", title: "Design", summary: "Overview", roster: ["codex"],
    rounds: [{ roundNumber: 1, brief: "Review", turns: round.turns, synthesis: "Agreed" }],
    decisions: ["Ship"], dissents: ["Wait"],
  };
  const first = await archiveDiscussion(input);
  const body = await readFile(first.discussionPath, "utf8");
  for (const text of ["codex", "Overview", "Review", "[satisfied]", "Agreed", "Ship", "Wait"]) {
    assert.ok(body.includes(text));
  }
  await archiveDiscussion({ ...input, slug: "next" });
  await archiveDiscussion({ ...input, discussionNumber: 1, title: "Revised" });
  const index = await readFile(first.readmePath, "utf8");
  assert.equal(index.match(/01-design.md/g)?.length, 1);
  assert.ok(index.includes("[Revised](01-design.md)"));
  assert.ok(index.includes("02-next.md"));
  assert.deepEqual((await listDiscussions(repoPath)).map(e => [e.number, e.title]),
    [[1, "Revised"], [2, "Design"]]);
  await assert.rejects(archiveDiscussion({ ...input, slug: "../bad" }));
});

test("MCP server exposes five tools and checks injected round results", async t => {
  const server = createRoundtableServer({
    preflight: async requested => ({ ok: true, requested, missing: [], seats: [] }),
    runRound: async () => round,
  });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a);
  await client.connect(b);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
    ["archive", "check_quorum", "list", "preflight", "run_round"].map(s => "roundtable_" + s));
  const response = await client.callTool({
    name: "roundtable_run_round",
    arguments: { repoPath: ".", brief: "Review", roster: ["codex"], roundNumber: 1 },
  });
  assert.deepEqual(JSON.parse(response.content[0].text), { round, quorum: checkQuorum(round) });
});

test("run_round sends rising progress heartbeats, only to clients that ask", async () => {
  const server = createRoundtableServer({
    heartbeatMs: 10,
    preflight: async () => assert.fail("not called"),
    runRound: async (_input, { onSeatDone }) => {
      await new Promise(resolve => setTimeout(resolve, 60));
      onSeatDone(round.turns[0]);
      return round;
    },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  let notifications = 0;
  client.fallbackNotificationHandler = async () => { notifications++; };
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const request = {
    name: "roundtable_run_round",
    arguments: { repoPath: ".", brief: "b", roundNumber: 1, roster: ["codex"] },
  };

  const seen: Array<{ progress: number; message?: string }> = [];
  // The 40 ms request timeout only survives a 60 ms round because beats reset it.
  await client.callTool(request, undefined, {
    onprogress: p => { seen.push(p); }, timeout: 40, resetTimeoutOnProgress: true,
  });
  assert.ok(seen.length >= 3, `only ${seen.length} notifications`);
  assert.deepEqual(seen.map(p => p.progress), seen.map((_, i) => i + 1));
  assert.match(seen[0].message!, /0\/1 seats done.*waiting on codex/);
  assert.match(seen.at(-1)!.message!, /1\/1 seats done/);

  await client.callTool(request);
  assert.equal(notifications, 0);
  await client.close();
});
