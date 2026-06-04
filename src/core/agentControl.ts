import * as vscode from "vscode";

export type ControlLevel = "off" | "basic" | "strong";

export interface AgentControlSettings {
  basic: boolean;
  strong: boolean;
}

export function readAgentControlSettings(): AgentControlSettings {
  const cfg = vscode.workspace.getConfiguration("artifacto");
  const strong =
    cfg.get<boolean>("strongAgentControl") ??
    cfg.get<boolean>("autoAgentControl", true);
  const basic = cfg.get<boolean>("basicAgentControl", true);
  return { basic, strong };
}

export function controlLevel(settings: AgentControlSettings): ControlLevel {
  if (settings.basic && settings.strong) return "strong";
  if (settings.basic) return "basic";
  return "off";
}

/** Click cycle: Strong → Basic → Off → Strong */
export function nextControlLevel(current: ControlLevel): AgentControlSettings {
  switch (current) {
    case "strong":
      return { basic: true, strong: false };
    case "basic":
      return { basic: false, strong: false };
    case "off":
    default:
      return { basic: true, strong: true };
  }
}

export async function applyAgentControlSettings(
  settings: AgentControlSettings
): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("artifacto");
  await cfg.update("basicAgentControl", settings.basic, vscode.ConfigurationTarget.Workspace);
  await cfg.update("strongAgentControl", settings.strong, vscode.ConfigurationTarget.Workspace);
  await cfg.update("autoAgentControl", settings.strong, vscode.ConfigurationTarget.Workspace);
}

export function controlStatusBarLabel(level: ControlLevel): {
  text: string;
  tooltip: string;
  warning: boolean;
} {
  switch (level) {
    case "strong":
      return {
        text: "$(shield) Control: Strong",
        tooltip:
          "Artifacto: strong + basic control ON — click to switch to Basic only",
        warning: true,
      };
    case "basic":
      return {
        text: "$(shield) Control: Basic",
        tooltip:
          "Artifacto: basic control ON — click to turn control OFF",
        warning: false,
      };
    case "off":
    default:
      return {
        text: "$(shield-x) Control: Off",
        tooltip:
          "Artifacto: agent control OFF — click to enable Strong (basic + strict)",
        warning: false,
      };
  }
}

export function controlLevelLabelUk(level: ControlLevel): string {
  switch (level) {
    case "strong":
      return "Сильний (базовий + суворий)";
    case "basic":
      return "Базовий";
    case "off":
    default:
      return "Вимкнено";
  }
}
