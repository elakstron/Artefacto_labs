import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as cp from "child_process";
import {
  createSkeletonArtifact,
  getArtifactPath,
  getFileHash,
  loadArtifact,
  saveArtifact,
} from "../core/artifact.js";
import { scanWorkspace, getConfig } from "../core/scanner.js";
import {
  readUnprocessed,
  markAllProcessed,
  appendChange,
} from "../core/changeLog.js";
import { runBuildCatalog } from "../core/catalog.js";
import { ensureIndexCatalogSection } from "./init.js";

export async function regenerateCurrentFile(
  workspaceRoot: string
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage("Artifacto: No active file.");
    return;
  }

  const filePath = editor.document.uri.fsPath;
  await regenerateFile(filePath, workspaceRoot);
}

export async function regenerateFile(
  filePath: string,
  workspaceRoot: string
): Promise<void> {
  const config = getConfig();
  const artifactPath = getArtifactPath(filePath, workspaceRoot, config.artifactsDir);
  const existing = loadArtifact(artifactPath);

  if (existing) {
    const currentHash = getFileHash(filePath);
    if (currentHash === existing.file_hash && !existing.stale) {
      vscode.window.showInformationMessage(
        `Artifacto: Artifact for ${existing.module} is already up to date.`
      );
      return;
    }

    // Update hash and mark stale so user knows to review
    existing.file_hash = currentHash;
    existing.generated_at = new Date().toISOString();
    existing.stale = true;
    existing.stale_reason = "manually regenerated — review and update fields";
    saveArtifact(artifactPath, existing);
    vscode.window.showInformationMessage(
      `Artifacto: Artifact for ${existing.module} updated. Review fields and clear stale flag.`
    );
  } else {
    const artifact = createSkeletonArtifact(filePath, workspaceRoot);
    saveArtifact(artifactPath, artifact);
    vscode.window.showInformationMessage(
      `Artifacto: Created artifact for ${artifact.module}. Fill in the fields.`
    );
  }
}

export async function regenerateAll(workspaceRoot: string): Promise<void> {
  const config = getConfig();

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Artifacto: Regenerating all artifacts...",
      cancellable: false,
    },
    async (progress) => {
      const modules = await scanWorkspace(
        workspaceRoot,
        config.artifactsDir,
        config.ignorePatterns
      );

      let updated = 0;
      let unchanged = 0;
      let created = 0;

      for (let i = 0; i < modules.length; i++) {
        const info = modules[i];
        progress.report({
          message: `${i + 1}/${modules.length}: ${info.moduleName}`,
          increment: (1 / modules.length) * 100,
        });

        const artifactPath = getArtifactPath(
          info.sourceFile,
          workspaceRoot,
          config.artifactsDir
        );
        const existing = loadArtifact(artifactPath);

        if (!existing) {
          const artifact = createSkeletonArtifact(info.sourceFile, workspaceRoot);
          saveArtifact(artifactPath, artifact);
          created++;
          continue;
        }

        const currentHash = getFileHash(info.sourceFile);
        if (currentHash !== existing.file_hash) {
          existing.file_hash = currentHash;
          existing.generated_at = new Date().toISOString();
          existing.stale = true;
          existing.stale_reason = "file content changed";
          saveArtifact(artifactPath, existing);
          updated++;
        } else {
          unchanged++;
        }
      }

      await runBuildCatalog(workspaceRoot, config.artifactsDir);
      ensureIndexCatalogSection(path.join(workspaceRoot, config.artifactsDir));

      vscode.window.showInformationMessage(
        `Artifacto: Created ${created}, updated ${updated}, unchanged ${unchanged}.`
      );
    }
  );
}

/**
 * Quick Refresh — log-driven selective update.
 *
 * Strategy:
 * 1. Read unprocessed entries from artifacts/.changes.jsonl
 * 2. If log has unprocessed entries → update only those files (fast)
 * 3. If log is empty → fallback to hash-check scan (first run / log missing)
 * 4. Mark all log entries as processed
 */
