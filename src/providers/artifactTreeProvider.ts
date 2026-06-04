import * as vscode from "vscode";
import * as path from "path";
import { ModuleInfo, ArtifactStatus } from "../core/artifact.js";

export class ArtifactTreeItem extends vscode.TreeItem {
  constructor(
    public readonly moduleInfo: ModuleInfo,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(moduleInfo.moduleName, collapsibleState);

    this.tooltip = moduleInfo.artifact?.purpose ?? "No artifact yet";
    this.description = this.buildDescription();
    this.iconPath = this.buildIcon();
    this.contextValue = this.buildContextValue();

    this.command = {
      command: "artifacto.openArtifact",
      title: "Open Artifact",
      arguments: [moduleInfo],
    };
  }

  private buildDescription(): string {
    const rel = path.relative(
      path.dirname(path.dirname(this.moduleInfo.artifactFile)),
      this.moduleInfo.sourceFile
    );
    switch (this.moduleInfo.status) {
      case "fresh":    return rel;
      case "stale":    return `⚠ stale — ${rel}`;
      case "missing":  return `✗ no artifact — ${rel}`;
      case "orphaned": return `⊘ file deleted — ${rel}`;
    }
  }

  private buildIcon(): vscode.ThemeIcon {
    switch (this.moduleInfo.status) {
      case "fresh":
        return new vscode.ThemeIcon("circle-filled",  new vscode.ThemeColor("testing.iconPassed"));
      case "stale":
        return new vscode.ThemeIcon("circle-filled",  new vscode.ThemeColor("testing.iconQueued"));
      case "missing":
        return new vscode.ThemeIcon("circle-outline", new vscode.ThemeColor("testing.iconFailed"));
      case "orphaned":
        return new vscode.ThemeIcon("trash",          new vscode.ThemeColor("testing.iconFailed"));
    }
  }

  private buildContextValue(): string {
    switch (this.moduleInfo.status) {
      case "fresh":    return "module-fresh";
      case "stale":    return "module-stale";
      case "missing":  return "module-missing";
      case "orphaned": return "module-orphaned";
    }
  }
}

export class SummaryTreeItem extends vscode.TreeItem {
  constructor(fresh: number, stale: number, missing: number, orphaned: number) {
    const total = fresh + stale + missing + orphaned;
    super(`${total} modules`, vscode.TreeItemCollapsibleState.None);
    const parts = [`✓ ${fresh}`, `⚠ ${stale}`, `✗ ${missing}`];
    if (orphaned > 0) parts.push(`⊘ ${orphaned} deleted`);
    this.description = parts.join("  ");
    this.iconPath = new vscode.ThemeIcon("symbol-structure");
    this.contextValue = "summary";
  }
}

export class ArtifactTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    vscode.TreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private modules: ModuleInfo[] = [];

  update(modules: ModuleInfo[]): void {
    this.modules = modules;
    this._onDidChangeTreeData.fire();
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element) return [];

    if (this.modules.length === 0) {
      const empty = new vscode.TreeItem("No artifacts found");
      empty.description = "Run: Artifacto: Initialize Artifacts";
      empty.iconPath = new vscode.ThemeIcon("info");
      return [empty];
    }

    const fresh    = this.modules.filter((m) => m.status === "fresh").length;
    const stale    = this.modules.filter((m) => m.status === "stale").length;
    const missing  = this.modules.filter((m) => m.status === "missing").length;
    const orphaned = this.modules.filter((m) => m.status === "orphaned").length;

    const summary = new SummaryTreeItem(fresh, stale, missing, orphaned);

    const moduleItems = this.sortedModules().map(
      (m) => new ArtifactTreeItem(m, vscode.TreeItemCollapsibleState.None)
    );

    return [summary, ...moduleItems];
  }

  private sortedModules(): ModuleInfo[] {
    const priority: Record<ArtifactStatus, number> = {
      orphaned: 0,
      stale:    1,
      missing:  2,
      fresh:    3,
    };
    return [...this.modules].sort((a, b) => {
      const diff = priority[a.status] - priority[b.status];
      if (diff !== 0) return diff;
      return a.moduleName.localeCompare(b.moduleName);
    });
  }
}
