import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as cp from "child_process";
import {
  checkIfStale,
  createSkeletonArtifact,
  detectChangeKind,
  getArtifactPath,
  getFileHash,
  loadArtifact,
  saveArtifact,
} from "./artifact.js";
import { appendChange, trimLog } from "./changeLog.js";

export class StaleDetector {
  private watcher: vscode.FileSystemWatcher | undefined;
  private onStaleCallback: ((filePath: string) => void) | undefined;
  private onDeletedCallback: ((filePath: string, artifactPath: string) => void) | undefined;
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private workspaceRoot: string,
    private artifactsDir: string
  ) {}

  start(
    onStale: (filePath: string) => void,
    onDeleted?: (filePath: string, artifactPath: string) => void
  ): void {
    this.onStaleCallback = onStale;
    this.onDeletedCallback = onDeleted;

    const pattern = new vscode.RelativePattern(
      this.workspaceRoot,
      "**/*.{py,ts,tsx,js,jsx,mjs,cjs,vue,svelte,php,go,rs,java,kt,kts,scala,cs,c,cpp,cc,h,hpp,swift,dart,rb,sh,bash,zsh,lua,json,txt}"
    );

    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    this.watcher.onDidChange((uri) => this.handleFileChange(uri.fsPath, "changed"));
    this.watcher.onDidCreate((uri) => this.handleFileChange(uri.fsPath, "created"));
    this.watcher.onDidDelete((uri) => this.handleFileDeletion(uri.fsPath));
  }

  stop(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
  }

  private handleFileChange(filePath: string, event: "changed" | "created"): void {
    if (this.isIgnored(filePath)) return;

    const existing = this.debounceTimers.get(filePath);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(filePath);
      this.processChange(filePath, event);
    }, 1500);

    this.debounceTimers.set(filePath, timer);
  }

  private handleFileDeletion(filePath: string): void {
    if (this.isIgnored(filePath)) return;

    appendChange(this.workspaceRoot, this.artifactsDir, filePath, "deleted");

    const artifactPath = getArtifactPath(filePath, this.workspaceRoot, this.artifactsDir);
    const artifact = loadArtifact(artifactPath);
    if (artifact) {
      artifact.stale = true;
      artifact.stale_reason = "source file deleted";
      saveArtifact(artifactPath, artifact);
    }

    this.onStaleCallback?.(filePath);
    this.onDeletedCallback?.(filePath, artifactPath);
  }

  private processChange(filePath: string, event: "changed" | "created"): void {
    const artifactPath = getArtifactPath(filePath, this.workspaceRoot, this.artifactsDir);
    const artifact = loadArtifact(artifactPath);

    if (!artifact) {
      // No artifact yet — auto-create skeleton + fill with extractor
      appendChange(this.workspaceRoot, this.artifactsDir, filePath, "created");
      this.autoCreateArtifact(filePath, artifactPath);
      return;
    }

    const { stale } = checkIfStale(artifact, filePath);
    if (!stale && event !== "created") return;

    const kind = detectChangeKind(artifact, filePath);
    const logEvent: "changed" | "created" | "deleted" =
      kind === "replaced" ? "created" : "changed";

    appendChange(this.workspaceRoot, this.artifactsDir, filePath, logEvent);
    trimLog(this.workspaceRoot, this.artifactsDir, 100);

    this.autoUpdateArtifact(filePath, artifactPath);
  }

  /** New file detected — create skeleton then fill it. */
  private autoCreateArtifact(filePath: string, artifactPath: string): void {
    try {
      const skeleton = createSkeletonArtifact(filePath, this.workspaceRoot);
      saveArtifact(artifactPath, skeleton);
    } catch {
      return; // Can't create artifact — skip
    }

    const scriptPath = this.findExtractorScript();
    if (scriptPath) {
      cp.exec(
        `python "${scriptPath}" --file "${filePath}" --dir "${this.workspaceRoot}"`,
        { cwd: this.workspaceRoot },
        () => this.onStaleCallback?.(filePath)
      );
    } else {
      this.onStaleCallback?.(filePath);
    }
  }

  /** Existing file changed — re-run extractor to update artifact fields. */
  private autoUpdateArtifact(filePath: string, artifactPath: string): void {
    const scriptPath = this.findExtractorScript();

    if (scriptPath) {
      cp.exec(
        `python "${scriptPath}" --file "${filePath}" --dir "${this.workspaceRoot}"`,
        { cwd: this.workspaceRoot },
        (err) => {
          if (err) this.markStale(filePath, artifactPath);
          this.onStaleCallback?.(filePath);
        }
      );
    } else {
      this.markStale(filePath, artifactPath);
      this.onStaleCallback?.(filePath);
    }
  }

  private markStale(filePath: string, artifactPath: string): void {
    const artifact = loadArtifact(artifactPath);
    if (!artifact) return;
    artifact.stale = true;
    artifact.stale_reason = "file changed";
    try { artifact.file_hash = getFileHash(filePath); } catch { /* ignore */ }
    saveArtifact(artifactPath, artifact);
  }

  private findExtractorScript(): string {
    const extensionRoot = path.resolve(__dirname, "..", "..");
    const candidates = [
      path.join(extensionRoot, "scripts", "extract_artifacts.py"),
      path.join(this.workspaceRoot, "scripts", "extract_artifacts.py"),
    ];
    return candidates.find((p) => fs.existsSync(p)) ?? "";
  }

  private isIgnored(filePath: string): boolean {
    // Ignore our own artifacts directory — prevents feedback loop where
    // writing a module JSON triggers the watcher again
    const artifactsAbsDir = path.join(this.workspaceRoot, this.artifactsDir);
    if (filePath.startsWith(artifactsAbsDir + path.sep) || filePath === artifactsAbsDir) {
      return true;
    }

    const ignoredDirs = [
      "node_modules", "__pycache__", ".venv", "venv",
      "dist", "build", "out", ".next", "target", "vendor",
    ];
    return ignoredDirs.some((dir) =>
      filePath.includes(path.sep + dir + path.sep)
    );
  }
}
