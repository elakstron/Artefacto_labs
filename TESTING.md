# Testing Checklist

Test each item before publishing. Mark ✓ when confirmed working.

---

## Installation

- [ ] Install from VSIX: `cursor --install-extension artifacto-0.3.0.vsix`
- [ ] Restart Cursor — status bar shows "Artifacto: not initialized"
- [ ] Open a project folder — status bar updates

---

## Auto-prompt on new project

- [ ] Open a folder with NO `artifacts/` directory
- [ ] Wait 1-2 seconds — notification appears: "Initialize to improve AI agent context?"
- [ ] Click **Initialize** — artifacts created, status bar updates
- [ ] Click **Later** — nothing happens, no crash

---

## Initialize

- [ ] `Ctrl+Shift+P` → `Artifacto: Initialize Artifacts`
- [ ] Progress bar shows scanning
- [ ] `artifacts/modules/` folder created with `.json` files
- [ ] `artifacts/_index.md` created
- [ ] Status bar updates with module count

---

## Sidebar panel

- [ ] Artifacto icon visible in left activity bar
- [ ] Modules listed with correct icons:
  - 🟢 green = fresh (hash matches)
  - 🟡 yellow = stale (file changed)
  - ⚪ grey = missing artifact
- [ ] Summary row shows correct counts: `✓ N  ⚠ N`
- [ ] Click module → opens artifact JSON file

---

## Stale detection

- [ ] Edit any source file and save
- [ ] Within seconds: yellow notification "file changed — artifact marked stale"
- [ ] Sidebar updates — module turns yellow
- [ ] Status bar updates to show warning count

---

## Regenerate

- [ ] Open a source file
- [ ] `Ctrl+Shift+P` → `Artifacto: Regenerate Artifact for Current File`
- [ ] Artifact hash updated, marked stale with reason
- [ ] `Artifacto: Regenerate All Artifacts` — processes all files, shows count

---

## AI Fill (requires API key)

- [ ] Set `artifacto.aiProvider` = `openai` or `anthropic`
- [ ] Set `artifacto.apiKey` = your key
- [ ] Run `Artifacto: AI Fill Stale Artifacts`
- [ ] Stale artifacts get `purpose`, `entry_function`, `public_api`, `dependencies`, `why`, `dont_touch`, `known_risks`, `changelog` filled
- [ ] `stale` set to `false` after fill
- [ ] Without API key — shows "Open Settings" prompt, no crash

---

## Git History Collection (no API key needed)

- [ ] Project must be a git repo (`git init` if not)
- [ ] Click history icon in Artifacto panel
- [ ] Choose "Project trajectory" → file saved to `artifacts/.git_analysis/`
- [ ] Click "Open File" → file opens in editor
- [ ] Ask Cursor agent: "@this file analyze and update trajectory.md"
- [ ] Agent updates `artifacts/trajectory.md`

---

## Cursor agent behavior (with .cursor/rules/)

- [ ] Open new chat in Cursor
- [ ] Ask: "edit the search function"
- [ ] Agent reads `artifacts/trajectory.md` first (check agent response)
- [ ] Agent reads module artifact before editing
- [ ] If artifact has `dont_touch` — agent mentions it before editing
- [ ] If artifact is stale — agent warns before using it

## Auto Agent Control (optional, `artifacto.autoAgentControl`)

- [ ] Default off — only 3 core rules installed
- [ ] Toggle command enables setting and creates `artifacto-auto-agent-control.mdc`
- [ ] Health Check shows "Auto Agent Control: enabled / disabled"
- [ ] With control ON: agent outputs plan + allowed files before editing
- [ ] With control ON: agent asks before making changes
- [ ] With control ON: after task — verify block only, no auto-fix
- [ ] Toggle OFF removes `artifacto-auto-agent-control.mdc` (and legacy `artifacto-stop-after-task.mdc`)

---

## Settings

- [ ] `Ctrl+,` → search "artifacto"
- [ ] All settings visible: aiProvider, apiKey, aiModel, autoDetectStale, autoAgentControl, ignorePatterns, artifactsDir
- [ ] Change `autoDetectStale` to false → file watcher stops (no stale notifications)
- [ ] Change `artifactsDir` → artifacts stored in new location

---

## Edge cases

- [ ] Open Cursor with no folder — no crash, status bar shows "Artifacto"
- [ ] Run Initialize on empty folder (no source files) — message "No source files found"
- [ ] Run AI Fill with no stale artifacts — message "Everything is up to date"
- [ ] Artifact JSON manually corrupted — extension doesn't crash, shows as missing

---

## Performance

- [ ] Project with 50+ files — Initialize completes in under 30 seconds
- [ ] Sidebar loads without freezing the editor
- [ ] File watcher doesn't cause CPU spike during normal editing
