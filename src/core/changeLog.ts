/**
 * changeLog.ts — append-only log of file changes in artifacts/.changes.jsonl
 *
 * Format (one JSON object per line):
 *   {"ts":"2026-05-26T12:00:00Z","file":"src/main.py","rel":"src/main.py","event":"changed","artifact":"artifacts/modules/main.json","processed":false}
 *
 * The agent can read this file to understand what changed recently without scanning all artifacts.
 */

import * as fs from "fs";
import * as path from "path";

export interface ChangeEntry {
  ts: string;
  file: string;
  rel: string;
  event: "changed" | "created" | "deleted";
  artifact: string;
  processed: boolean;
}

export function appendChange(
  workspaceRoot: string,
  artifactsDir: string,
  filePath: string,
  event: ChangeEntry["event"]
): void {
  const logPath = getLogPath(workspaceRoot, artifactsDir);
  const rel = path.relative(workspaceRoot, filePath).replace(/\\/g, "/");
  const stem = path.basename(filePath, path.extname(filePath));
  const artifactRel = `${artifactsDir}/modules/${stem}.json`;

  const entry: ChangeEntry = {
    ts: new Date().toISOString(),
    file: filePath.replace(/\\/g, "/"),
    rel,
    event,
    artifact: artifactRel,
    processed: false,
  };

  try {
    fs.appendFileSync(logPath, JSON.stringify(entry) + "\n", "utf-8");
  } catch {
    // Log write failures are non-fatal
  }
}

export function readUnprocessed(
  workspaceRoot: string,
  artifactsDir: string
): ChangeEntry[] {
  const logPath = getLogPath(workspaceRoot, artifactsDir);
  if (!fs.existsSync(logPath)) return [];

  const lines = fs.readFileSync(logPath, "utf-8").split("\n").filter(Boolean);
  const entries: ChangeEntry[] = [];

  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as ChangeEntry;
      if (!entry.processed) {
        entries.push(entry);
      }
    } catch {
      // Skip malformed lines
    }
  }

  return entries;
}

export function markAllProcessed(
  workspaceRoot: string,
  artifactsDir: string
): void {
  const logPath = getLogPath(workspaceRoot, artifactsDir);
  if (!fs.existsSync(logPath)) return;

  const lines = fs.readFileSync(logPath, "utf-8").split("\n").filter(Boolean);
  const updated = lines.map((line) => {
    try {
      const entry = JSON.parse(line) as ChangeEntry;
      entry.processed = true;
      return JSON.stringify(entry);
    } catch {
      return line;
    }
  });

  fs.writeFileSync(logPath, updated.join("\n") + "\n", "utf-8");
}

/**
 * Trim log to last N entries to prevent unbounded growth.
 */
export function trimLog(
  workspaceRoot: string,
  artifactsDir: string,
  maxEntries = 100
): void {
  const logPath = getLogPath(workspaceRoot, artifactsDir);
  if (!fs.existsSync(logPath)) return;

  const lines = fs.readFileSync(logPath, "utf-8").split("\n").filter(Boolean);
  if (lines.length <= maxEntries) return;

  const trimmed = lines.slice(lines.length - maxEntries);
  fs.writeFileSync(logPath, trimmed.join("\n") + "\n", "utf-8");
}

export function getLogPath(workspaceRoot: string, artifactsDir: string): string {
  return path.join(workspaceRoot, artifactsDir, ".changes.jsonl");
}

/**
 * Returns a human-readable summary of recent changes for the agent.
 * Called by cursor rule guidance: "read artifacts/.changes.jsonl for recent changes"
 */
export function recentChangeSummary(
  workspaceRoot: string,
  artifactsDir: string,
  maxEntries = 20
): string {
  const logPath = getLogPath(workspaceRoot, artifactsDir);
  if (!fs.existsSync(logPath)) return "No changes recorded yet.";

  const lines = fs.readFileSync(logPath, "utf-8").split("\n").filter(Boolean);
  const recent = lines.slice(-maxEntries).reverse();

  return recent
    .map((line) => {
      try {
        const e = JSON.parse(line) as ChangeEntry;
        const time = e.ts.replace("T", " ").slice(0, 16);
        return `${time}  ${e.event.padEnd(8)}  ${e.rel}`;
      } catch {
        return line;
      }
    })
    .join("\n");
}
