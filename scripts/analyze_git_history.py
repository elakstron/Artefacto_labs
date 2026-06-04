#!/usr/bin/env python3
"""
analyze_git_history.py — Collect git history and save for AI agent analysis.

No API keys needed. The Cursor AI agent reads the output and does the analysis.

Usage:
    python scripts/analyze_git_history.py
    python scripts/analyze_git_history.py --file src/module.py
    python scripts/analyze_git_history.py --all
"""

import os
import sys
import json
import argparse
import subprocess
from pathlib import Path
from datetime import datetime


IGNORE_DIRS = {"node_modules", "__pycache__", ".venv", "venv", "dist", "build", "scripts", "out"}
SOURCE_EXTENSIONS = {".py", ".ts", ".js", ".go", ".rs", ".java", ".cs", ".rb", ".tsx", ".jsx"}


def run_git(args: list[str], cwd: Path) -> str:
    result = subprocess.run(
        ["git"] + args,
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return result.stdout.strip()


def get_file_log(filepath: Path, project_dir: Path, max_commits: int = 15) -> str:
    return run_git(
        [
            "log",
            "--follow",
            f"--max-count={max_commits}",
            "--pretty=format:  [%ad] %s%n%b",
            "--date=short",
            "--",
            str(filepath.relative_to(project_dir)).replace("\\", "/"),
        ],
        project_dir,
    )


def get_project_log(project_dir: Path, max_commits: int = 60) -> str:
    return run_git(
        [
            "log",
            f"--max-count={max_commits}",
            "--pretty=format:[%ad] %an: %s",
            "--date=short",
        ],
        project_dir,
    )


def get_changed_files_stats(project_dir: Path) -> str:
    return run_git(["diff", "--stat", "HEAD~10..HEAD"], project_dir)


def collect_for_file(filepath: Path, project_dir: Path, artifacts_dir: Path) -> dict:
    stem = filepath.stem
    artifact_path = artifacts_dir / "modules" / f"{stem}.json"

    artifact_exists = artifact_path.exists()
    current_changelog = []
    if artifact_exists:
        with open(artifact_path, encoding="utf-8") as f:
            data = json.load(f)
            current_changelog = data.get("changelog", [])

    log = get_file_log(filepath, project_dir)

    return {
        "file": str(filepath.relative_to(project_dir)).replace("\\", "/"),
        "artifact_path": str(artifact_path.relative_to(project_dir)).replace("\\", "/"),
        "has_artifact": artifact_exists,
        "existing_changelog_entries": len(current_changelog),
        "git_log": log or "No git history for this file",
    }


def find_source_files(project_dir: Path) -> list[Path]:
    files = []
    for root, dirs, filenames in os.walk(project_dir):
        dirs[:] = [d for d in dirs if d not in IGNORE_DIRS and not d.startswith(".")]
        for name in filenames:
            p = Path(root) / name
            if p.suffix in SOURCE_EXTENSIONS:
                files.append(p)
    return files


def save_collection(data: dict, output_path: Path):
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    print(f"\nSaved to: {output_path}")


def main():
    parser = argparse.ArgumentParser(
        description="Collect git history for Cursor AI agent analysis (no API keys needed)"
    )
    parser.add_argument("--file", type=str, help="Collect history for a single file")
    parser.add_argument("--all", action="store_true", help="Collect history for all modules")
    parser.add_argument("--trajectory", action="store_true", help="Collect project-level history")
    parser.add_argument("--dir", default=".", help="Project root directory")
    args = parser.parse_args()

    project_dir = Path(args.dir).resolve()
    artifacts_dir = project_dir / "artifacts"
    output_dir = artifacts_dir / ".git_analysis"
    output_dir.mkdir(parents=True, exist_ok=True)

    if not (project_dir / ".git").exists():
        print("ERROR: Not a git repository.")
        sys.exit(1)

    if args.trajectory or (not args.file and not args.all):
        print("Collecting project-level git history...")
        project_log = get_project_log(project_dir)
        changed_stats = get_changed_files_stats(project_dir)

        data = {
            "_instructions_for_agent": (
                "Read this file and update artifacts/trajectory.md. "
                "Analyze the git history to identify: current direction, active migrations, "
                "what NOT to do, modules being phased out, and next quarter goals. "
                "Write in plain language a developer can understand."
            ),
            "collected_at": datetime.utcnow().isoformat() + "Z",
            "project_log": project_log or "No git history",
            "recent_changes_stats": changed_stats or "No recent changes",
        }

        output_path = output_dir / "trajectory_raw.json"
        save_collection(data, output_path)
        print("\nNext step — ask Cursor agent:")
        print(f'  @{output_path.relative_to(project_dir)} @artifacts/trajectory.md')
        print('  "Analyze the git history and update trajectory.md"')

    elif args.file:
        filepath = Path(args.file).resolve()
        print(f"Collecting history for: {filepath.name}")
        data = collect_for_file(filepath, project_dir, artifacts_dir)
        data["_instructions_for_agent"] = (
            f"Read this file and update {data['artifact_path']}. "
            "Add changelog entries based on the git log. Fill: change, why, next."
        )
        output_path = output_dir / f"{filepath.stem}_history.json"
        save_collection({"collected_at": datetime.utcnow().isoformat() + "Z", **data}, output_path)
        print("\nNext step — ask Cursor agent:")
        print(f'  @{output_path.relative_to(project_dir)}')
        print(f'  "Update the changelog in {data["artifact_path"]}"')

    elif args.all:
        files = find_source_files(project_dir)
        print(f"Collecting history for {len(files)} files...")
        all_data = []
        for filepath in files:
            item = collect_for_file(filepath, project_dir, artifacts_dir)
            if item["git_log"] != "No git history for this file":
                all_data.append(item)

        data = {
            "_instructions_for_agent": (
                "Read this file. For each module, add changelog entries to its artifact JSON. "
                "Fill change, why, and next fields based on git log. "
                "Focus on semantic meaning — what changed and where it's heading."
            ),
            "collected_at": datetime.utcnow().isoformat() + "Z",
            "modules": all_data,
        }
        output_path = output_dir / "all_history.json"
        save_collection(data, output_path)
        print("\nNext step — ask Cursor agent:")
        print(f'  @{output_path.relative_to(project_dir)}')
        print('  "Update changelogs for all modules based on git history"')


if __name__ == "__main__":
    main()
