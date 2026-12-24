import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { ExecFn, ExecOptions, ExecSeatCommand, HttpSeatCommand } from "../src/adapters.ts";
import type { RunRoundInput, SeatId } from "../src/types.ts";

// Sources import "./x.js" (what tsc emits); plain `node --test` strips types but
// does not map .js back to .ts, so do that for our own src files.
const SRC = new URL("../src/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("./") && context.parentURL?.startsWith(SRC)) {
      return nextResolve(specifier.replace(/\.js$/, ".ts"), context);
    }
    return nextResolve(specifier, context);
  },
});

const { buildSeatCommand, DEEPSEEK_API_URL, MAX_ARG_BYTES, SEAT_ADAPTERS } = await import("../src/adapters.ts");
const { execProcess, roundtablePreflight, roundtableRunRound } = await import("../src/runner.ts");

const ALL_SEATS: SeatId[] = ["codex", "claude", "copilot", "agy", "deepseek", "opencode"];
const ENV = { PATH: process.env.PATH, DEEPSEEK_API_KEY: "test-key" };

let repoPath: string;
before(async () => {
  repoPath = await mkdtemp(join(tmpdir(), "roundtable-runner-"));
});
after(() => rm(repoPath, { recursive: true, force: true }));

function round(overrides: Partial<RunRoundInput> = {}): RunRoundInput {
  return {
    repoPath,
    brief: "Should we ship?",
    roundNumber: 1,
    roster: ["codex", "claude"],
    saveTranscripts: false,
    ...overrides,
  };
}

const ok = (stdout: string) => ({ stdout, stderr: "", exitCode: 0 });

/** Fake `command -v` lookup that finds everything except `absent`. */
function lookup(...absent: string[]): ExecFn {
  return async (_command, args) => {
    const binary = args.at(-1)!;
    return absent.includes(binary)
      ? { stdout: "", stderr: "", exitCode: 127 }
      : ok(`/bin/${binary}\n`);
  };
}

function deepseekReply(content: string): typeof fetch {
  return async () => Response.json({ choices: [{ message: { content } }] });
}

const noFetch: typeof fetch = async () => {
  throw new Error("unexpected fetch");
};

describe("roundtablePreflight", () => {
  test("is ok when every requested seat is available", async () => {
    const report = await roundtablePreflight(ALL_SEATS, { exec: lookup(), env: ENV });
    assert.equal(report.ok, true);
    assert.deepEqual(report.requested, ALL_SEATS);
    assert.deepEqual(report.missing, []);
    assert.equal(report.seats.find((s) => s.seat === "codex")?.command, "/bin/codex");
  });

  test("fails and names the seat when one is missing", async () => {
    const report = await roundtablePreflight(ALL_SEATS, { exec: lookup("agy"), env: ENV });
    assert.equal(report.ok, false);
    assert.deepEqual(report.missing, ["agy"]);
    assert.equal(report.seats.length, ALL_SEATS.length);
    assert.match(report.seats.find((s) => s.seat === "agy")!.reason!, /agy not found on PATH/);
  });

  test("deepseek needs DEEPSEEK_API_KEY, not a binary", async () => {
    const exec: ExecFn = async () => assert.fail("should not look up a binary");
    const without = await roundtablePreflight(["deepseek"], { exec, env: {} });
    assert.equal(without.ok, false);
    assert.match(without.seats[0].reason!, /DEEPSEEK_API_KEY/);

    const withKey = await roundtablePreflight(["deepseek"], { exec, env: ENV });
    assert.equal(withKey.ok, true);
    assert.doesNotMatch(JSON.stringify(withKey), /test-key/);
  });

  test("deepseek over dsh needs the dsh binary instead", async () => {
    const env = { ROUNDTABLE_DEEPSEEK_TRANSPORT: "dsh" };
    assert.equal((await roundtablePreflight(["deepseek"], { exec: lookup(), env })).ok, true);
    assert.equal((await roundtablePreflight(["deepseek"], { exec: lookup("dsh"), env })).ok, false);
  });

  test("an empty roster is not ok", async () => {
    assert.equal((await roundtablePreflight([], { exec: lookup(), env: ENV })).ok, false);
  });

  test("the default exec really searches the given PATH", async () => {
    const report = await roundtablePreflight(["codex"], {
      env: { PATH: `${repoPath}:/bin` },
      exec: (command, args, options) =>
        execProcess(command === "sh" ? "/bin/sh" : command, args, options),
    });
    assert.equal(report.ok, false);
  });
});

