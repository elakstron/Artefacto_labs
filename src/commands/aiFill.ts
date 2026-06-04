import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import {
  getArtifactPath,
  loadArtifact,
  saveArtifact,
  ModuleInfo,
} from "../core/artifact.js";
import { aiFillArtifact, TokenUsage } from "../core/aiClient.js";
import { scanWorkspace, getConfig } from "../core/scanner.js";
import { requirePro } from "../core/license.js";
import { emitTokenStat } from "../core/tokenStats.js";

interface TokenLogEntry {
  ts: string;
  file: string;
  input: number;
  output: number;
  total: number;
}

function appendTokenLog(workspaceRoot: string, artifactsDir: string, entry: TokenLogEntry): void {
  const logPath = path.join(workspaceRoot, artifactsDir, ".token_log.jsonl");
  try {
    fs.appendFileSync(logPath, JSON.stringify(entry) + "\n", "utf-8");
  } catch { /* non-fatal */ }
}

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${n}`;
}

export async function aiFillSingle(
  workspaceRoot: string,
  moduleInfo: ModuleInfo
): Promise<void> {
  if (!requirePro("AI Fill")) return;

  const config = getConfig();

  if (config.aiProvider === "none" || !config.apiKey) {
    const action = await vscode.window.showWarningMessage(
      "Artifacto: AI provider not configured.",
      "Open Settings"
    );
    if (action === "Open Settings") {
      vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "artifacto.aiProvider"
      );
    }
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Artifacto: AI filling ${moduleInfo.moduleName}...`,
      cancellable: false,
    },
    async () => {
      const artifactPath = getArtifactPath(
        moduleInfo.sourceFile,
        workspaceRoot,
        config.artifactsDir
      );

      let artifact = loadArtifact(artifactPath);
      if (!artifact) {
        vscode.window.showErrorMessage(
          `Artifacto: No artifact found for ${moduleInfo.moduleName}. Initialize first.`
        );
        return;
      }

      // Use absolute path for reading the file
      artifact = { ...artifact, file: moduleInfo.sourceFile };

      try {
        const { artifact: filled, usage } = await aiFillArtifact(
          artifact,
          config.aiProvider,
          config.apiKey,
          config.aiModel
        );

        const relativePath = path
          .relative(workspaceRoot, moduleInfo.sourceFile)
          .replace(/\\/g, "/");
        filled.file = relativePath;

        saveArtifact(artifactPath, filled);
        appendTokenLog(workspaceRoot, config.artifactsDir, {
          ts: new Date().toISOString(),
          file: relativePath,
          ...usage,
        });
        emitTokenStat(usage.input, usage.output);
        vscode.window.showInformationMessage(
          `Artifacto: AI filled ${moduleInfo.moduleName}.`
        );
      } catch (err) {
        vscode.window.showErrorMessage(
          `Artifacto: AI fill failed — ${String(err)}`
        );
      }
    }
  );
}

export async function aiFillStale(workspaceRoot: string): Promise<void> {
  if (!requirePro("AI Fill")) return;

  const config = getConfig();

  if (config.aiProvider === "none" || !config.apiKey) {
    const action = await vscode.window.showWarningMessage(
      "Artifacto: AI provider not configured. Set artifacto.aiProvider and artifacto.apiKey.",
      "Open Settings"
    );
    if (action === "Open Settings") {
      vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "artifacto.aiProvider"
      );
    }
    return;
  }

  const modules = await scanWorkspace(
    workspaceRoot,
    config.artifactsDir,
    config.ignorePatterns
  );

  const staleModules = modules.filter((m) => m.status === "stale");

  if (staleModules.length === 0) {
    vscode.window.showInformationMessage(
      "Artifacto: No stale artifacts found. Everything is up to date."
    );
    return;
  }

  const confirm = await vscode.window.showInformationMessage(
    `Artifacto: Found ${staleModules.length} stale artifact(s). AI fill them all?`,
    "Yes",
    "Cancel"
  );

  if (confirm !== "Yes") {
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Artifacto: AI filling stale artifacts...",
      cancellable: false,
    },
    async (progress) => {
      let success = 0;
      let failed = 0;
      const totalUsage: TokenUsage = { input: 0, output: 0, total: 0 };
      const fileTokens: Array<{ name: string; total: number }> = [];

      for (let i = 0; i < staleModules.length; i++) {
        const info = staleModules[i];
        progress.report({
          message: `${i + 1}/${staleModules.length}: ${info.moduleName}`,
          increment: (1 / staleModules.length) * 100,
        });

        const artifactPath = getArtifactPath(
          info.sourceFile,
          workspaceRoot,
          config.artifactsDir
        );

        let artifact = loadArtifact(artifactPath);
        if (!artifact) {
          failed++;
          continue;
        }

        artifact = { ...artifact, file: info.sourceFile };

        try {
          const { artifact: filled, usage } = await aiFillArtifact(
            artifact,
            config.aiProvider,
            config.apiKey,
            config.aiModel
          );

          const relativePath = path
            .relative(workspaceRoot, info.sourceFile)
            .replace(/\\/g, "/");
          filled.file = relativePath;

          saveArtifact(artifactPath, filled);
          appendTokenLog(workspaceRoot, config.artifactsDir, {
            ts: new Date().toISOString(),
            file: relativePath,
            ...usage,
          });

          totalUsage.input  += usage.input;
          totalUsage.output += usage.output;
          totalUsage.total  += usage.total;
          fileTokens.push({ name: info.moduleName, total: usage.total });
          success++;
        } catch {
          failed++;
        }
      }

      emitTokenStat(totalUsage.input, totalUsage.output, success);

      const top = [...fileTokens]
        .sort((a, b) => b.total - a.total)
        .slice(0, 3)
        .map((f) => `${f.name}: ${formatTokens(f.total)}`)
        .join(" · ");

      const detail = top ? ` Top: ${top}` : "";
      vscode.window.showInformationMessage(
        `Artifacto: ${success} filled, ${failed} failed.${detail}`
      );
    }
  );
}
