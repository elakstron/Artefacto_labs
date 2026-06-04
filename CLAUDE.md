# Artifacto — semantic context for Claude Code

This project uses **Artifacto** semantic artifacts.
These files exist so you don't have to grep or guess.

## MANDATORY: Read artifacts before doing anything

If `artifacts/_index.md` exists and you have NOT read it this session:
**Stop. Read it now. Then continue.**

Do NOT answer, do NOT write code, do NOT grep files until you have read `artifacts/_index.md`.

## What to read and when

### Every session — always

1. Read `artifacts/_index.md` — stack, entry point, critical modules, direction, what to avoid
2. Read `artifacts/.changes.jsonl` (last 10 lines) — what files changed recently
   - Entries with `"processed": false` = files changed since last Quick Refresh.
     The artifact for that file **may be stale** — do NOT rely on it without refreshing first.
   - If you see unprocessed entries for a file you are about to edit, tell the user:
     "There are unprocessed changes for `<file>`. Run `python artifacts/refresh.py` first."
   - Entries with `"processed": true` = already refreshed, artifact is current.
3. If `artifacts/trajectory.md` exists — read it (project roadmap)

### Before editing a file — always

Read `artifacts/modules/<filename>.json` if it exists. In order:

1. `dont_touch` — DO NOT change these. Non-negotiable.
2. `why` — intentional patterns. Do NOT "fix" them.
3. `known_risks` — warn user before touching anything listed here.
4. `changelog[0].next` — align your work with the intended next step.
5. `stale: true` → artifact may be outdated, verify against source.

## Contour — how much to read per task

**Fast** (bug fix, small edit): `_index.md` + `.changes.jsonl` + artifact of the file you'll touch

**Deep** (new feature, refactor): also read artifacts of all `dependencies`
listed in the target module's artifact, plus artifacts of `critical_modules`

Do NOT load ALL artifacts — only what the task needs.

## Before planning — refresh reminder

If there are unprocessed entries in `.changes.jsonl`, tell the user:
"Run `python artifacts/refresh.py` before we start — it updates stale artifacts (fast, log-driven)."

**Automated / no human present:** run directly:
```bash
python artifacts/refresh.py
```

This processes **only changed files** (reads `.changes.jsonl`, finds unprocessed entries).
Use `--all` only when you need to force-refresh everything:
```bash
python artifacts/refresh.py --all
```

## Artifact trust order

1. `trajectory.md` — overrides everything
2. `dont_touch` + `why` — overrides your judgment
3. `changelog[0].next` — guides next step
4. `.changes.jsonl` — shows what changed since last session
5. Source file — ground truth for actual behavior

## READ-ONLY ZONES — never write here

### artifacts/
NEVER create, edit, move, rename, or delete any file inside `artifacts/`.
Artifacts are updated by the Artifacto plugin only — automatically when source files change.

### .cursor/rules/
NEVER create or edit any `.mdc` rule file.
Rules are managed by the Artifacto plugin and the project owner.

### CLAUDE.md (this file)
NEVER edit or overwrite this file.

## Update flow

```
Source file changes → Artifacto plugin detects → plugin updates artifact
```

The agent never initiates artifact updates. If an artifact seems wrong:
tell the user to run `python artifacts/refresh.py` or click ⟳ Refresh in VS Code.

## After editing a file

Tell the user which artifact may need updating:
"Artifact for `<ModuleName>` may be stale. Run: `python artifacts/refresh.py`"

## End of every response — mandatory context report

Every response must end with this block (no exceptions):

```
READ: <comma-separated list of every file and artifact you read this turn>
TOKENS_EST: ~<sum of file sizes / 4>
```

Example:
```
READ: artifacts/_index.md, artifacts/modules/main.json, src/main.py
TOKENS_EST: ~1240
```

Rules:
- List EVERY file read this turn — source files, artifacts, rules, anything
- Estimate tokens as: sum of file sizes in bytes ÷ 4
- If you read no files: READ: none · TOKENS_EST: ~0
- Do NOT skip this block even for short responses