describe("buildSeatCommand", () => {
  const build = (seat: SeatId, opts = {}) =>
    buildSeatCommand(seat, "PROMPT", "/repo", { env: ENV, ...opts });
  const exec = (seat: SeatId, opts = {}) => build(seat, opts) as ExecSeatCommand;

  test("has an adapter for every seat", () => {
    assert.deepEqual(Object.keys(SEAT_ADAPTERS).sort(), [...ALL_SEATS].sort());
  });

  test("codex runs in the read-only sandbox with the prompt on stdin", () => {
    const command = exec("codex");
    assert.deepEqual(command.args, [
      "exec", "--skip-git-repo-check", "--sandbox", "read-only", "-",
    ]);
    assert.equal(command.stdin, "PROMPT");
    assert.equal(command.cwd, "/repo");
  });

  test("claude runs in plan mode with no tools", () => {
    const command = exec("claude");
    assert.deepEqual(command.args, ["-p", "--permission-mode", "plan", "--tools", ""]);
    assert.equal(command.stdin, "PROMPT");
  });

  test("copilot denies write and shell, with the prompt on stdin", () => {
    const args = exec("copilot").args.join(" ");
    assert.match(args, /--silent/);
    assert.doesNotMatch(args, /-p|PROMPT/);
    assert.equal(exec("copilot").stdin, "PROMPT");
    assert.match(args, /--deny-tool write --deny-tool shell/);
    assert.doesNotMatch(args, /--allow/);
  });

  test("agy runs in sandboxed plan mode", () => {
    assert.deepEqual(exec("agy").args, ["--mode", "plan", "--sandbox", "-p", "PROMPT"]);
  });

  test("opencode denies edit and bash, and honours the model override", () => {
    const command = exec("opencode");
    assert.deepEqual(command.args, [
      "run", "-m", "opencode/deepseek-v4.1-flash-free",
    ]);
    assert.equal(command.stdin, "PROMPT");
    assert.deepEqual(JSON.parse(command.env!.OPENCODE_PERMISSION), { edit: "deny", bash: "deny" });
    assert.equal(exec("opencode", { opencodeModel: "x/y" }).args[2], "x/y");
  });

  test("deepseek defaults to HTTP and uses dsh only when configured", () => {
    const http = build("deepseek") as HttpSeatCommand;
    assert.equal(http.kind, "http");
    assert.equal(http.url, DEEPSEEK_API_URL);
    assert.equal(http.headers.authorization, "Bearer test-key");
    assert.equal(JSON.parse(http.body).model, "deepseek-chat");
    assert.throws(() => build("deepseek", { env: {} }), /DEEPSEEK_API_KEY/);

    const dsh = exec("deepseek", { deepseekTransport: "dsh" });
    assert.deepEqual([dsh.command, ...dsh.args], ["dsh", "--profile", "headless", "PROMPT"]);
  });
});

