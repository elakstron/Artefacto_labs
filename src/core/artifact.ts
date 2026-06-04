import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

export interface ArtifactContracts {
  input: string;
  output: string;
  side_effects: string;
}

export interface ChangelogEntry {
  date: string;
  change: string;
  why: string;
  next: string;
}

export interface Artifact {
  _readonly?: boolean;
  _managed_by?: string;
  module: string;
  file: string;
  purpose: string;
  entry_function: string;
  entry_flows: string[];       // data-flow paths: ["UI → jobs.py → pack_writer.py"]
  public_api: string[];
  dependencies: string[];
  prompt_locations: string[];  // LLM prompt vars: ["system_text @ line 42", "instructions @ line 88"]
  token_controls: string[];    // token-limit vars: ["max_tokens = 4096 @ line 15"]
  contracts: ArtifactContracts;
  notes: string;
  why: Record<string, string>;
  dont_touch: string[];
  known_risks: string[];
  changelog: ChangelogEntry[];
  generated_from_commit: string;
  file_hash: string;
  file_mtime?: number;
  file_size?: number;
  file_birthtime?: number;
  generated_at: string;
  stale: boolean;
  stale_reason?: string;
}

export type ArtifactStatus = "fresh" | "stale" | "missing" | "orphaned";

export interface ModuleInfo {
  moduleName: string;
  sourceFile: string;
  artifactFile: string;
  status: ArtifactStatus;
  artifact: Artifact | null;
}

