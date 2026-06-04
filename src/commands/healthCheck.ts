import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { scanWorkspace, getConfig } from "../core/scanner.js";
import { loadArtifact } from "../core/artifact.js";
import {
  applyArtifactsExplorerExclude,
  areArtifactsHiddenInExplorer,
} from "../core/workspaceSettings.js";
import { catalogExists, runBuildCatalog } from "../core/catalog.js";

export interface HealthReport {
  rulesInstalled: boolean;
  missingRuleFiles: string[];
  basicAgentControlEnabled: boolean;
  basicControlRuleInstalled: boolean;
  strongAgentControlEnabled: boolean;
  strongControlRuleInstalled: boolean;
  indexFilled: boolean;
  totalModules: number;
  emptyArtifacts: number;
  staleArtifacts: number;
  missingArtifacts: number;
  cursorIgnoreConfigured: boolean;
  artifactsHiddenInExplorer: boolean;
  indexCriticalPathsValid: boolean;
  catalogExists: boolean;
}

const EXPECTED_RULES = [
  "artifacto-core.mdc",
  "artifacto-agent-control.mdc",
  "artifacto-workflow.mdc",
  "artifacto-readonly.mdc",
  "artifacto-disclosure.mdc",
  "artifacto-catalog.mdc",
];

const AUTO_AGENT_CONTROL_RULE = "artifacto-auto-agent-control.mdc";

export async function runHealthCheck(
  workspaceRoot: string
): Promise<HealthReport> {
  const config = getConfig();
  const rulesDir = path.join(workspaceRoot, ".cursor", "rules");

  const missingRuleFiles = EXPECTED_RULES.filter(
    (f) => !fs.existsSync(path.join(rulesDir, f))
  );

  const basicAgentControlEnabled = config.basicAgentControl;
  const basicControlRuleInstalled = fs.existsSync(
    path.join(rulesDir, "artifacto-agent-control.mdc")
  );
  const strongAgentControlEnabled = config.strongAgentControl;
  const strongControlRuleInstalled = fs.existsSync(
    path.join(rulesDir, AUTO_AGENT_CONTROL_RULE)
  );

  const indexPath = path.join(workspaceRoot, config.artifactsDir, "_index.md");
  const indexFilled = checkIndexFilled(indexPath);

  const modules = await scanWorkspace(
    workspaceRoot,
    config.artifactsDir,
    config.ignorePatterns
  );

  let emptyArtifacts = 0;
  let staleArtifacts = 0;
  let missingArtifacts = 0;

  for (const m of modules) {
    if (m.status === "missing") {
      missingArtifacts++;
      continue;
    }
    if (m.status === "stale") {
      staleArtifacts++;
    }
    const artifact = loadArtifact(m.artifactFile);
    if (!artifact) continue;
    if (isArtifactEmpty(artifact as unknown as Record<string, unknown>)) {
      emptyArtifacts++;
    }
  }

  return {
    rulesInstalled: missingRuleFiles.length === 0,
    missingRuleFiles,
    basicAgentControlEnabled,
    basicControlRuleInstalled,
    strongAgentControlEnabled,
    strongControlRuleInstalled,
    indexFilled,
    totalModules: modules.length,
    emptyArtifacts,
    staleArtifacts,
    missingArtifacts,
    cursorIgnoreConfigured: checkCursorIgnore(workspaceRoot),
    artifactsHiddenInExplorer: areArtifactsHiddenInExplorer(
      workspaceRoot,
      config.artifactsDir
    ),
    indexCriticalPathsValid: checkIndexCriticalPaths(indexPath, workspaceRoot),
    catalogExists: catalogExists(workspaceRoot, config.artifactsDir),
  };
}