describe("roundtableRunRound", () => {
  test("starts every seat before any seat finishes", async () => {
    let started = 0;
    let release!: () => void;
    const allStarted = new Promise<void>((resolve) => (release = resolve));
    // Each seat blocks until all have started, so serial execution would hang.
    const arrive = async () => {
      if (++started === ALL_SEATS.length) release();
      await allStarted;
    };
    const result = await roundtableRunRound(round({ roster: ALL_SEATS }), {
      env: ENV,
      exec: async (command) => {
        await arrive();
        return ok(`from ${command}`);
      },
      fetch: async (...args) => {
        await arrive();
        return deepseekReply("from deepseek")(...args);
      },
    });
    assert.equal(result.degraded, false);
    assert.deepEqual(result.turns.map((t) => t.seat), ALL_SEATS);
    assert.deepEqual(result.turns.map((t) => t.output), ALL_SEATS.map((s) => `from ${s}`));
  });

  test("gives every seat the same prompt with brief and prior synthesis", async () => {
    const prompts: string[] = [];
    await roundtableRunRound(
      round({ roster: ["codex", "agy"], priorSynthesis: "We leaned yes." }),
      {
        env: ENV,
        exec: async (_command, args, options) => {
          prompts.push(options?.stdin || args.at(-1)!);
          return ok("fine");
        },
      },
    );
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0], prompts[1]);
    assert.match(prompts[0], /Should we ship\?/);
    assert.match(prompts[0], /We leaned yes\./);
    assert.match(prompts[0], /\[satisfied\]/);
  });

  test("marks the round degraded when seats fail, keeping the others", async () => {
    const result = await roundtableRunRound(
      round({ roster: ["codex", "claude", "agy", "copilot", "deepseek"] }),
      {
        env: ENV,
        fetch: async () => new Response("bad key", { status: 401 }),
        exec: async (command) => {
          if (command === "claude") return { stdout: "", stderr: "boom", exitCode: 2 };
          if (command === "agy") throw new Error("spawn agy ENOENT");
          if (command === "copilot") return ok("  \n");
          return ok("[satisfied]");
        },
      },
    );
    const [codex, claude, agy, copilot, deepseek] = result.turns;
    assert.equal(result.degraded, true);
    assert.deepEqual(result.missingOrFailedSeats, ["claude", "agy", "copilot", "deepseek"]);
    assert.equal(codex.status, "ok");
    assert.equal(claude.exitCode, 2);
    assert.equal(claude.stderr, "boom");
    assert.match(agy.error!, /ENOENT/);
    assert.match(copilot.error!, /no output/);
    assert.match(deepseek.error!, /HTTP 401/);
    assert.doesNotMatch(JSON.stringify(result), /test-key/);
  });

  test("reports timeouts for exec and HTTP seats, keeping partial output", async () => {
    const seen: ExecOptions[] = [];
    const result = await roundtableRunRound(
      round({ roster: ["codex", "deepseek"], timeoutMs: 30 }),
      {
        env: ENV,
        exec: async (_command, _args, options) => {
          seen.push(options!);
          return { stdout: "partial", stderr: "", exitCode: null, timedOut: true };
        },
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      },
    );
    assert.equal(seen[0].timeoutMs, 30);
    assert.deepEqual(result.turns.map((t) => t.status), ["timeout", "timeout"]);
    assert.equal(result.turns[0].output, "partial");
    assert.deepEqual(result.missingOrFailedSeats, ["codex", "deepseek"]);
  });

  test("defaults the timeout to 180 seconds", async () => {
    let timeoutMs: number | undefined;
    await roundtableRunRound(round({ roster: ["codex"] }), {
      env: ENV,
      exec: async (_command, _args, options) => {
        timeoutMs = options?.timeoutMs;
        return ok("x");
      },
    });
    assert.equal(timeoutMs, 180_000);
  });

  test("hands a brief over the argv limit to every exec seat intact", async () => {
    const roster: SeatId[] = ["codex", "claude", "copilot", "agy", "opencode"];
    const brief = "é".repeat(MAX_ARG_BYTES / 2 + 1);
    let handoff: string | undefined;
    const result = await roundtableRunRound(round({ roster, brief }), {
      env: ENV,
      exec: async (command, args, options) => {
        for (const arg of args) assert.ok(Buffer.byteLength(arg) <= MAX_ARG_BYTES);
        let prompt = options!.stdin;
        if (command === "agy") {
          handoff = args[args.indexOf("--add-dir") + 1];
          assert.ok(!handoff.startsWith(repoPath));
          prompt = await readFile(args.at(-1)!.match(/file (\S+)/)![1], "utf8");
        }
        assert.ok(prompt!.includes(brief), command);
        return ok("fine");
      },
    });
    assert.equal(result.degraded, false, JSON.stringify(result.turns));
    assert.equal(existsSync(handoff!), false);
  });

  test("reports each seat as it finishes, including failures", async () => {
    const done: string[] = [];
    await roundtableRunRound(round(), {
      env: ENV,
      exec: async (command) => {
        if (command === "claude") throw new Error("nope");
        return ok("x");
      },
      onSeatDone: (turn) => done.push(`${turn.seat}:${turn.status}`),
    });
    assert.deepEqual(done.sort(), ["claude:error", "codex:ok"]);
  });

  test("saves transcripts outside the repository by default", async () => {
    const result = await roundtableRunRound(round({ saveTranscripts: undefined }), {
      env: ENV,
      exec: async () => ok("x"),
    });
    const dirs = result.turns.map((t) => dirname(t.transcriptPath!));
    try {
      assert.equal(dirs[0], dirs[1]);
      assert.equal(dirname(dirs[0]), tmpdir());
      assert.equal((await stat(dirs[0])).mode & 0o777, 0o700);
      assert.equal(existsSync(join(repoPath, ".roundtable-runs")), false);
    } finally {
      await rm(dirs[0], { recursive: true, force: true });
    }
  });

  test("saves raw transcripts under transcriptDir but returns cleaned output", async () => {
    const raw = "\u001b[32m[satisfied]\u001b[0m\n\n";
    const result = await roundtableRunRound(round({ saveTranscripts: true, transcriptDir: "runs" }), {
      env: ENV,
      fetch: noFetch,
      exec: async (command) =>
        command === "codex" ? ok(raw) : { stdout: "half", stderr: "boom", exitCode: 1 },
    });
    const [codex, claude] = result.turns;
    assert.equal(codex.output, "[satisfied]");
    assert.equal(
      codex.transcriptPath,
      join(repoPath, "runs", result.roundId, "codex.md"),
    );
    assert.equal(await readFile(codex.transcriptPath!, "utf8"), raw);
    assert.match(await readFile(claude.transcriptPath!, "utf8"), /^half[^]*error: claude exited with code 1[^]*boom/);
  });

  test("writes nothing when saveTranscripts is false", async () => {
    const result = await roundtableRunRound(round({ transcriptDir: "runs" }), { env: ENV, exec: async () => ok("x") });
    assert.equal(result.turns[0].transcriptPath, undefined);
    assert.equal(existsSync(join(repoPath, "runs", result.roundId)), false);
  });

  test("keeps the turn when the transcript cannot be written", async () => {
    const result = await roundtableRunRound(
      round({ saveTranscripts: true, transcriptDir: "/dev/null" }),
      { env: ENV, exec: async () => ok("still here") },
    );
    assert.equal(result.degraded, false);
    assert.equal(result.turns[0].output, "still here");
    assert.match(result.turns[0].error!, /Transcript not saved/);
  });

  test("rejects an empty roster", async () => {
    await assert.rejects(roundtableRunRound(round({ roster: [] })), /at least one seat/);
  });
});

