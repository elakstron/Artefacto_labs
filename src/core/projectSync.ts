/**
 * projectSync.ts — Auto-init and workspace sync on project open (including empty repos).
 */
import * as fs from "fs";
import * as path from "path";
import { appendChange, type ChangeEntry } from "./changeLog.js";
import { scanWorkspace, getConfig } from "./scanner.js";
import {
  artifactKey,
  createSkeletonArtifact,
  getArtifactPath,
  loadArtifact,
  saveArtifact,
  type Artifact,
} from "./artifact.js";
import { runBuildCatalog } from "./catalog.js";

export interface ProjectState {
  last_sync: string;
  module_count: number;
  empty_project: boolean;
  planning_ready: boolean;
  orphaned_count: number;
  orphaned: Array<{ artifact: string; source: string }>;
  recent_deletions: Array<{ rel: string; ts: string }>;
}

export interface SyncReport {
  moduleCount: number;
  orphaned: number;
  created: number;
  bootstrapped: boolean;
}

function artifactsPath(workspaceRoot: string, artifactsDir: string): string {
  return path.join(workspaceRoot, artifactsDir);
}

function stateFilePath(workspaceRoot: string, artifactsDir: string): string {
  return path.join(workspaceRoot, artifactsDir, "project_state.json");
}

function resolveSourcePath(
  workspaceRoot: string,
  fileField: string
): string | null {
  const rel = (fileField || "").trim().replace(/\\/g, "/");
  if (!rel || rel.startsWith("artifacts/")) {
    return null;
  }
  return path.join(workspaceRoot, rel);
}

function listModuleArtifacts(modulesDir: string): string[] {
  if (!fs.existsSync(modulesDir)) {
    return [];
  }
  return fs
    .readdirSync(modulesDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => path.join(modulesDir, f));
}

function readRecentDeletions(
  workspaceRoot: string,
  artifactsDir: string,
  limit = 12
): ProjectState["recent_deletions"] {
  const logPath = path.join(workspaceRoot, artifactsDir, ".changes.jsonl");
  if (!fs.existsSync(logPath)) {
    return [];
  }
  const out: ProjectState["recent_deletions"] = [];
  const lines = fs.readFileSync(logPath, "utf-8").split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      const e = JSON.parse(lines[i]) as ChangeEntry;
      if (e.event === "deleted") {
        out.push({ rel: e.rel, ts: e.ts });
      }
    } catch {
      /* skip */
    }
  }
  return out;
}

function writeProjectState(
  workspaceRoot: string,
  artifactsDir: string,
  state: ProjectState
): void {
  const out = stateFilePath(workspaceRoot, artifactsDir);
  fs.writeFileSync(out, JSON.stringify(state, null, 2) + "\n", "utf-8");
}

