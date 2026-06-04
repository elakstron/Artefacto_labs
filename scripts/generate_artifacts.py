#!/usr/bin/env python3
"""
generate_artifacts.py — Regenerate artifacts for changed or all files.

Usage:
    python scripts/generate_artifacts.py --all
    python scripts/generate_artifacts.py --file src/module.py
    python scripts/generate_artifacts.py --changed-only   (used by git hook)
"""

import os
import sys
import json
import hashlib
import argparse
import subprocess
from pathlib import Path
from datetime import datetime


IGNORE_DIRS = {
    ".git", "__pycache__", "node_modules", ".venv", "venv",
    "env", "dist", "build", ".next", "target", "vendor",
}

SUPPORTED_EXTENSIONS = {
    ".py", ".ts", ".js", ".go", ".rs", ".java", ".cs", ".rb",
}


def get_file_hash(filepath: Path) -> str:
    sha256 = hashlib.sha256()
    with open(filepath, "rb") as f:
        sha256.update(f.read())
    return sha256.hexdigest()[:16]


def get_current_commit(project_dir: Path) -> str:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=project_dir,
            capture_output=True,
            text=True,
        )
        return result.stdout.strip() or "no-git"
    except Exception:
        return "no-git"


def get_changed_files(project_dir: Path) -> list[Path]:
    """Get files changed in the last commit."""
    try:
        result = subprocess.run(
            ["git", "diff-tree", "--no-commit-id", "-r", "--name-only", "HEAD"],
            cwd=project_dir,
            capture_output=True,
            text=True,
        )
        files = []
        for line in result.stdout.strip().splitlines():
            filepath = project_dir / line
            if filepath.exists() and filepath.suffix in SUPPORTED_EXTENSIONS:
                files.append(filepath)
        return files
    except Exception:
        return []


def load_artifact(artifact_path: Path) -> dict | None:
    if not artifact_path.exists():
        return None
    with open(artifact_path, "r", encoding="utf-8") as f:
        return json.load(f)


def mark_stale(artifact_path: Path, reason: str):
    artifact = load_artifact(artifact_path)
    if artifact:
        artifact["stale"] = True
        artifact["stale_reason"] = reason
        with open(artifact_path, "w", encoding="utf-8") as f:
            json.dump(artifact, f, indent=2, ensure_ascii=False)
        print(f"  MARKED STALE: {artifact_path.name} — {reason}")


def regenerate_artifact(filepath: Path, project_dir: Path, commit: str):
    artifacts_dir = project_dir / "artifacts" / "modules"
    artifact_path = artifacts_dir / f"{filepath.stem}.json"
    relative_path = str(filepath.relative_to(project_dir)).replace("\\", "/")

    current_hash = get_file_hash(filepath)

    existing = load_artifact(artifact_path)
    if existing:
        if existing.get("file_hash") == current_hash and not existing.get("stale"):
            print(f"  UNCHANGED: {artifact_path.name}")
            return

        # Preserve manually written fields, update metadata
        existing["file_hash"] = current_hash
        existing["generated_from_commit"] = commit
        existing["generated_at"] = datetime.utcnow().isoformat() + "Z"
        existing["stale"] = True
        existing["stale_reason"] = "file changed — review and update artifact fields"
        updated = existing
        action = "UPDATED (marked stale)"
    else:
        # New file — create skeleton
        module_name = "".join(w.capitalize() for w in filepath.stem.split("_"))
        updated = {
            "module": module_name,
            "file": relative_path,
            "purpose": f"<!-- Describe what {module_name} does -->",
            "entry_function": "<!-- main_function(param: Type) -> ReturnType -->",
            "public_api": ["<!-- list public functions/methods here -->"],
            "dependencies": ["<!-- list module dependencies here -->"],
            "contracts": {
                "input": "<!-- expected input -->",
                "output": "<!-- returned output -->",
                "side_effects": "<!-- none -->"
            },
            "notes": "<!-- non-obvious behavior -->",
            "generated_from_commit": commit,
            "file_hash": current_hash,
            "generated_at": datetime.utcnow().isoformat() + "Z",
            "stale": False,
        }
        action = "CREATED"

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    with open(artifact_path, "w", encoding="utf-8") as f:
        json.dump(updated, f, indent=2, ensure_ascii=False)
    print(f"  {action}: {artifact_path.name}")


def update_index_stale_status(project_dir: Path):
    """Scan artifacts and update stale count in _index.md."""
    artifacts_dir = project_dir / "artifacts" / "modules"
    index_path = project_dir / "artifacts" / "_index.md"

    if not index_path.exists():
        return

    stale = []
    for artifact_file in artifacts_dir.glob("*.json"):
        if artifact_file.name == "example_module.json":
            continue
        artifact = load_artifact(artifact_file)
        if artifact and artifact.get("stale"):
            stale.append(artifact.get("module", artifact_file.stem))

    content = index_path.read_text(encoding="utf-8")

    import re
    stale_str = ", ".join(stale) if stale else "none"
    content = re.sub(
        r"- Stale artifacts:.*",
        f"- Stale artifacts: {stale_str}",
        content,
    )
    content = re.sub(
        r"- Last full regeneration:.*",
        f"- Last full regeneration: {datetime.utcnow().strftime('%Y-%m-%d %H:%M')} UTC",
        content,
    )
    index_path.write_text(content, encoding="utf-8")
    if stale:
        print(f"\nIndex updated. Stale artifacts: {stale_str}")


def main():
    parser = argparse.ArgumentParser(description="Regenerate semantic artifacts")
    parser.add_argument("--all", action="store_true", help="Regenerate all artifacts")
    parser.add_argument("--file", type=str, help="Regenerate artifact for specific file")
    parser.add_argument("--changed-only", action="store_true", help="Only changed files (git hook mode)")
    args = parser.parse_args()

    project_dir = Path(".").resolve()
    commit = get_current_commit(project_dir)

    if args.file:
        filepath = Path(args.file).resolve()
        print(f"Regenerating artifact for: {filepath}")
        regenerate_artifact(filepath, project_dir, commit)

    elif args.changed_only:
        changed = get_changed_files(project_dir)
        if not changed:
            print("No relevant files changed.")
            return
        print(f"Regenerating artifacts for {len(changed)} changed file(s):")
        for f in changed:
            regenerate_artifact(f, project_dir, commit)

    elif args.all:
        print("Regenerating all artifacts...")
        count = 0
        for root, dirs, files in os.walk(project_dir):
            dirs[:] = [d for d in dirs if d not in IGNORE_DIRS]
            scripts_dir = project_dir / "scripts"
            if Path(root) == scripts_dir:
                continue
            for file in files:
                filepath = Path(root) / file
                if filepath.suffix in SUPPORTED_EXTENSIONS:
                    regenerate_artifact(filepath, project_dir, commit)
                    count += 1
        print(f"\nProcessed {count} files.")

    else:
        parser.print_help()
        sys.exit(1)

    update_index_stale_status(project_dir)


if __name__ == "__main__":
    main()
