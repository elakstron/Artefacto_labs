import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as cp from "child_process";
import { ArtifactTreeProvider } from "./providers/artifactTreeProvider.js";
import { StaleDetector } from "./core/staleDetector.js";
import { scanWorkspace, getConfig } from "./core/scanner.js";
import { initArtifacts, writeCursorRules } from "./commands/init.js";
import { regenerateCurrentFile, regenerateAll, quickRefresh } from "./commands/regenerate.js";
import { aiFillStale, aiFillSingle } from "./commands/aiFill.js";
import { ModuleInfo } from "./core/artifact.js";
import { showHealthCheckReport } from "./commands/healthCheck.js";
import {
  applyArtifactsExplorerExclude,
  removeArtifactsExplorerExclude,
} from "./core/workspaceSettings.js";
import { registerTokenStatHandler } from "./core/tokenStats.js";
import {
  readAgentControlSettings,
  controlLevel,
  controlStatusBarLabel,
  nextControlLevel,
  applyAgentControlSettings,
  controlLevelLabelUk,
} from "./core/agentControl.js";
import {
  requirePro,
} from "./core/license.js";

let treeProvider: ArtifactTreeProvider;
let staleDetector: StaleDetector | undefined;
let statusBarItem: vscode.StatusBarItem;
let refreshBarItem: vscode.StatusBarItem;
let controlBarItem: vscode.StatusBarItem;
let tokenBarItem: vscode.StatusBarItem;
let _extensionContext: vscode.ExtensionContext;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  _extensionContext = context;
  const workspaceRoot = getWorkspaceRoot();

  // Status bar — always visible in every project
  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  statusBarItem.command = "artifacto.showPanel";
  statusBarItem.tooltip = "Artifacto — click to open panel";
  context.subscriptions.push(statusBarItem);

  // Quick Refresh button — right next to status
  refreshBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    99
  );
  refreshBarItem.text = "$(sync) Refresh";
  refreshBarItem.command = "artifacto.quickRefresh";
  refreshBarItem.tooltip = "Artifacto: Quick Refresh — run before starting a task";
  context.subscriptions.push(refreshBarItem);

  // Agent Control toggle button
  controlBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    98
  );
  controlBarItem.command = "artifacto.toggleAutoAgentControl";
  context.subscriptions.push(controlBarItem);

  // Token usage — shown after AI Fill, hidden by default
  tokenBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    97
  );
  tokenBarItem.command = "artifacto.openTokenLog";
  context.subscriptions.push(tokenBarItem);

  if (!workspaceRoot) {
    statusBarItem.text = "$(symbol-structure) Artifacto";
    statusBarItem.show();
    return;
  }

  treeProvider = new ArtifactTreeProvider();
  const treeView = vscode.window.createTreeView("artifactoModules", {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  });
  context.subscriptions.push(treeView);

  // Register all commands
  context.subscriptions.push(
    vscode.commands.registerCommand("artifacto.quickRefresh", async () => {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Artifacto: Refreshing artifacts",
          cancellable: false,
        },
        async (progress) => {
          let lastPct = 0;
          const startMs = Date.now();

          const count = await quickRefresh(workspaceRoot, (done, total, label) => {
            const pct = Math.round((done / total) * 100);
            const elapsed = (Date.now() - startMs) / 1000;
            const eta = done > 0 ? Math.round((elapsed / done) * (total - done)) : 0;
            const etaStr = eta > 5 ? ` — ~${eta}s left` : "";
            progress.report({
              message: `${done}/${total}  ${label}${etaStr}`,
              increment: pct - lastPct,
            });
            lastPct = pct;
          });

          await refreshModules(workspaceRoot);
          if (count === 0) {
            vscode.window.setStatusBarMessage("$(check) Artifacto: all artifacts are fresh", 3000);
          } else {
            vscode.window.showInformationMessage(
              `Artifacto: ${count} artifact(s) refreshed. Ready to plan.`
            );
          }
        }
      );
    }),

    vscode.commands.registerCommand("artifacto.showPanel", () => {
      vscode.commands.executeCommand("artifactoModules.focus");
    }),

    vscode.commands.registerCommand("artifacto.init", async () => {
      await initArtifacts(workspaceRoot);
      await refreshModules(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.regenerateFile", async () => {
      await regenerateCurrentFile(workspaceRoot);
      await refreshModules(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.regenerateAll", async () => {
      await regenerateAll(workspaceRoot);
      await refreshModules(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.aiFillStale", async () => {
      await aiFillStale(workspaceRoot);
      await refreshModules(workspaceRoot);
    }),

    vscode.commands.registerCommand(
      "artifacto.aiFillSingle",
      async (item: { moduleInfo: ModuleInfo }) => {
        if (!item?.moduleInfo) return;
        await aiFillSingle(workspaceRoot, item.moduleInfo);
        await refreshModules(workspaceRoot);
      }
    ),

    vscode.commands.registerCommand(
      "artifacto.openArtifact",
      async (moduleInfo: ModuleInfo) => {
        if (!moduleInfo) return;
        if (fs.existsSync(moduleInfo.artifactFile)) {
          const doc = await vscode.workspace.openTextDocument(moduleInfo.artifactFile);
          vscode.window.showTextDocument(doc);
        } else {
          const action = await vscode.window.showWarningMessage(
            `No artifact yet for ${moduleInfo.moduleName}.`,
            "Initialize Now"
          );
          if (action === "Initialize Now") {
            vscode.commands.executeCommand("artifacto.init");
          }
        }
      }
    ),

    vscode.commands.registerCommand("artifacto.openTokenLog", async () => {
      const config = getConfig();
      const logPath = path.join(workspaceRoot, config.artifactsDir, ".token_log.jsonl");
      if (fs.existsSync(logPath)) {
        const doc = await vscode.workspace.openTextDocument(logPath);
        vscode.window.showTextDocument(doc);
      } else {
        vscode.window.showInformationMessage("Artifacto: No token log yet — run AI Fill first.");
      }
    }),

    vscode.commands.registerCommand("artifacto.refresh", async () => {
      await refreshModules(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.collectHistory", async () => {
      await collectGitHistory(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.healthCheck", async () => {
      await showHealthCheckReport(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.toggleAutoAgentControl", async () => {
      await cycleAgentControl(workspaceRoot);
    }),

    vscode.commands.registerCommand("artifacto.setAgentControl", async () => {
      await pickAgentControlLevel(workspaceRoot);
    }),

    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (
        e.affectsConfiguration("artifacto.autoAgentControl") ||
        e.affectsConfiguration("artifacto.basicAgentControl") ||
        e.affectsConfiguration("artifacto.strongAgentControl")
      ) {
        writeCursorRules(workspaceRoot, true);
        updateControlBarFromConfig();
      }
      if (e.affectsConfiguration("artifacto.hideArtifactsInExplorer")) {
        const cfg = getConfig();
        if (cfg.hideArtifactsInExplorer) {
          applyArtifactsExplorerExclude(workspaceRoot, cfg.artifactsDir);
        } else {
          removeArtifactsExplorerExclude(workspaceRoot, cfg.artifactsDir);
        }
      }
      if (e.affectsConfiguration("artifacto")) {
        const cfg = getConfig();
        staleDetector?.stop();
        if (cfg.autoDetectStale) {
          startStaleDetector(workspaceRoot, cfg.artifactsDir, context);
        }
        await refreshModules(workspaceRoot);
      }
    })
  );

  // Wire up token stat display
  registerTokenStatHandler(showTokenStat);
  initTokenBar();

  if (workspaceRoot) writeCursorRules(workspaceRoot, true);

  // Initial scan + status bar update
  await refreshModules(workspaceRoot);

  // Start stale detector
  const config = getConfig();
  if (config.autoDetectStale) {
    startStaleDetector(workspaceRoot, config.artifactsDir, context);
  }

  // Auto-init + workspace sync (works with 0 source files — planning/control still active)
  await ensureArtifactsOnStartup(workspaceRoot);

  // Eager startup refresh — process .changes.jsonl from previous session
  eagerRefreshOnStartup(workspaceRoot, config.artifactsDir);

  // Hide artifacts/ in explorer when project already initialized (merge, do not overwrite settings)
  const artifactsPath = path.join(workspaceRoot, config.artifactsDir);
  if (fs.existsSync(artifactsPath) && config.hideArtifactsInExplorer) {
    setTimeout(() => {
      applyArtifactsExplorerExclude(workspaceRoot, config.artifactsDir);
    }, 300);
  }
}

async function collectGitHistory(workspaceRoot: string): Promise<void> {
  const scriptPath = path.join(workspaceRoot, "scripts", "analyze_git_history.py");

  if (!fs.existsSync(scriptPath)) {
    vscode.window.showErrorMessage(
      "Artifacto: analyze_git_history.py not found in scripts/"
    );
    return;
  }

  const choice = await vscode.window.showQuickPick(
    [
      { label: "$(history) Project trajectory", description: "Collect overall git history for trajectory.md", value: "--trajectory" },
      { label: "$(file-code) Current file", description: "Collect history for the file currently open", value: "--file" },
      { label: "$(list-unordered) All modules", description: "Collect history for every module", value: "--all" },
    ],
    { placeHolder: "What to collect?" }
  );

  if (!choice) return;

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Artifacto: Collecting git history...", cancellable: false },
    async () => {
      let args = `python "${scriptPath}" ${choice.value}`;

      if (choice.value === "--file") {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          vscode.window.showWarningMessage("Artifacto: Open a file first.");
          return;
        }
        args += ` "${editor.document.uri.fsPath}"`;
      }

      return new Promise<void>((resolve) => {
        cp.exec(args, { cwd: workspaceRoot }, async (err, stdout, stderr) => {
          if (err) {
            vscode.window.showErrorMessage(`Artifacto: ${stderr || err.message}`);
            resolve();
            return;
          }

          const outputFile = extractOutputPath(stdout, workspaceRoot);
          const msg = outputFile
            ? "Git history collected. Open the file and ask the agent to analyze it."
            : "Git history collected.";

          const action = await vscode.window.showInformationMessage(
            `Artifacto: ${msg}`,
            outputFile ? "Open File" : "OK"
          );

          if (action === "Open File" && outputFile) {
            const doc = await vscode.workspace.openTextDocument(outputFile);
            await vscode.window.showTextDocument(doc);
            vscode.window.showInformationMessage(
              'Now ask the Cursor agent: "@this file — analyze and update the artifacts"'
            );
          }

          resolve();
        });
      });
    }
  );
}

