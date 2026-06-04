import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

type JsonObject = Record<string, unknown>;

function readJsonFile(filePath: string): JsonObject | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as JsonObject;
    }
  } catch {
    /* invalid json */
  }
  return null;
}

function writeJsonFile(filePath: string, data: JsonObject): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 4) + "\n", "utf-8");
}

function excludeGlob(artifactsDir: string): string {
  const normalized = artifactsDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return `**/${normalized}`;
}

function asExcludeMap(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "boolean") {
      out[k] = v;
    }
  }
  return out;
}

export function isHideArtifactsEnabled(): boolean {
  return vscode.workspace
    .getConfiguration("artifacto")
    .get<boolean>("hideArtifactsInExplorer", true);
}

export function areArtifactsHiddenInExplorer(
  workspaceRoot: string,
  artifactsDir: string
): boolean {
  const settingsPath = path.join(workspaceRoot, ".vscode", "settings.json");
  const settings = readJsonFile(settingsPath);
  if (!settings) {
    return false;
  }
  const glob = excludeGlob(artifactsDir);
  const filesExclude = asExcludeMap(settings["files.exclude"]);
  const searchExclude = asExcludeMap(settings["search.exclude"]);
  const readonlyInclude = asExcludeMap(settings["files.readonlyInclude"]);
  return (
    filesExclude[glob] === true &&
    searchExclude[glob] === true &&
    readonlyInclude[glob] === true
  );
}

/** Merge artifacts exclude into workspace settings — never replace the whole file. */
export function applyArtifactsExplorerExclude(
  workspaceRoot: string,
  artifactsDir: string
): boolean {
  if (!isHideArtifactsEnabled()) {
    return false;
  }

  const settingsPath = path.join(workspaceRoot, ".vscode", "settings.json");
  const settings = readJsonFile(settingsPath) ?? {};
  const glob = excludeGlob(artifactsDir);

  const filesExclude = asExcludeMap(settings["files.exclude"]);
  const searchExclude = asExcludeMap(settings["search.exclude"]);
  const readonlyInclude = asExcludeMap(settings["files.readonlyInclude"]);

  if (
    filesExclude[glob] === true &&
    searchExclude[glob] === true &&
    readonlyInclude[glob] === true
  ) {
    return false;
  }

  filesExclude[glob] = true;
  searchExclude[glob] = true;
  readonlyInclude[glob] = true;
  settings["files.exclude"] = filesExclude;
  settings["search.exclude"] = searchExclude;
  settings["files.readonlyInclude"] = readonlyInclude;

  writeJsonFile(settingsPath, settings);
  return true;
}

export function removeArtifactsExplorerExclude(
  workspaceRoot: string,
  artifactsDir: string
): boolean {
  const settingsPath = path.join(workspaceRoot, ".vscode", "settings.json");
  const settings = readJsonFile(settingsPath);
  if (!settings) {
    return false;
  }

  const glob = excludeGlob(artifactsDir);
  let changed = false;

  for (const key of ["files.exclude", "search.exclude", "files.readonlyInclude"] as const) {
    const map = asExcludeMap(settings[key]);
    if (glob in map) {
      delete map[glob];
      changed = true;
      settings[key] = map;
    }
  }

  if (!changed) {
    return false;
  }

  writeJsonFile(settingsPath, settings);
  return true;
}
