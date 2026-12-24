/**
 * Starts the built server as a real MCP client would and talks to it over stdio.
 * ROUNDTABLE_MCP_COMMAND selects an installed binary; the default is dist/.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const installed = process.env.ROUNDTABLE_MCP_COMMAND;

test("tools/list and roundtable_preflight work over stdio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "roundtable-smoke-"));
  // A PATH holding codex but not agy makes the expected report the same everywhere.
  await writeFile(join(dir, "codex"), "#!/bin/sh\n", { mode: 0o755 });
  await symlink("/bin/sh", join(dir, "sh"));
  const transport = new StdioClientTransport({
    command: installed ?? process.execPath,
    args: installed ? [] : [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    env: { PATH: dir, HOME: dir },
  });
  const client = new Client({ name: "smoke", version: "1" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [
      "roundtable_archive", "roundtable_check_quorum", "roundtable_list",
      "roundtable_preflight", "roundtable_run_round",
    ]);
    const response = await client.callTool({
      name: "roundtable_preflight", arguments: { roster: ["codex", "agy"] },
    });
    const report = JSON.parse((response.content as Array<{ text: string }>)[0].text);
    assert.equal(report.ok, false);
    assert.deepEqual(report.missing, ["agy"]);
    assert.equal(report.seats[0].command, join(dir, "codex"));
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