export function getFileHash(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** Fast metadata check — no file read, just stat(). Returns true if mtime, size, or birthtime changed. */
export function isMetadataChanged(artifact: Artifact, sourceFile: string): boolean {
  try {
    const stat = fs.statSync(sourceFile);
    const mtime = stat.mtimeMs;
    const size = stat.size;
    const birthtime = stat.birthtimeMs ?? stat.ctimeMs;

    if (
      artifact.file_mtime !== undefined &&
      artifact.file_size !== undefined &&
      Math.abs(artifact.file_mtime - mtime) < 1000 &&
      artifact.file_size === size
    ) {
      // mtime and size match — file not changed
      return false;
    }

    return true;
  } catch {
    return true;
  }
}

/** Detect if file was replaced (birthtime changed) vs just edited (only mtime changed). */
export function detectChangeKind(
  artifact: Artifact,
  sourceFile: string
): "replaced" | "edited" | "unchanged" {
  try {
    const stat = fs.statSync(sourceFile);
    const birthtime = stat.birthtimeMs ?? stat.ctimeMs;

    if (
      artifact.file_birthtime !== undefined &&
      Math.abs(artifact.file_birthtime - birthtime) > 2000
    ) {
      return "replaced"; // birthtime shifted — file was swapped out
    }
    if (isMetadataChanged(artifact, sourceFile)) {
      return "edited";
    }
    return "unchanged";
  } catch {
    return "edited";
  }
}

export function getFileMeta(filePath: string): { mtime: number; size: number; birthtime: number } | null {
  try {
    const stat = fs.statSync(filePath);
    return {
      mtime: stat.mtimeMs,
      size: stat.size,
      birthtime: stat.birthtimeMs ?? stat.ctimeMs, // ctimeMs as fallback on Linux
    };
  } catch {
    return null;
  }
}

export function moduleNameFromPath(filePath: string): string {
  const stem = path.basename(filePath, path.extname(filePath));
  return stem
    .split(/[_\-\s]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

export function loadArtifact(artifactPath: string): Artifact | null {
  if (!fs.existsSync(artifactPath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(artifactPath, "utf-8");
    return JSON.parse(raw) as Artifact;
  } catch {
    return null;
  }
}

export function saveArtifact(artifactPath: string, artifact: Artifact): void {
  const dir = path.dirname(artifactPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  // Refresh metadata from source file before saving
  if (artifact.file) {
    const sourceFile = artifact.file.startsWith("/") || artifact.file.match(/^[A-Z]:\\/)
      ? artifact.file
      : path.join(path.dirname(path.dirname(artifactPath)), artifact.file);
    const meta = getFileMeta(sourceFile);
    if (meta) {
      artifact.file_mtime = meta.mtime;
      artifact.file_size = meta.size;
      artifact.file_birthtime = meta.birthtime;
    }
  }
  fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2), "utf-8");
}

export function createSkeletonArtifact(
  sourceFile: string,
  workspaceRoot: string,
  commit = ""
): Artifact {
  const relativePath = path
    .relative(workspaceRoot, sourceFile)
    .replace(/\\/g, "/");
  const moduleName = moduleNameFromPath(sourceFile);
  const fileHash = getFileHash(sourceFile);
  const meta = getFileMeta(sourceFile);

  return {
    _readonly: true,
    _managed_by: "artifacto-plugin",
    module: moduleName,
    file: relativePath,
    purpose: `<!-- Describe what ${moduleName} does -->`,
    entry_function: "<!-- main_function(param: Type) -> ReturnType -->",
    entry_flows: [],
    public_api: ["<!-- list public functions/methods here -->"],
    dependencies: ["<!-- list module dependencies here -->"],
    prompt_locations: [],
    token_controls: [],
    contracts: {
      input: "<!-- expected input -->",
      output: "<!-- returned output -->",
      side_effects: "<!-- none -->",
    },
    notes: "<!-- non-obvious behavior, constraints, gotchas -->",
    why: {},
    dont_touch: [],
    known_risks: [],
    changelog: [],
    generated_from_commit: commit,
    file_hash: fileHash,
    file_mtime: meta?.mtime,
    file_size: meta?.size,
    file_birthtime: meta?.birthtime,
    generated_at: new Date().toISOString(),
    stale: false,
  };
}

export function checkIfStale(
  artifact: Artifact,
  sourceFile: string
): { stale: boolean; reason?: string } {
  if (!fs.existsSync(sourceFile)) {
    return { stale: true, reason: "source file not found" };
  }

  // Fast path: check mtime + size first (no file read)
  if (!isMetadataChanged(artifact, sourceFile)) {
    return { stale: false };
  }

  // Metadata changed — verify with hash (reads file content)
  const currentHash = getFileHash(sourceFile);
  if (currentHash !== artifact.file_hash) {
    return { stale: true, reason: "file content changed" };
  }

  // Hash matches despite metadata change (e.g. touch command) — update metadata silently
  return { stale: false };
}

/**
 * Build a unique artifact filename from the source file's relative path.
 * e.g.  app/Http/Controllers/UserController.php  →  app--Http--Controllers--UserController.json
 * This prevents stem collisions (Edit.vue vs Edit.php, Index.vue vs Index.ts etc.)
 */
export function artifactKey(sourceFile: string, workspaceRoot: string): string {
  const rel = path.relative(workspaceRoot, sourceFile).replace(/\\/g, "/");
  const noExt = rel.replace(/\.[^./]+$/, ""); // strip extension
  return noExt.replace(/\//g, "--");          // slashes → double-dash
}

export function getArtifactPath(
  sourceFile: string,
  workspaceRoot: string,
  artifactsDir: string
): string {
  const key = artifactKey(sourceFile, workspaceRoot);
  return path.join(workspaceRoot, artifactsDir, "modules", `${key}.json`);
}

export function getModuleStatus(
  sourceFile: string,
  workspaceRoot: string,
  artifactsDir: string
): ModuleInfo {
  const artifactPath = getArtifactPath(sourceFile, workspaceRoot, artifactsDir);
  const moduleName = moduleNameFromPath(sourceFile);
  const artifact = loadArtifact(artifactPath);

  if (!artifact) {
    return {
      moduleName,
      sourceFile,
      artifactFile: artifactPath,
      status: "missing",
      artifact: null,
    };
  }

  const { stale } = checkIfStale(artifact, sourceFile);

  // File no longer exists → orphaned artifact
  if (!fs.existsSync(sourceFile)) {
    return {
      moduleName,
      sourceFile,
      artifactFile: artifactPath,
      status: "orphaned",
      artifact,
    };
  }

  return {
    moduleName,
    sourceFile,
    artifactFile: artifactPath,
    status: stale || artifact.stale ? "stale" : "fresh",
    artifact,
  };
}