export async function showHealthCheckReport(workspaceRoot: string): Promise<void> {
  if (!fs.existsSync(path.join(workspaceRoot, getConfig().artifactsDir))) {
    const action = await vscode.window.showWarningMessage(
      "Artifacto: Project not initialized. Initialize first.",
      "Initialize Now"
    );
    if (action === "Initialize Now") {
      vscode.commands.executeCommand("artifacto.init");
    }
    return;
  }

  const report = await runHealthCheck(workspaceRoot);
  const items: vscode.QuickPickItem[] = [];

  // Rules status
  if (report.rulesInstalled) {
    items.push({
      label: "$(check) Cursor rules",
      description: "installed — agent will read artifacts",
      detail: ".cursor/rules/ has all core rule files",
    });
  } else {
    items.push({
      label: "$(error) Cursor rules MISSING",
      description: `missing: ${report.missingRuleFiles.join(", ")}`,
      detail: "Agent will IGNORE artifacts. Click to fix →",
      picked: true,
    });
  }

  if (report.basicAgentControlEnabled) {
    items.push({
      label: report.basicControlRuleInstalled
        ? "$(check) Control: Basic"
        : "$(warning) Control: Basic",
      description: report.basicControlRuleInstalled ? "enabled" : "enabled but rule missing",
      detail: "artifacto-agent-control.mdc",
    });
  } else {
    items.push({
      label: "$(circle-outline) Control: Basic",
      description: "disabled",
      detail: "Status bar → Control, or Set Control Level",
    });
  }

  if (report.strongAgentControlEnabled) {
    items.push({
      label: report.strongControlRuleInstalled
        ? "$(check) Control: Strong"
        : "$(warning) Control: Strong",
      description: report.strongControlRuleInstalled ? "enabled" : "enabled but rule missing",
      detail: "artifacto-auto-agent-control.mdc (+ basic)",
    });
  } else {
    items.push({
      label: "$(circle-outline) Control: Strong",
      description: "disabled",
      detail: "Status bar → Control to cycle, or Set Control Level",
    });
  }

  if (report.catalogExists) {
    items.push({
      label: "$(check) File catalog",
      description: "catalog.jsonl ready — use python artifacts/search.py",
      detail: "artifacts/catalog.jsonl",
    });
  } else {
    items.push({
      label: "$(warning) File catalog missing",
      description: "catalog.jsonl + search.py not built",
      detail: "Click to build catalog.jsonl and install search launcher →",
      picked: true,
    });
  }

  // Index status
  if (report.indexFilled) {
    items.push({
      label: "$(check) _index.md",
      description: "filled — agent has project overview",
    });
  } else {
    items.push({
      label: "$(warning) _index.md is empty or minimal",
      description: "agent won't know project direction",
      detail: "Open artifacts/_index.md and fill: direction, critical_modules, avoid",
    });
  }

  // Artifact fill status
  const filled = report.totalModules - report.emptyArtifacts - report.missingArtifacts;
  if (report.emptyArtifacts === 0 && report.missingArtifacts === 0) {
    items.push({
      label: `$(check) ${report.totalModules} artifacts`,
      description: "all filled",
    });
  } else {
    items.push({
      label: `$(warning) ${report.emptyArtifacts + report.missingArtifacts} artifacts empty/missing`,
      description: `${filled}/${report.totalModules} filled`,
      detail: "Run Artifacto: Quick Refresh to auto-fill from source code",
    });
  }

  // Stale
  if (report.staleArtifacts > 0) {
    items.push({
      label: `$(sync~spin) ${report.staleArtifacts} stale`,
      description: "files changed since last artifact update",
      detail: "Click ⟳ Refresh in status bar to update",
    });
  }

  // Explorer hide
  if (report.artifactsHiddenInExplorer) {
    items.push({
      label: "$(check) artifacts/ hidden in explorer",
      description: "files.exclude applied — use Artifacto panel or Ctrl+P for _index.md",
    });
  } else if (getConfig().hideArtifactsInExplorer) {
    items.push({
      label: "$(warning) artifacts/ visible in explorer",
      description: "recommended: hide to reduce noise",
      detail: "Click to apply files.exclude (merge into .vscode/settings.json) →",
    });
  }

  // critical_modules paths
  if (!report.indexCriticalPathsValid) {
    items.push({
      label: "$(warning) _index.md critical_modules paths",
      description: "paths may not match artifacts/modules/*.json",
      detail: "Click to rewrite critical_modules from largest source files →",
    });
  }

  // .cursorignore
  if (report.cursorIgnoreConfigured) {
    items.push({
      label: "$(check) .cursorignore",
      description: "configured — module JSONs excluded from semantic search",
    });
  } else {
    items.push({
      label: "$(warning) .cursorignore not configured",
      description: "artifact JSONs may pollute semantic search",
      detail: "Click to add artifacts/modules/ to .cursorignore →",
    });
  }

  const score = computeScore(report);
  const scoreLabel =
    score === 100
      ? "$(check) System healthy — agent will use artifacts correctly"
      : score >= 60
      ? `$(warning) Partially ready (${score}%) — some issues need fixing`
      : `$(error) Not ready (${score}%) — agent will ignore artifacts`;

  const chosen = await vscode.window.showQuickPick(items, {
    title: `Artifacto Health Check  |  ${scoreLabel}`,
    placeHolder: "Select an issue to fix it",
    canPickMany: false,
  });

  if (!chosen) return;

  if (chosen.label.includes("rules MISSING")) {
    const initModule = await import("./init.js");
    initModule.writeCursorRules(workspaceRoot);
    vscode.window.showInformationMessage("Artifacto: Cursor rules installed. Reload window to apply.");
  } else if (chosen.label.includes("Control:")) {
    await vscode.commands.executeCommand("artifacto.setAgentControl");
  } else if (chosen.label.includes("_index.md")) {
    const indexPath = path.join(workspaceRoot, getConfig().artifactsDir, "_index.md");
    if (fs.existsSync(indexPath)) {
      const doc = await vscode.workspace.openTextDocument(indexPath);
      await vscode.window.showTextDocument(doc);
      vscode.window.showInformationMessage(
        "Fill in: direction (where project is heading), critical_modules (most important files), avoid (what NOT to do)"
      );
    }
  } else if (chosen.label.includes("artifacts empty")) {
    vscode.commands.executeCommand("artifacto.quickRefresh");
  } else if (chosen.label.includes(".cursorignore")) {
    const initModule = await import("./init.js");
    initModule.updateCursorIgnore(workspaceRoot);
    vscode.window.showInformationMessage(
      "Artifacto: .cursorignore updated — module JSONs excluded from semantic search. _index.md and trajectory.md remain indexed."
    );
  } else if (chosen.label.includes("visible in explorer")) {
    applyArtifactsExplorerExclude(workspaceRoot, getConfig().artifactsDir);
    vscode.window.showInformationMessage(
      "Artifacto: artifacts/ hidden in explorer. Open via Artifacto panel or Ctrl+P → artifacts/_index.md"
    );
  } else if (chosen.label.includes("critical_modules paths")) {
    const initModule = await import("./init.js");
    const ok = await initModule.repairIndexCriticalModules(workspaceRoot);
    if (ok) {
      vscode.window.showInformationMessage(
        "Artifacto: critical_modules in _index.md updated to real artifact paths."
      );
    } else {
      vscode.window.showWarningMessage("Artifacto: could not update _index.md critical_modules.");
    }
  } else if (chosen.label.includes("File catalog missing")) {
    const config = getConfig();
    const artifactsDir = path.join(workspaceRoot, config.artifactsDir);
    const built = await runBuildCatalog(workspaceRoot, config.artifactsDir);
    const initModule = await import("./init.js");
    initModule.writeSearchLauncher(artifactsDir);
    initModule.ensureIndexCatalogSection(artifactsDir);
    initModule.writeCursorRules(workspaceRoot);
    if (built) {
      vscode.window.showInformationMessage(
        "Artifacto: catalog.jsonl built. Use: python artifacts/search.py <keywords>"
      );
    } else {
      vscode.window.showWarningMessage(
        "Artifacto: could not run build_catalog.py — check Python and scripts/build_catalog.py"
      );
    }
  }
}

