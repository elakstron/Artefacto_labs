import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { getModuleStatus, ModuleInfo } from "./artifact.js";

const SUPPORTED_EXTENSIONS = new Set([
  ".py",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".vue", ".svelte",
  ".php",
  ".go", ".rs",
  ".java", ".kt", ".kts", ".scala",
  ".cs",
  ".c", ".cpp", ".cc", ".cxx", ".h", ".hpp",
  ".swift", ".dart",
  ".rb",
  ".sh", ".bash", ".zsh",
  ".lua",
  ".json", ".txt",
  ".md", ".yaml", ".yml", ".html",
]);

// JSON tooling configs to always skip (no useful semantic content)
const SKIP_FILENAMES = new Set([
  "package.json", "package-lock.json", "tsconfig.json", "tsconfig.node.json",
  ".eslintrc.json", "launch.json", "tasks.json", "settings.json",
]);

export async function scanWorkspace(
  workspaceRoot: string,
  artifactsDir: string,
  ignorePatterns: string[]
): Promise<ModuleInfo[]> {
  const includePattern = "**/*.{py,ts,tsx,js,jsx,mjs,cjs,vue,svelte,php,go,rs,java,kt,kts,scala,cs,c,cpp,cc,h,hpp,swift,dart,rb,sh,bash,zsh,lua,json,txt,md,yaml,yml,html}";
  const excludePattern = buildExcludePattern(ignorePatterns);

  const uris = await vscode.workspace.findFiles(includePattern, excludePattern);

  const results: ModuleInfo[] = [];

  for (const uri of uris) {
    const filePath = uri.fsPath;
    const ext = path.extname(filePath).toLowerCase();
    const fileName = path.basename(filePath);

    if (!SUPPORTED_EXTENSIONS.has(ext)) continue;
    if (filePath.endsWith(".d.ts")) continue;
    if (SKIP_FILENAMES.has(fileName)) continue;

    // For .txt — only include if it looks like a string table (not logs/readmes)
    if (ext === ".txt") {
      const lower = fileName.toLowerCase();
      if (lower.includes("log") || lower.includes("readme") || lower.includes("changelog")) {
        continue;
      }
    }

    // For .html — skip extremely large files (>2 MB = binary-like)
    if (ext === ".html") {
      try {
        const stat = fs.statSync(filePath);
        if (stat.size > 2 * 1024 * 1024) continue;
      } catch { /* ignore */ }
    }

    // For .json — skip large lang/translation files (>50 KB = likely a translation dictionary)
    if (ext === ".json") {
      try {
        const stat = fs.statSync(filePath);
        if (stat.size > 50 * 1024) continue; // skip files >50 KB
      } catch { /* ignore */ }
      // Skip files that are clearly i18n/lang dictionaries by name or path
      const dirName = path.basename(path.dirname(filePath)).toLowerCase();
      const lower = fileName.toLowerCase();
      if (
        dirName === "lang" || dirName === "i18n" || dirName === "locales" ||
        lower.startsWith("en.") || lower.startsWith("uk.") || lower.startsWith("ua.") ||
        lower.startsWith("ru.") || lower.startsWith("fr.") || lower.startsWith("de.") ||
        lower.startsWith("es.") || lower.startsWith("pl.") || lower.startsWith("pt.")
      ) {
        continue;
      }
    }

    const info = getModuleStatus(filePath, workspaceRoot, artifactsDir);
    results.push(info);
  }

  return results.sort((a, b) => a.moduleName.localeCompare(b.moduleName));
}

function buildExcludePattern(ignorePatterns: string[]): string {
  const defaults = [
    "**/artifacts/**",
    "**/node_modules/**",
    "**/__pycache__/**",
    "**/.venv/**",
    "**/venv/**",
    "**/dist/**",
    "**/build/**",
    "**/out/**",
    "**/.next/**",
    "**/target/**",
    "**/vendor/**",
    "**/.git/**",
    "**/*.d.ts",
  ];

  const all = [...new Set([...defaults, ...ignorePatterns])];
  return `{${all.join(",")}}`;
}

export function getConfig(): {
  artifactsDir: string;
  ignorePatterns: string[];
  autoDetectStale: boolean;
  basicAgentControl: boolean;
  strongAgentControl: boolean;
  /** @deprecated use strongAgentControl */
  autoAgentControl: boolean;
  hideArtifactsInExplorer: boolean;
  autoInitOnOpen: boolean;
  aiProvider: string;
  apiKey: string;
  aiModel: string;
} {
  const cfg = vscode.workspace.getConfiguration("artifacto");
  return {
    artifactsDir: cfg.get<string>("artifactsDir", "artifacts"),
    ignorePatterns: cfg.get<string[]>("ignorePatterns", []),
    autoDetectStale: cfg.get<boolean>("autoDetectStale", true),
    strongAgentControl:
      cfg.get<boolean>("strongAgentControl") ??
      cfg.get<boolean>("autoAgentControl", true),
    basicAgentControl: cfg.get<boolean>("basicAgentControl", true),
    autoAgentControl:
      cfg.get<boolean>("strongAgentControl") ??
      cfg.get<boolean>("autoAgentControl", true),
    hideArtifactsInExplorer: cfg.get<boolean>("hideArtifactsInExplorer", true),
    autoInitOnOpen: cfg.get<boolean>("autoInitOnOpen", true),
    aiProvider: cfg.get<string>("aiProvider", "none"),
    apiKey: cfg.get<string>("apiKey", ""),
    aiModel: cfg.get<string>("aiModel", ""),
  };
}
