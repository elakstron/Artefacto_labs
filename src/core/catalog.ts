import * as fs from "fs";
import * as path from "path";
import * as cp from "child_process";

export function findCatalogScript(workspaceRoot: string): string | undefined {
  const extensionRoot = path.resolve(__dirname, "..", "..");
  const candidates = [
    path.join(extensionRoot, "scripts", "build_catalog.py"),
    path.join(workspaceRoot, "scripts", "build_catalog.py"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

export function findSearchScript(workspaceRoot: string): string | undefined {
  const extensionRoot = path.resolve(__dirname, "..", "..");
  const candidates = [
    path.join(extensionRoot, "scripts", "search_catalog.py"),
    path.join(workspaceRoot, "scripts", "search_catalog.py"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

export function runBuildCatalog(
  workspaceRoot: string,
  artifactsDir: string
): Promise<boolean> {
  const scriptPath = findCatalogScript(workspaceRoot);
  if (!scriptPath) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    const proc = cp.spawn(
      "python",
      [scriptPath, "--dir", workspaceRoot, "--artifacts-dir", artifactsDir],
      { cwd: workspaceRoot }
    );
    proc.on("close", (code) => resolve(code === 0));
    proc.on("error", () => resolve(false));
  });
}

export function getCatalogPath(workspaceRoot: string, artifactsDir: string): string {
  return path.join(workspaceRoot, artifactsDir, "catalog.jsonl");
}

export function catalogExists(workspaceRoot: string, artifactsDir: string): boolean {
  return fs.existsSync(getCatalogPath(workspaceRoot, artifactsDir));
}