describe("execProcess", () => {
  const node = (script: string, options: ExecOptions = {}) =>
    execProcess(process.execPath, ["-e", script], { env: process.env, ...options });

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  test("pipes stdin and captures both streams and the exit code", async () => {
    const result = await node(
      "process.stdin.pipe(process.stdout); console.error('err'); process.exitCode = 3",
      { stdin: "héllo" },
    );
    assert.equal(result.stdout, "héllo");
    assert.equal(result.stderr, "err\n");
    assert.equal(result.exitCode, 3);
    assert.equal(result.timedOut, false);
  });

  test("rejects when the binary does not exist", async () => {
    await assert.rejects(execProcess("no-such-binary-xyz", []), { code: "ENOENT" });
  });

  test("a timeout kills the child and its descendants, even if SIGTERM is ignored", async () => {
    const script = `
      const { spawn } = require("node:child_process");
      process.on("SIGTERM", () => {});
      const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
      console.log(process.pid + " " + helper.pid);
      setInterval(() => {}, 1000);`;
    const result = await node(script, { timeoutMs: 1_000 });
    assert.equal(result.timedOut, true);
    const pids = result.stdout.trim().split(" ").map(Number);
    assert.equal(pids.length, 2);
    for (let i = 0; i < 40 && pids.some(isAlive); i++) await sleep(50);
    assert.deepEqual(pids.filter(isAlive), []);
  });
});