function extractOutputPath(stdout: string, workspaceRoot: string): string | undefined {
  const match = stdout.match(/Saved to: (.+)/);
  if (!match) return undefined;
  const p = match[1].trim();
  return path.isAbsolute(p) ? p : path.join(workspaceRoot, p);
}

export function deactivate(): void {
  staleDetector?.stop();
}

async function refreshModules(workspaceRoot: string): Promise<void> {
  const config = getConfig();
  const modules = await scanWorkspace(
    workspaceRoot,
    config.artifactsDir,
    config.ignorePatterns
  );
  treeProvider?.update(modules);
  updateStatusBar(modules);
}

function updateStatusBar(modules: ModuleInfo[]): void {
  if (modules.length === 0) {
    statusBarItem.text = "$(symbol-structure) Artifacto: 0 modules";
    statusBarItem.backgroundColor = undefined;
    statusBarItem.show();
    refreshBarItem?.show();
    updateControlBarFromConfig();
    return;
  }

  const stale    = modules.filter((m) => m.status === "stale").length;
  const missing  = modules.filter((m) => m.status === "missing").length;
  const orphaned = modules.filter((m) => m.status === "orphaned").length;
  const fresh    = modules.filter((m) => m.status === "fresh").length;
  const problems = stale + missing + orphaned;

  if (orphaned > 0) {
    statusBarItem.text = `$(symbol-structure) Artifacto: ${fresh} ✓  ${stale} ⚠  ${orphaned} ⊘`;
    statusBarItem.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
  } else if (problems > 0) {
    statusBarItem.text = `$(symbol-structure) Artifacto: ${fresh} ✓  ${problems} ⚠`;
    statusBarItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
  } else {
    statusBarItem.text = `$(symbol-structure) Artifacto: ${fresh} ✓`;
    statusBarItem.backgroundColor = undefined;
  }

  statusBarItem.show();
  refreshBarItem?.show();
  updateControlBarFromConfig();
}