function checkIndexCriticalPaths(
  indexPath: string,
  workspaceRoot: string
): boolean {
  if (!fs.existsSync(indexPath)) {
    return true;
  }
  const content = fs.readFileSync(indexPath, "utf-8");
  const matches = [...content.matchAll(/^\s*-\s*(artifacts\/modules\/[^\n]+)/gm)];
  if (matches.length === 0) {
    return true;
  }
  for (const m of matches) {
    const rel = m[1].trim();
    const full = path.join(workspaceRoot, rel.replace(/\//g, path.sep));
    if (!fs.existsSync(full)) {
      return false;
    }
  }
  return true;
}

function checkCursorIgnore(workspaceRoot: string): boolean {
  const p = path.join(workspaceRoot, ".cursorignore");
  if (!fs.existsSync(p)) return false;
  const content = fs.readFileSync(p, "utf-8");
  // Only need the change log excluded — modules/ must remain readable by agent
  return content.includes("# Artifacto");
}

function checkIndexFilled(indexPath: string): boolean {
  if (!fs.existsSync(indexPath)) return false;
  const content = fs.readFileSync(indexPath, "utf-8");
  const hasMeaningfulContent =
    content.includes("direction:") &&
    !content.includes('direction: "TODO') &&
    content.length > 300;
  return hasMeaningfulContent;
}

function isArtifactEmpty(artifact: Record<string, unknown>): boolean {
  const purpose = artifact["purpose"] as string | undefined;
  if (!purpose || purpose === "" || purpose.startsWith("TODO")) return true;
  return false;
}

function computeScore(report: HealthReport): number {
  let score = 0;
  if (report.rulesInstalled) score += 35;
  if (report.indexFilled) score += 25;
  const fillRatio =
    report.totalModules > 0
      ? (report.totalModules - report.emptyArtifacts - report.missingArtifacts) /
        report.totalModules
      : 1;
  score += Math.round(fillRatio * 20);
  if (report.staleArtifacts === 0) score += 10;
  if (report.cursorIgnoreConfigured) score += 10;
  if (report.catalogExists) score += 10;
  return Math.min(score, 100);
}
