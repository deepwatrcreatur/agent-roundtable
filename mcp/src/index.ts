#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { roundtablePreflight, roundtableRunRound } from "./runner.js";
import { createRoundtableServer } from "./server.js";

function hydrateDeepSeekKeyFromAgenix(): void {
  if (process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY.trim() !== "") {
    return;
  }
  const candidates = [
    join(homedir(), ".local/share/agenix-user-secrets/deepseek-api-key"),
    "/run/agenix/deepseek-api-key",
  ];
  for (const file of candidates) {
    try {
      const value = readFileSync(file, "utf8").trim();
      if (value) {
        process.env.DEEPSEEK_API_KEY = value;
        return;
      }
    } catch {
      // ignore missing/unreadable secret paths
    }
  }
}

async function main(): Promise<void> {
  hydrateDeepSeekKeyFromAgenix();
  const server = createRoundtableServer({
    preflight: (roster) => roundtablePreflight(roster),
    runRound: (input, hooks) => roundtableRunRound(input, hooks),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[roundtable-mcp] fatal:", err);
  process.exit(1);
});