function initTokenBar(): void {
  if (!tokenBarItem) return;
  tokenBarItem.text = "$(sparkle) --";
  tokenBarItem.tooltip = "Artifacto: no AI Fill yet this session\nClick to open token log";
  tokenBarItem.show();
}

function showTokenStat(input: number, output: number, files?: number): void {
  if (!tokenBarItem) return;
  const fmt = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${n}`;
  const total = input + output;
  const filesStr = files && files > 1 ? ` · ${files}f` : "";
  tokenBarItem.text = `$(sparkle) ${fmt(total)}t${filesStr}`;
  tokenBarItem.tooltip = `Artifacto: last AI Fill — ${fmt(input)} in / ${fmt(output)} out / ${fmt(total)} total\nClick to open token log`;
  tokenBarItem.show();
}

function updateControlBarFromConfig(): void {
  if (!controlBarItem) return;
  const settings = readAgentControlSettings();
  const level = controlLevel(settings);
  const ui = controlStatusBarLabel(level);
  controlBarItem.text = ui.text;
  controlBarItem.tooltip = ui.tooltip;
  controlBarItem.backgroundColor = ui.warning
    ? new vscode.ThemeColor("statusBarItem.warningBackground")
    : undefined;
  controlBarItem.show();
}

async function cycleAgentControl(workspaceRoot: string): Promise<void> {
  if (!requirePro("Agent Control")) return;
  const current = controlLevel(readAgentControlSettings());
  const next = nextControlLevel(current);
  await applyAgentControlSettings(next);
  writeCursorRules(workspaceRoot, true);
  updateControlBarFromConfig();

  const nextLevel = controlLevel(next);
  vscode.window.setStatusBarMessage(
    `Artifacto: ${controlLevelLabelUk(nextLevel)}`,
    4000
  );
}

async function pickAgentControlLevel(workspaceRoot: string): Promise<void> {
  if (!requirePro("Agent Control")) return;
  const current = controlLevel(readAgentControlSettings());
  const picked = await vscode.window.showQuickPick(
    [
      {
        label: "$(shield) Strong",
        description: "Basic + strict (READ/TOKENS, stop after task)",
        level: "strong" as const,
      },
      {
        label: "$(shield) Basic",
        description: "Plan, scope, stop — no token report",
        level: "basic" as const,
      },
      {
        label: "$(shield-x) Off",
        description: "No agent control rules",
        level: "off" as const,
      },
    ],
    {
      placeHolder: `Current: ${controlLevelLabelUk(current)} — choose control level`,
    }
  );
  if (!picked) return;

  let next;
  switch (picked.level) {
    case "strong":
      next = { basic: true, strong: true };
      break;
    case "basic":
      next = { basic: true, strong: false };
      break;
    case "off":
      next = { basic: false, strong: false };
      break;
  }
  await applyAgentControlSettings(next);
  writeCursorRules(workspaceRoot, true);
  updateControlBarFromConfig();
  vscode.window.showInformationMessage(
    `Artifacto: control → ${controlLevelLabelUk(picked.level)}`
  );
}

async function ensureArtifactsOnStartup(workspaceRoot: string): Promise<void> {
  const config = getConfig();
  if (!config.autoInitOnOpen) {
    await checkAndPromptInitLegacy(workspaceRoot, config.artifactsDir);
    return;
  }

  try {
    const { ensureProjectOnOpen } = await import("./core/projectSync.js");
    const report = await ensureProjectOnOpen(workspaceRoot);
    await refreshModules(workspaceRoot);

    const parts: string[] = [];
    if (report.bootstrapped) {
      parts.push("initialized");
    }
    parts.push(
      report.moduleCount === 0
        ? "empty project — planning context ready"
        : `${report.moduleCount} module(s)`
    );
    if (report.orphaned > 0) {
      parts.push(`${report.orphaned} orphaned`);
    }
    if (report.created > 0) {
      parts.push(`${report.created} new`);
    }

    vscode.window.setStatusBarMessage(
      `$(check) Artifacto: ${parts.join(" · ")}`,
      5000
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    vscode.window.showWarningMessage(
      `Artifacto: startup sync failed (${msg}). Try: Artifacto: Initialize`
    );
  }
}

/** Legacy prompt when autoInitOnOpen is disabled */
async function checkAndPromptInitLegacy(
  workspaceRoot: string,
  artifactsDir: string
): Promise<void> {
  const artifactsPath = path.join(workspaceRoot, artifactsDir);

  if (!fs.existsSync(artifactsPath)) {
    await new Promise((r) => setTimeout(r, 1500));

    const projectName = path.basename(workspaceRoot);
    const action = await vscode.window.showInformationMessage(
      `Artifacto: "${projectName}" has no artifacts yet.\n` +
      `Initialize once → AI agent will understand your project structure, avoid breaking changes, and follow your code direction.`,
      "Initialize Now",
      "Later"
    );

    if (action === "Initialize Now") {
      await initArtifacts(workspaceRoot);
      await refreshModules(workspaceRoot);
      await showOnboardingTips(workspaceRoot, artifactsDir);
    }
    return;
  }

  const rulesDir = path.join(workspaceRoot, ".cursor", "rules");
  const coreRule = path.join(rulesDir, "artifacto-core.mdc");
  if (!fs.existsSync(coreRule)) {
    await new Promise((r) => setTimeout(r, 2000));
    const action = await vscode.window.showWarningMessage(
      "Artifacto: Cursor rules are missing — the AI agent will ignore your artifacts.",
      "Fix Now",
      "Dismiss"
    );
    if (action === "Fix Now") {
      await showHealthCheckReport(workspaceRoot);
    }
  }
}

async function showOnboardingTips(
  workspaceRoot: string,
  artifactsDir: string
): Promise<void> {
  const indexPath = path.join(workspaceRoot, artifactsDir, "_index.md");

  const action = await vscode.window.showInformationMessage(
    "Artifacto: Done! Artifacts update automatically on every file change — no further setup needed. " +
    "Optional: open _index.md and add your project direction (helps the agent plan better).",
    "Open _index.md",
    "Skip"
  );

  if (action === "Open _index.md") {
    if (fs.existsSync(indexPath)) {
      const doc = await vscode.workspace.openTextDocument(indexPath);
      await vscode.window.showTextDocument(doc);
      vscode.window.showInformationMessage(
        "Fill in: direction (where project is heading) and avoid (what NOT to do). " +
        "Everything else Artifacto maintains automatically."
      );
    }
  }
}

function startStaleDetector(
  workspaceRoot: string,
  artifactsDir: string,
  context: vscode.ExtensionContext
): void {
  staleDetector?.stop();
  staleDetector = new StaleDetector(workspaceRoot, artifactsDir);

  staleDetector.start(
    async (changedFile) => {
      await refreshModules(workspaceRoot);
      const fileName = path.basename(changedFile);
      vscode.window.setStatusBarMessage(`$(sync~spin) Artifacto: ${fileName} updated`, 3000);
    },
    async (deletedFile, artifactPath) => {
      await refreshModules(workspaceRoot);
      const fileName = path.basename(deletedFile);
      const action = await vscode.window.showWarningMessage(
        `Artifacto: "${fileName}" was deleted — artifact is now orphaned.`,
        "Remove Artifact",
        "Keep"
      );
      if (action === "Remove Artifact" && fs.existsSync(artifactPath)) {
        fs.unlinkSync(artifactPath);
        await refreshModules(workspaceRoot);
        vscode.window.setStatusBarMessage(`$(trash) Artifacto: artifact for ${fileName} removed`, 3000);
      }
    }
  );

  context.subscriptions.push({ dispose: () => staleDetector?.stop() });
}

function getWorkspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/**
 * Variant B — eager startup refresh.
 *
 * On extension activation, silently process any unprocessed .changes.jsonl entries
 * from the previous session (e.g. files changed via git pull, external editor, CI).
 * Runs in background with a 2s delay so the UI settles first.
 * No popup — only a subtle status bar message.
 * By the time the user types their first message, artifacts are already fresh.
 */
async function eagerRefreshOnStartup(workspaceRoot: string, artifactsDir: string): Promise<void> {
  const artifactsPath = path.join(workspaceRoot, artifactsDir);
  if (!fs.existsSync(path.join(artifactsPath, "_index.md"))) {
    return;
  }

  const logPath = path.join(artifactsPath, ".changes.jsonl");
  if (!fs.existsSync(logPath)) return;

  // Quick check: any unprocessed entries?
  let hasUnprocessed = false;
  try {
    const lines = fs.readFileSync(logPath, "utf-8").split("\n").filter(Boolean);
    hasUnprocessed = lines.some((line) => {
      try { return !(JSON.parse(line) as { processed: boolean }).processed; } catch { return false; }
    });
  } catch { return; }

  if (!hasUnprocessed) return;

  // Let VS Code UI finish loading before running extractor
  await new Promise((r) => setTimeout(r, 2000));

  vscode.window.setStatusBarMessage("$(sync~spin) Artifacto: refreshing changed files...", 15000);

  try {
    const count = await quickRefresh(workspaceRoot);
    await refreshModules(workspaceRoot);
    if (count > 0) {
      vscode.window.setStatusBarMessage(
        `$(check) Artifacto: ${count} artifact(s) auto-refreshed on startup`,
        4000
      );
    }
  } catch {
    // Non-fatal — startup refresh failure should never break the extension
  }
}