export async function quickRefresh(
  workspaceRoot: string,
  onProgress?: (done: number, total: number, label: string) => void
): Promise<number> {
  const config = getConfig();

  // --- Step 1: try log-driven update first ---
  const unprocessed = readUnprocessed(workspaceRoot, config.artifactsDir);

  if (unprocessed.length > 0) {
    const byFile = new Map<string, string>();
    for (const entry of unprocessed) {
      byFile.set(entry.file, entry.file);
    }
    const filesToUpdate = Array.from(byFile.values()).filter((f) => fs.existsSync(f));

    const scriptPath = findExtractorScript(workspaceRoot);
    if (scriptPath && filesToUpdate.length > 0) {
      await runExtractorOnFiles(scriptPath, filesToUpdate, workspaceRoot, onProgress);
    } else {
      for (let i = 0; i < filesToUpdate.length; i++) {
        const filePath = filesToUpdate[i];
        onProgress?.(i + 1, filesToUpdate.length, path.basename(filePath));
        const artifactPath = getArtifactPath(filePath, workspaceRoot, config.artifactsDir);
        const artifact = loadArtifact(artifactPath);
        if (!artifact) continue;
        artifact.file_hash = getFileHash(filePath);
        artifact.stale = false;
        artifact.generated_at = new Date().toISOString();
        saveArtifact(artifactPath, artifact);
      }
    }

    markAllProcessed(workspaceRoot, config.artifactsDir);
    await runBuildCatalog(workspaceRoot, config.artifactsDir);
    ensureIndexCatalogSection(path.join(workspaceRoot, config.artifactsDir));
    return filesToUpdate.length;
  }

  // --- Step 2: fallback full hash-check scan ---
  onProgress?.(0, 1, "Scanning workspace...");
  const modules = await scanWorkspace(workspaceRoot, config.artifactsDir, config.ignorePatterns);
  const staleFiles = modules
    .filter((m) => m.status !== "fresh")
    .map((m) => m.sourceFile)
    .filter((f) => fs.existsSync(f));

  if (staleFiles.length === 0) return 0;

  for (const f of staleFiles) {
    appendChange(workspaceRoot, config.artifactsDir, f, "changed");
  }

  const scriptPath = findExtractorScript(workspaceRoot);
  if (scriptPath) {
    await runExtractorOnFiles(scriptPath, staleFiles, workspaceRoot, onProgress);
  } else {
    for (let i = 0; i < staleFiles.length; i++) {
      const filePath = staleFiles[i];
      onProgress?.(i + 1, staleFiles.length, path.basename(filePath));
      const artifactPath = getArtifactPath(filePath, workspaceRoot, config.artifactsDir);
      const artifact = loadArtifact(artifactPath);
      if (!artifact) continue;
      artifact.file_hash = getFileHash(filePath);
      artifact.stale = false;
      artifact.generated_at = new Date().toISOString();
      saveArtifact(artifactPath, artifact);
    }
  }

  markAllProcessed(workspaceRoot, config.artifactsDir);
  await runBuildCatalog(workspaceRoot, config.artifactsDir);
  ensureIndexCatalogSection(path.join(workspaceRoot, config.artifactsDir));
  return staleFiles.length;
}

function findExtractorScript(workspaceRoot: string): string | undefined {
  const extensionRoot = path.resolve(__dirname, "..", "..");
  const candidates = [
    path.join(extensionRoot, "scripts", "extract_artifacts.py"),
    path.join(workspaceRoot, "scripts", "extract_artifacts.py"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function runExtractorOnFiles(
  scriptPath: string,
  files: string[],
  workspaceRoot: string,
  onProgress?: (done: number, total: number, label: string) => void
): Promise<void> {
  return new Promise((resolve) => {
    // Write file list to a temp file to avoid command-line length limits
    const listFile = path.join(workspaceRoot, "artifacts", ".refresh_queue.txt");
    fs.writeFileSync(listFile, files.join("\n"), "utf-8");

    const total = files.length;
    let done = 0;

    const proc = cp.spawn(
      "python",
      [scriptPath, "--file-list", listFile, "--dir", workspaceRoot],
      { cwd: workspaceRoot }
    );

    // Python script emits "DONE: <filename>" lines for real-time progress
    let buf = "";
    proc.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("DONE:")) {
          done++;
          const label = line.slice(5).trim();
          onProgress?.(done, total, label);
        }
      }
    });

    proc.on("close", () => {
      try { fs.unlinkSync(listFile); } catch { /* ignore */ }
      resolve();
    });
    proc.on("error", () => resolve());
  });
}