/** Patch or insert workspace_status block in _index.md (preserves direction / critical_modules). */
export function patchIndexWorkspaceStatus(
  workspaceRoot: string,
  artifactsDir: string,
  state: ProjectState
): void {
  const indexPath = path.join(workspaceRoot, artifactsDir, "_index.md");
  const block = `workspace_status:
  last_sync: "${state.last_sync}"
  module_count: ${state.module_count}
  empty_project: ${state.empty_project}
  planning_ready: ${state.planning_ready}
  orphaned_count: ${state.orphaned_count}
  state_file: artifacts/project_state.json
`;

  let content = "";
  if (fs.existsSync(indexPath)) {
    content = fs.readFileSync(indexPath, "utf-8");
    if (content.includes("workspace_status:")) {
      content = content.replace(
        /workspace_status:[\s\S]*?(?=\n[a-z_]+:|\n```|\n## |$)/,
        block.trim() + "\n"
      );
    } else {
      const fence = content.indexOf("```", content.indexOf("```yaml") + 3);
      if (fence >= 0) {
        content =
          content.slice(0, fence) + block + content.slice(fence);
      } else {
        content = content.trimEnd() + "\n\n```yaml\n" + block + "```\n";
      }
    }
  } else {
    content = `# Project Index

> Artifacto — auto-maintained. Fill \`direction\` and \`critical_modules\` below.

\`\`\`yaml
project: "${path.basename(workspaceRoot)}"
total_modules: ${state.module_count}
direction: ""
critical_modules: []

${block}
\`\`\`

## Planning without source code

Even when \`empty_project: true\`, read \`artifacts/project_state.json\` and \`artifacts/.changes.jsonl\` before planning.
Agent rules (control, disclosure) still apply.
`;
  }

  fs.writeFileSync(indexPath, content, "utf-8");
}

function ensureWorkspaceArtifact(
  workspaceRoot: string,
  artifactsDir: string,
  state: ProjectState
): void {
  const modulesDir = path.join(workspaceRoot, artifactsDir, "modules");
  if (!fs.existsSync(modulesDir)) {
    fs.mkdirSync(modulesDir, { recursive: true });
  }
  const wsPath = path.join(modulesDir, "_workspace.json");
  const purpose = state.empty_project
    ? "Empty workspace snapshot — no source modules scanned. Use for planning, direction, and agent control; watch project_state.json and .changes.jsonl for deletions."
    : `Workspace snapshot — ${state.module_count} module(s). ${state.orphaned_count} orphaned artifact(s) need review.`;

  let art = loadArtifact(wsPath);
  if (!art) {
    art = {
      _readonly: true,
      _managed_by: "artifacto-plugin",
      module: "Workspace",
      file: "",
      purpose,
      entry_function: "",
      entry_flows: [],
      public_api: [],
      dependencies: [],
      prompt_locations: [],
      token_controls: [],
      contracts: { input: "", output: "", side_effects: "" },
      notes: `Last sync: ${state.last_sync}. Empty: ${state.empty_project}.`,
      why: {},
      dont_touch: [],
      known_risks: state.orphaned_count
        ? ["Orphaned artifacts exist — source files were removed"]
        : [],
      changelog: [
        {
          date: state.last_sync.slice(0, 10),
          change: "Workspace sync on project open",
          why: "Keep agent context current without source files",
          next: state.empty_project
            ? "Fill direction in _index.md; add code when ready"
            : "Run Quick Refresh after code changes",
        },
      ],
      generated_from_commit: "",
      file_hash: "",
      generated_at: state.last_sync,
      stale: false,
    };
  } else {
    art.purpose = purpose;
    art.notes = `Last sync: ${state.last_sync}. Modules: ${state.module_count}. Orphaned: ${state.orphaned_count}.`;
    art.generated_at = state.last_sync;
    art.stale = false;
    if (state.orphaned_count > 0) {
      art.known_risks = ["Orphaned artifacts exist — source files were removed"];
    }
  }
  saveArtifact(wsPath, art);
}

/** Scan artifacts vs disk; log deletions; write project_state.json. */
export async function syncWorkspaceState(
  workspaceRoot: string
): Promise<SyncReport> {
  const config = getConfig();
  const artDir = config.artifactsDir;
  const modulesDir = path.join(workspaceRoot, artDir, "modules");

  const modules = await scanWorkspace(
    workspaceRoot,
    artDir,
    config.ignorePatterns
  );
  const scannedPaths = new Set(
    modules.map((m) => m.sourceFile.replace(/\\/g, "/"))
  );

  const orphaned: ProjectState["orphaned"] = [];
  let created = 0;

  for (const artPath of listModuleArtifacts(modulesDir)) {
    const base = path.basename(artPath);
    if (base === "_workspace.json") {
      continue;
    }

    const art = loadArtifact(artPath);
    if (!art?.file) {
      continue;
    }

    const sourcePath = resolveSourcePath(workspaceRoot, art.file);
    if (!sourcePath) {
      continue;
    }

    const exists = fs.existsSync(sourcePath);
    if (!exists) {
      orphaned.push({
        artifact: path.relative(workspaceRoot, artPath).replace(/\\/g, "/"),
        source: art.file,
      });
      if (!art.stale || art.stale_reason !== "source file deleted") {
        art.stale = true;
        art.stale_reason = "source file deleted";
        saveArtifact(artPath, art);
        appendChange(workspaceRoot, artDir, sourcePath, "deleted");
      }
      continue;
    }

    scannedPaths.add(sourcePath.replace(/\\/g, "/"));
  }

  for (const m of modules) {
    const artifactPath = getArtifactPath(m.sourceFile, workspaceRoot, artDir);
    if (!loadArtifact(artifactPath)) {
      const artifact = createSkeletonArtifact(m.sourceFile, workspaceRoot);
      saveArtifact(artifactPath, artifact);
      created++;
    }
  }

  const now = new Date().toISOString();
  const state: ProjectState = {
    last_sync: now,
    module_count: modules.length,
    empty_project: modules.length === 0,
    planning_ready: true,
    orphaned_count: orphaned.length,
    orphaned,
    recent_deletions: readRecentDeletions(workspaceRoot, artDir),
  };

  writeProjectState(workspaceRoot, artDir, state);
  patchIndexWorkspaceStatus(workspaceRoot, artDir, state);
  ensureWorkspaceArtifact(workspaceRoot, artDir, state);

  return {
    moduleCount: modules.length,
    orphaned: orphaned.length,
    created,
    bootstrapped: false,
  };
}

/** Create artifacts/ skeleton when missing (0 modules OK). */
export async function bootstrapArtifacts(
  workspaceRoot: string
): Promise<SyncReport> {
  const config = getConfig();
  const artDir = config.artifactsDir;
  const root = artifactsPath(workspaceRoot, artDir);

  fs.mkdirSync(path.join(root, "modules"), { recursive: true });

  if (!fs.existsSync(path.join(root, ".changes.jsonl"))) {
    fs.writeFileSync(path.join(root, ".changes.jsonl"), "", "utf-8");
  }

  const { writeCursorRules, updateGitignore, updateCursorIgnore, writeSearchLauncher, writeRefreshLauncher, ensureIndexCatalogSection } =
    await import("../commands/init.js");

  writeCursorRules(workspaceRoot);
  updateGitignore(workspaceRoot);
  updateCursorIgnore(workspaceRoot);
  writeSearchLauncher(root);
  writeRefreshLauncher(root);
  await runBuildCatalog(workspaceRoot, artDir);
  ensureIndexCatalogSection(root);

  const report = await syncWorkspaceState(workspaceRoot);
  return { ...report, bootstrapped: true };
}

export function isArtifactsInitialized(
  workspaceRoot: string,
  artifactsDir: string
): boolean {
  return fs.existsSync(path.join(workspaceRoot, artifactsDir, "_index.md"));
}

/** Auto-init if needed, then sync — safe to call every activation. */
export async function ensureProjectOnOpen(
  workspaceRoot: string
): Promise<SyncReport> {
  const config = getConfig();
  const artDir = config.artifactsDir;

  if (!isArtifactsInitialized(workspaceRoot, artDir)) {
    return bootstrapArtifacts(workspaceRoot);
  }

  const { applyArtifactsExplorerExclude } = await import("./workspaceSettings.js");
  const { writeCursorRules, writeSearchLauncher, ensureIndexCatalogSection } =
    await import("../commands/init.js");

  const rulesDir = path.join(workspaceRoot, ".cursor", "rules");
  if (!fs.existsSync(path.join(rulesDir, "artifacto-core.mdc"))) {
    writeCursorRules(workspaceRoot);
  }

  const launcher = path.join(workspaceRoot, artDir, "search.py");
  if (!fs.existsSync(launcher)) {
    writeSearchLauncher(path.join(workspaceRoot, artDir));
  }

  ensureIndexCatalogSection(path.join(workspaceRoot, artDir));
  await runBuildCatalog(workspaceRoot, artDir);

  if (config.hideArtifactsInExplorer) {
    applyArtifactsExplorerExclude(workspaceRoot, artDir);
  }

  return syncWorkspaceState(workspaceRoot);
}
