# Changelog

## [0.34.0] — 2026-06-04

### Changed
- **Fully free** — all features (AI Fill, token report, file search, agent control) are now available to everyone at no cost
- **README** — removed Free vs Pro table; added Buy me a coffee section (PayPal: elakstron@gmail.com)

## [0.21.0] — 2026-05-29

### Changed
- **Control status bar** — three states: `Control: Strong` → `Basic` → `Off` (click cycles; actually removes rules)
- Settings: **`basicAgentControl`** + **`strongAgentControl`** (both default on); `autoAgentControl` = alias for strong
- Command **Set Control Level...** for explicit pick
- Control button **visible even with 0 modules** (empty projects)

## [0.20.9] — 2026-05-29

### Added
- **`artifacto-agent-control.mdc`** — always installed; minimum plan/confirm/stop control for Cursor Auto (works with empty projects)
- **`artifacto.autoAgentControl`** default **true** — extra-strict layer on top of minimum control

## [0.20.8] — 2026-05-29

### Added
- **`artifacto.autoInitOnOpen`** (default on) — auto-create/sync `artifacts/` on every project open, including **0 source files**
- **`artifacts/project_state.json`** — module count, empty flag, orphans, recent deletions
- **`artifacts/modules/_workspace.json`** — planning snapshot for empty or partial projects
- **`workspace_status`** block in `_index.md` updated each session

## [0.20.7] — 2026-05-29

### Changed
- **hideArtifactsInExplorer** — also sets `files.readonlyInclude` for artifacts (read-only in editor)
- **artifacto-disclosure.mdc** — do not open/read artifacts when answering meta questions; clarifies IDE vs AI limits

## [0.20.6] — 2026-05-29

### Added
- **`artifacto-disclosure.mdc`** — agent must give full *benefit-focused* answers about Artifacto but never reveal artifact contents, schemas, or internal build/search algorithms

## [0.20.5] — 2026-05-29

### Changed
- **Catalog search** — language-tolerant ranking (`scripts/catalog_search.py`): Ukrainian stemming, stopwords, weighted tokens (from Articles `category_classifier`)
- **`catalog.jsonl`** entries include prebuilt `index.stems` at catalog build (path + summary + artifact purpose — not live artifact typos)
- **`search_catalog.py`** — `--query` for full natural-language strings; `--min-score` threshold

## [0.20.4] — 2026-05-29

### Added
- **Health Check** — one-click fix for missing file catalog (builds `catalog.jsonl`, `search.py`, index section, `artifacto-catalog.mdc`)

### Fixed
- **`ensureIndexCatalogSection`** — works on legacy `_index.md` without yaml block; skips if `## File catalog` already present

## [0.20.3] — 2026-05-29

### Added
- **`artifacts/catalog.jsonl`** — machine-readable index of all tracked files (path, kind, hash, policy — no file contents)
- **`python artifacts/search.py`** — CLI search returns READ / DO NOT READ lists (no LLM, no repo grep)
- **`scripts/build_catalog.py`** / **`scripts/search_catalog.py`** — rebuild on Initialize and Quick Refresh
- **`artifacto-catalog.mdc`** — agent rule: use search for data/unknown paths
- Health Check reports catalog status

## [0.18.1] — 2026-05-29

### Fixed
- **`extract_artifacts.py`** — crash when building `entry_flows` for Python classes (`TypeError: string indices must be integers`); refresh of large `.py` modules works again

## [0.18.0] — 2026-05-29

### Added
- **`artifacto.autoAgentControl`** setting (default: off) — optional strict control rule for Cursor Auto / autonomous agent workflows
- **`artifacto-auto-agent-control.mdc`** — installed only when Auto Agent Control is enabled
- **Artifacto: Toggle Auto Agent Control** command
- Health Check shows Auto Agent Control status (enabled/disabled + rule file check)

### Changed
- Control workflow is now **opt-in** instead of always-on (`artifacto-stop-after-task.mdc` replaced; legacy file removed when disabled)

## [0.17.0] — 2026-05-29

### Added
- **`artifacto-stop-after-task.mdc`** — fourth Cursor rule enforcing controlled agent workflow (superseded in 0.18.0 by optional Auto Agent Control)

## [0.3.0] — 2026-05-25
- **`next` field** — tells the agent the intended next step for each module so it works in the same direction
- **`artifacts/trajectory.md`** — project-level direction file: current goals, active migrations, what NOT to do, modules being phased out
- **Git history collection** — new command "Collect Git History for Agent" gathers git log data without any API keys; the Cursor agent analyzes it directly
- Agent now reads `trajectory.md` first before any session, then `dont_touch` and `why` before editing

## [0.2.0] — 2026-05-25

### Added
- **`why` field** — explains non-obvious code patterns so the agent doesn't "fix" intentional workarounds
- **`dont_touch` field** — explicit list of lines, variables, or blocks the agent must not modify
- **`known_risks` field** — warns the agent about what can break before it makes changes
- Agent rules updated: `dont_touch` and `why` override agent judgment

## [0.1.0] — 2026-05-25

### Initial release
- Semantic artifact system for AI coding agents
- Per-module JSON artifacts with `purpose`, `entry_function`, `public_api`, `dependencies`, `contracts`
- Stale detection — artifacts marked stale when source files change
- Sidebar panel with green/yellow/grey module status indicators
- Status bar item showing live artifact health
- Auto-prompt on first project open (no artifacts yet)
- Commands: Initialize, Regenerate, Regenerate All, AI Fill, Refresh
- AI Fill via OpenAI or Anthropic API
- File watcher — automatic stale marking when files change
- `.cursor/rules/` integration — agent reads artifacts automatically
