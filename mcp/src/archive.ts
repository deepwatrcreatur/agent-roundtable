import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ArchiveDiscussionInput, ArchiveDiscussionResult, ExistingDiscussionEntry,
} from "./types.js";

function discussions(repoPath: string) {
  return join(repoPath, "docs", "discussions");
}

export async function listDiscussions(repoPath: string): Promise<ExistingDiscussionEntry[]> {
  const dir = discussions(repoPath);
  const files = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const entries: ExistingDiscussionEntry[] = [];
  for (const file of files) {
    const filename = file.name;
    const match = /^(\d{2,})-.+\.md$/.exec(filename);
    if (!file.isFile() || !match) continue;
    const path = join(dir, filename);
    const body = await readFile(path, "utf8");
    const title = /^# [ \t]*(.+)$/m.exec(body)?.[1].trim() || filename;
    entries.push({ number: Number(match[1]), filename, path, title });
  }
  return entries.sort((a, b) => a.number - b.number);
}

function render(input: ArchiveDiscussionInput) {
  const sections = [
    "# " + input.title.trim(),
    "- **Date** " + new Date().toISOString().slice(0, 10) + "\n- **Roster** " + input.roster.join(", "),
    "> Model agreement alone provides no empirical validation or independent human review.",
    "## Executive summary", input.summary.trim(),
  ];
  for (const round of input.rounds) {
    sections.push("## Round " + round.roundNumber, "### Brief", round.brief.trim());
    for (const turn of round.turns) {
      sections.push("### " + turn.seat + " (" + turn.status + ")", turn.output.trim() || "_No output._");
      if (turn.error) sections.push("**Error** " + turn.error);
    }
    sections.push("### Synthesis", round.synthesis.trim());
  }
  const bullets = (items: string[] = []) =>
    items.map(item => "- " + item.replaceAll("\n", "\n  ")).join("\n") || "_None recorded._";
  sections.push("## Consensus decisions", bullets(input.decisions),
    "## Preserved dissents", bullets(input.dissents));
  return sections.join("\n\n") + "\n";
}

export async function archiveDiscussion(input: ArchiveDiscussionInput): Promise<ArchiveDiscussionResult> {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(input.slug)) throw new Error("Invalid discussion slug");
  const dir = discussions(input.repoPath);
  await mkdir(dir, { recursive: true });
  const entries = await listDiscussions(input.repoPath);
  const discussionNumber = input.discussionNumber ?? (entries.at(-1)?.number ?? 0) + 1;
  if (!Number.isSafeInteger(discussionNumber) || discussionNumber < 1) {
    throw new Error("Invalid discussion number");
  }
  const label = String(discussionNumber).padStart(2, "0");
  const filename = label + "-" + input.slug + ".md";
  if (entries.some(entry => entry.number === discussionNumber && entry.filename !== filename)) {
    throw new Error("Discussion number already in use");
  }
  const discussionPath = join(dir, filename);
  const readmePath = join(dir, "README.md");
  const readme = await readFile(readmePath, "utf8").catch(error => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  await writeFile(discussionPath, render(input), { flag: input.discussionNumber ? "w" : "wx" });

  const rows = (await listDiscussions(input.repoPath)).map(entry => {
    const title = entry.title.replaceAll("|", "\\|");
    return "| " + String(entry.number).padStart(2, "0") + " | [" + title + "](" + entry.filename + ") |";
  });
  const table = ["| # | Discussion |", "| --- | --- |", ...rows].join("\n");
  const index = /^\| # \| Discussion \|(?:\r?\n\|[^\n]*)*/m;
  const updated = index.test(readme) ? readme.replace(index, () => table)
    : (readme.trimEnd() || "# Discussions") + "\n\n" + table + "\n";
  await writeFile(readmePath, updated);
  return { discussionPath, readmePath, discussionNumber };
}
