#!/usr/bin/env python3
"""
extract_artifacts.py — Auto-fill artifact fields from source code.
No AI, no API keys. Pure regex + AST parsing.

Supports: Python, TypeScript, JavaScript, Go, Java

Usage:
    python scripts/extract_artifacts.py --file src/module.py
    python scripts/extract_artifacts.py --all
    python scripts/extract_artifacts.py --dir /path/to/project --all
"""

import os
import re
import ast
import sys
import json
import hashlib
import argparse
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from datetime import datetime


IGNORE_DIRS = {
    "node_modules", "__pycache__", ".venv", "venv",
    "dist", "build", "out", ".next", "target", "vendor",
    "artifacts", ".git", ".cursor", "migrations",
}
SOURCE_EXTENSIONS = {
    # Python
    ".py",
    # JavaScript / TypeScript
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    # Web frameworks
    ".vue", ".svelte",
    # PHP
    ".php",
    # Go
    ".go",
    # Rust
    ".rs",
    # Java / Kotlin / Scala
    ".java", ".kt", ".kts", ".scala",
    # C#
    ".cs",
    # C / C++
    ".c", ".cpp", ".cc", ".cxx", ".h", ".hpp",
    # Swift / Dart
    ".swift", ".dart",
    # Ruby
    ".rb",
    # Shell
    ".sh", ".bash", ".zsh",
    # Lua
    ".lua",
    # Data / config
    ".json", ".txt",
    # Docs / project config
    ".md", ".yaml", ".yml",
}

PLACEHOLDER_RE = re.compile(r"<!--.*?-->")

STDLIB = {
    "os", "sys", "re", "json", "ast", "io", "math", "time", "datetime",
    "typing", "pathlib", "collections", "itertools", "functools",
    "hashlib", "logging", "copy", "abc", "enum", "dataclasses",
    "contextlib", "threading", "subprocess", "shutil", "tempfile",
    "unittest", "traceback", "inspect", "random", "string", "struct",
    "socket", "select", "signal", "weakref", "gc", "platform",
    "queue", "heapq", "bisect", "array", "decimal", "fractions",
    "statistics", "textwrap", "pprint", "warnings", "types",
    "pickle", "shelve", "csv", "configparser", "argparse", "getopt",
    "tkinter", "ctypes", "multiprocessing", "concurrent",
}


def is_placeholder(value) -> bool:
    if isinstance(value, str):
        return bool(PLACEHOLDER_RE.search(value)) or value.strip() == ""
    if isinstance(value, list):
        return len(value) == 0 or all(is_placeholder(v) for v in value)
    return False


def synthesize_purpose(filepath: Path, entry_function: str, dependencies: list) -> str:
    """
    Generate a human-readable purpose from file path and entry point when no docstring exists.
    Converts snake_case / CamelCase names into plain English phrases.
    """
    import re as _re

    def snake_to_words(s: str) -> str:
        # Remove trailing type hints / class markers before conversion
        s = _re.sub(r"\(.*", "", s).strip()
        s = _re.sub(r"\s*#.*", "", s).strip()
        s = _re.sub(r"^(class|def|const|function|export)\s+", "", s).strip()
        # camelCase / PascalCase → words
        s = _re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", s)
        s = _re.sub(r"([a-z\d])([A-Z])", r"\1 \2", s)
        # snake_case → words
        s = s.replace("_", " ").strip()
        return s.lower()

    stem = filepath.stem  # e.g. "article_repository"
    parent = filepath.parent.name  # e.g. "storage"
    ext = filepath.suffix.lower()

    # Prefer entry_function name over stem when it's meaningful
    entry_clean = str(entry_function).strip()
    entry_words = snake_to_words(entry_clean) if entry_clean and entry_clean not in ("module", "if", "") else ""
    stem_words = snake_to_words(stem)

    # Build layer hint from directory name
    LAYER_HINTS = {
        "models": "data model", "model": "data model",
        "routes": "API route handler", "router": "API route handler",
        "controllers": "controller", "controller": "controller",
        "services": "service", "service": "service",
        "repository": "data repository", "repositories": "data repository",
        "storage": "storage layer",
        "utils": "utility helpers", "helpers": "utility helpers",
        "middleware": "middleware",
        "migrations": "database migration",
        "components": "UI component", "component": "UI component",
        "hooks": "React hook",
        "pages": "page",
        "api": "API endpoint",
        "jobs": "background job",
        "tasks": "task",
        "scripts": "utility script",
        "tests": "tests", "test": "tests",
        "schemas": "data schema", "schema": "data schema",
    }

    layer = LAYER_HINTS.get(parent.lower(), "")

    # Special: React/TSX components
    if ext in (".tsx", ".jsx"):
        component_name = _re.sub(r"([a-z])([A-Z])", r"\1 \2", stem)
        return f"{component_name} UI component"

    # Special: __init__ files
    if stem == "__init__":
        pkg = filepath.parent.name
        return f"{pkg.replace('_', ' ').title()} package initializer"

    # Special: migration files
    if _re.match(r"^\d{4}_", stem):
        desc = snake_to_words(stem)
        return f"Database migration — {desc}"

    # Compose: entry_words + layer context
    if entry_words and layer:
        return f"{entry_words.capitalize()} ({layer})"
    if entry_words:
        return entry_words.capitalize()
    if layer:
        return f"{stem_words.capitalize()} ({layer})"

    return stem_words.capitalize()


# ── Python extractor ──────────────────────────────────────────────────────────

class PythonAnalyzer(ast.NodeVisitor):
    """Deep AST analysis: classes, threads, protocols, data flow."""

    def __init__(self, source_lines: list[str]):
        self.lines = source_lines
        self.classes: list[dict] = []
        self.top_functions: list[dict] = []
        self.imports: set[str] = set()
        self.constants: list[str] = []
        self.detected_patterns: list[str] = []
        self._in_class = False
        self._current_class: dict | None = None

    def visit_Import(self, node):
        for alias in node.names:
            self.imports.add(alias.name.split(".")[0])
        self.generic_visit(node)

    def visit_ImportFrom(self, node):
        if node.module:
            self.imports.add(node.module.split(".")[0])
        self.generic_visit(node)

    def visit_Assign(self, node):
        # Capture module-level constants: VID, PID, EP_IN, BAUD, etc.
        if not self._in_class:
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id.isupper():
                    try:
                        val = ast.unparse(node.value)
                        self.constants.append(f"{target.id} = {val}")
                    except Exception:
                        pass
        self.generic_visit(node)

    def visit_ClassDef(self, node):
        bases = []
        for b in node.bases:
            try:
                bases.append(ast.unparse(b))
            except Exception:
                pass

        docstring = self._get_docstring(node)
        methods = self._extract_class_methods(node)
        patterns = self._detect_class_patterns(node, bases)

        cls_info = {
            "name": node.name,
            "bases": bases,
            "line": node.lineno,
            "docstring": docstring,
            "methods": methods,
            "patterns": patterns,
        }
        self.classes.append(cls_info)
        self.detected_patterns.extend(p for p in patterns if p not in self.detected_patterns)

        prev = self._in_class
        prev_cls = self._current_class
        self._in_class = True
        self._current_class = cls_info
        self.generic_visit(node)
        self._in_class = prev
        self._current_class = prev_cls

    def visit_FunctionDef(self, node):
        if not self._in_class and not node.name.startswith("_"):
            sig = _build_python_sig(node)
            doc = self._get_docstring(node)
            self.top_functions.append({"sig": sig, "doc": doc, "line": node.lineno})
        self.generic_visit(node)

    visit_AsyncFunctionDef = visit_FunctionDef

    def _get_docstring(self, node) -> str:
        if (
            node.body
            and isinstance(node.body[0], ast.Expr)
            and isinstance(node.body[0].value, ast.Constant)
            and isinstance(node.body[0].value.value, str)
        ):
            return node.body[0].value.value.strip().split("\n")[0][:200]
        return ""

    def _extract_class_methods(self, node) -> list[str]:
        methods = []
        for item in ast.walk(node):
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                # Include __init__, run, start, stop, and all public methods
                if not item.name.startswith("__") or item.name in ("__init__",):
                    if not item.name.startswith("_") or item.name == "__init__":
                        methods.append(_build_python_sig(item))
        return methods[:12]

    def _detect_class_patterns(self, node, bases: list[str]) -> list[str]:
        patterns = []
        source_chunk = "\n".join(self.lines[node.lineno - 1: node.end_lineno])

        # Threading
        if any("Thread" in b for b in bases):
            patterns.append("threading: extends Thread")
        if "daemon" in source_chunk and "True" in source_chunk:
            patterns.append("threading: daemon=True")
        if "threading.Lock" in source_chunk or "Lock()" in source_chunk:
            patterns.append("threading: uses Lock")

        # USB
        if "usb.core" in source_chunk or "EP_OUT" in source_chunk or "EP_IN" in source_chunk:
            patterns.append("protocol: USB bulk (libusb/usb.core)")
        if "dev.write" in source_chunk and ("EP_OUT" in source_chunk or "0x01" in source_chunk):
            patterns.append("protocol: USB write → EP_OUT")
        if "dev.read" in source_chunk and ("EP_IN" in source_chunk or "0x81" in source_chunk):
            patterns.append("protocol: USB read ← EP_IN")

        # HID
        if "hid.device" in source_chunk or "hid.Device" in source_chunk:
            patterns.append("protocol: HID (hidapi)")
        if ".read(64)" in source_chunk or ".read(32)" in source_chunk:
            patterns.append("protocol: HID read 64-byte reports")

        # Serial
        if "serial.Serial" in source_chunk or "SerialException" in source_chunk:
            patterns.append("protocol: Serial (pyserial)")
        if "serial.read(" in source_chunk or ".readline()" in source_chunk:
            patterns.append("protocol: Serial read bytes")

        # Queue / data flow
        if "queue.Queue" in source_chunk or "Queue()" in source_chunk:
            patterns.append("data-flow: uses queue.Queue")
        if ".put(" in source_chunk:
            patterns.append("data-flow: produces → queue.put()")
        if ".get(" in source_chunk and "queue" in source_chunk.lower():
            patterns.append("data-flow: consumes ← queue.get()")

        # Tkinter
        if "after(" in source_chunk and ("tk." in source_chunk or "tkinter" in source_chunk):
            patterns.append("ui: Tkinter after() polling loop")
        if "StringVar" in source_chunk or "DoubleVar" in source_chunk:
            patterns.append("ui: Tkinter StringVar/DoubleVar bindings")

        # SCPI / instrument commands
        if "SCPI" in source_chunk or "HEAD?" in source_chunk or "CH1?" in source_chunk:
            patterns.append("protocol: SCPI commands")
        if '\\r\\n"' in source_chunk or '"\\r\\n' in source_chunk:
            patterns.append("protocol: CRLF-terminated commands")

        return patterns


def extract_python(source: str, filepath: Path) -> dict:
    lines = source.splitlines()
    result = {
        "purpose": "",
        "entry_function": "",
        "entry_flows": [],
        "public_api": [],
        "dependencies": [],
        "prompt_locations": [],
        "token_controls": [],
        "notes": "",
        "contracts": {"input": "", "output": "", "side_effects": ""},
        "why": {},
    }

    try:
        tree = ast.parse(source)
    except SyntaxError:
        return result

    # Module docstring → purpose
    if (
        tree.body
        and isinstance(tree.body[0], ast.Expr)
        and isinstance(tree.body[0].value, ast.Constant)
        and isinstance(tree.body[0].value.value, str)
    ):
        docstring = tree.body[0].value.value.strip()
        result["purpose"] = docstring.split("\n")[0][:200]

    analyzer = PythonAnalyzer(lines)
    analyzer.visit(tree)

    # Build public_api: classes first (with base + key methods), then top functions
    api_entries = []

    for cls in analyzer.classes:
        if cls["name"].startswith("_"):
            continue
        entry = f"class {cls['name']}"
        if cls["bases"]:
            entry += f"({', '.join(cls['bases'])})"
        entry += f"  # line {cls['line']}"
        if cls["docstring"]:
            entry += f" — {cls['docstring'][:80]}"
        api_entries.append(entry)

        # Key methods of each class
        for m in cls["methods"][:4]:
            api_entries.append(f"  {cls['name']}.{m}")

    for fn in analyzer.top_functions[:8]:
        api_entries.append(fn["sig"])

    result["public_api"] = api_entries[:20]
    if api_entries:
        result["entry_function"] = api_entries[0]

    # Purpose fallback: use first class docstring
    if not result["purpose"] and analyzer.classes:
        first_cls = analyzer.classes[0]
        if first_cls["docstring"]:
            result["purpose"] = f"{first_cls['name']}: {first_cls['docstring']}"

    # Dependencies (external only)
    result["dependencies"] = sorted(analyzer.imports - STDLIB)[:20]

    # Notes: detected patterns
    notes_parts = []
    if analyzer.detected_patterns:
        notes_parts.append("Detected patterns: " + "; ".join(analyzer.detected_patterns))
    if analyzer.constants:
        notes_parts.append("Key constants: " + ", ".join(analyzer.constants[:6]))
    result["notes"] = " | ".join(notes_parts)

    # Contracts: infer from patterns
    protocols = [p for p in analyzer.detected_patterns if p.startswith("protocol:")]
    data_flows = [p for p in analyzer.detected_patterns if p.startswith("data-flow:")]
    if protocols:
        result["contracts"]["input"] = "; ".join(protocols)
    if data_flows:
        result["contracts"]["output"] = "; ".join(data_flows)

    # why: fill from threading/protocol patterns that explain design
    why = {}
    for cls in analyzer.classes:
        if any("Thread" in p for p in cls["patterns"]):
            why[f"{cls['name']}.run()"] = "runs in background thread — do not call directly, use start()"
        if any("daemon" in p for p in cls["patterns"]):
            why[f"{cls['name']} daemon=True"] = "dies with main thread — intentional, no cleanup needed"
    if why:
        result["why"] = why

    # ── Prompt locations (LLM/AI projects) ────────────────────────────────────
    _PROMPT_KEYWORDS = re.compile(
        r"(?:system_prompt|system_text|prompt_template|instructions?|user_prompt|"
        r"assistant_prompt|chat_template|message_template|llm_prompt|ai_prompt)",
        re.IGNORECASE,
    )
    prompt_locs = []
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        if _PROMPT_KEYWORDS.search(stripped) and ("=" in stripped or ":" in stripped):
            # Extract variable name
            var_match = re.match(r"(?:self\.)?(\w+)\s*[=:]", stripped)
            var = var_match.group(1) if var_match else stripped[:40]
            prompt_locs.append(f"{var} @ line {i}")
        if len(prompt_locs) >= 10:
            break
    if prompt_locs:
        result["prompt_locations"] = prompt_locs

    # ── Token controls ─────────────────────────────────────────────────────────
    _TOKEN_KEYWORDS = re.compile(
        r"(?:max_tokens?|max_output_tokens?|token_limit|context_limit|"
        r"max_length|chunk_size|truncate_at|temperature|top_p)",
        re.IGNORECASE,
    )
    token_ctrls = []
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        if _TOKEN_KEYWORDS.search(stripped) and ("=" in stripped):
            var_match = re.match(r"(?:self\.)?(\w+)\s*=\s*(.{1,30})", stripped)
            if var_match:
                token_ctrls.append(f"{var_match.group(1)} = {var_match.group(2).strip()} @ line {i}")
        if len(token_ctrls) >= 10:
            break
    if token_ctrls:
        result["token_controls"] = token_ctrls

    # ── Entry flows (caller → callee chains) ──────────────────────────────────
    # Detect patterns like: "result = some_module.some_function(...)"
    # and "yield from / return / await" chains that cross module boundaries
    _CROSS_CALLS = re.compile(r"(\w+)\.(\w+)\s*\(")
    cross_calls = []
    for cls in analyzer.classes:
        for m in cls.get("methods", [])[:3]:
            calls = _CROSS_CALLS.findall(source)
            if calls:
                unique = list(dict.fromkeys(f"{obj}.{fn}" for obj, fn in calls if obj not in ("self", "cls", "super")))
                if unique:
                    cross_calls.append(f"{cls['name']}.{m} → {', '.join(unique[:4])}")
                break
    if not cross_calls:
        # Module-level: detect direct cross-module calls
        top_calls = _CROSS_CALLS.findall(source[:3000])
        unique = list(dict.fromkeys(f"{obj}.{fn}" for obj, fn in top_calls if obj not in ("self", "cls", "super", "os", "sys", "re", "json", "path", "logging")))
        if unique:
            cross_calls = [f"{filepath.stem} → {', '.join(unique[:5])}"]
    if cross_calls:
        result["entry_flows"] = cross_calls[:5]

    return result


def _build_python_sig(node) -> str:
    args = []
    fn_args = node.args
    all_args = fn_args.args
    defaults = fn_args.defaults
    offset = len(all_args) - len(defaults)

    for i, arg in enumerate(all_args):
        if arg.arg == "self":
            continue
        annotation = ""
        if arg.annotation:
            try:
                annotation = ": " + ast.unparse(arg.annotation)
            except Exception:
                pass
        default = ""
        if i >= offset:
            try:
                default = " = " + ast.unparse(defaults[i - offset])
            except Exception:
                pass
        args.append(f"{arg.arg}{annotation}{default}")

    returns = ""
    if node.returns:
        try:
            returns = " -> " + ast.unparse(node.returns)
        except Exception:
            pass

    prefix = "async " if isinstance(node, ast.AsyncFunctionDef) else ""
    return f"{prefix}{node.name}({', '.join(args[:5])}){returns}"


# ── TypeScript / JavaScript extractor ────────────────────────────────────────

def extract_typescript(source: str, filepath: Path) -> dict:
    result = {
        "purpose": "",
        "entry_function": "",
        "public_api": [],
        "dependencies": [],
        "notes": "",
    }

    # File-level JSDoc → purpose
    comment_match = re.search(r"/\*\*\s*\n?\s*\*?\s*([^\n\*@][^\n]{5,})", source)
    if comment_match:
        result["purpose"] = comment_match.group(1).strip()[:200]

    # Classes with base classes
    classes = re.findall(r"(?:export\s+)?class\s+(\w+)(?:\s+extends\s+(\w+))?", source)
    api_entries = []
    for cls_name, base in classes:
        entry = f"class {cls_name}"
        if base:
            entry += f" extends {base}"
        api_entries.append(entry)

    # Exported functions and interfaces
    exports = re.findall(
        r"export\s+(?:async\s+)?(?:function|const|interface|type|enum)\s+(\w+)",
        source,
    )
    api_entries.extend(exports)

    # Method signatures from classes
    methods = re.findall(r"^\s+(?:public\s+|private\s+|async\s+)*(\w+)\s*\([^)]{0,60}\)", source, re.MULTILINE)
    meaningful_methods = [m for m in methods if m not in ("constructor", "ngOnInit", "ngOnDestroy")]
    api_entries.extend(meaningful_methods[:8])

    result["public_api"] = list(dict.fromkeys(api_entries))[:20]
    if result["public_api"]:
        result["entry_function"] = result["public_api"][0]

    # Imports → dependencies
    imports = re.findall(r"""(?:import|require)\s*(?:\{[^}]*\}|[\w*]+)?\s*from\s*['"]([^'"]+)['"]""", source)
    deps = set()
    for imp in imports:
        if not imp.startswith("."):
            deps.add(imp.split("/")[0])
    result["dependencies"] = sorted(deps)[:20]

    # Detect patterns
    patterns = []
    if "EventEmitter" in source or "Subject" in source:
        patterns.append("reactive: EventEmitter/Subject")
    if "async" in source and "await" in source:
        patterns.append("async/await")
    if "vscode.commands" in source:
        patterns.append("vscode: registers commands")
    if "FileSystemWatcher" in source:
        patterns.append("vscode: FileSystemWatcher")
    if "StatusBarItem" in source:
        patterns.append("vscode: StatusBarItem")
    if "TreeDataProvider" in source:
        patterns.append("vscode: TreeDataProvider")
    if patterns:
        result["notes"] = "Patterns: " + "; ".join(patterns)

    return result


# ── Go extractor ──────────────────────────────────────────────────────────────

def extract_go(source: str, filepath: Path) -> dict:
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    comment = re.search(r"^//\s*Package\s+\w+\s+(.+)", source, re.MULTILINE)
    if comment:
        result["purpose"] = comment.group(1).strip()[:200]

    # Structs with interfaces
    structs = re.findall(r"type\s+([A-Z]\w+)\s+struct", source)
    interfaces = re.findall(r"type\s+([A-Z]\w+)\s+interface", source)
    funcs = re.findall(r"^func\s+(?:\(\w+\s+\*?(\w+)\)\s+)?([A-Z]\w*)\s*\(", source, re.MULTILINE)

    api = []
    api.extend(f"type {s} struct" for s in structs[:5])
    api.extend(f"interface {i}" for i in interfaces[:5])
    api.extend(f"func {recv}.{name}" if recv else f"func {name}" for recv, name in funcs[:10])

    result["public_api"] = api[:20]
    if api:
        result["entry_function"] = api[0]

    imports = re.findall(r'"([^"]+)"', source)
    deps = {i.split("/")[-1] for i in imports if "." in i}
    result["dependencies"] = sorted(deps)[:20]

    patterns = []
    if "goroutine" in source or "go " in source:
        patterns.append("concurrency: goroutines")
    if "chan " in source:
        patterns.append("concurrency: channels")
    if "sync.Mutex" in source or "sync.RWMutex" in source:
        patterns.append("concurrency: mutex")
    if "http.Handle" in source or "http.ListenAndServe" in source:
        patterns.append("http server")
    if patterns:
        result["notes"] = "Patterns: " + "; ".join(patterns)

    return result


# ── Lua extractor ─────────────────────────────────────────────────────────────

def extract_lua(source: str, filepath: Path) -> dict:
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    # File header comment → purpose
    comment = re.search(r"^--+\s*(.+)", source, re.MULTILINE)
    if comment:
        result["purpose"] = comment.group(1).strip()[:200]

    # dofile() calls → dependencies (which scripts are loaded)
    dofiles = re.findall(r"""dofile\s*\(\s*['"]([^'"]+)['"]\s*\)""", source)
    if dofiles:
        result["dependencies"] = dofiles[:20]
        if not result["purpose"]:
            result["purpose"] = f"Loader script — loads {len(dofiles)} sub-scripts"

    # Global functions: function Name(...) and Name = function(...)
    funcs = re.findall(r"^function\s+([\w.:]+)\s*\(([^)]{0,60})\)", source, re.MULTILINE)
    assigned = re.findall(r"^([\w.]+)\s*=\s*function\s*\(([^)]{0,60})\)", source, re.MULTILINE)
    all_fns = [f"{name}({args.strip()})" for name, args in funcs + assigned if not name.startswith("_")]
    result["public_api"] = all_fns[:15]
    if all_fns and not result["entry_function"]:
        result["entry_function"] = all_fns[0]

    # Patterns
    patterns = []
    if "RegisterHandler" in source or "AddEventListener" in source:
        patterns.append("event-driven: RegisterHandler/AddEventListener")
    if "GetCurrentLevel" in source or "GetScene" in source:
        patterns.append("game: level/scene access")
    if re.search(r"SCENE_\d+", source):
        scenes = re.findall(r"SCENE_(\d+)", source)
        patterns.append(f"game: references scenes {', '.join(sorted(set(scenes))[:8])}")
    if patterns:
        result["notes"] = "Patterns: " + "; ".join(patterns)

    return result


# ── Game strings .txt extractor ───────────────────────────────────────────────

def extract_game_strings(source: str, filepath: Path) -> dict:
    """Extract game string tables (KEY = "value" format used in HO games)."""
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    lines = source.splitlines()
    sections: dict[str, list[str]] = {}
    current_section = "general"
    key_value_re = re.compile(r'^([\w]+)\s*=\s*"(.+)"')

    for line in lines:
        line = line.strip()
        # Section headers: ;-- SECTION NAME -- or ;<< SECTION >>
        sec_match = re.match(r"^;[-<]+\s*(.+?)\s*[->\-]+\s*$", line)
        if sec_match:
            current_section = sec_match.group(1).strip().lower()
            if current_section not in sections:
                sections[current_section] = []
            continue
        kv = key_value_re.match(line)
        if kv:
            key, val = kv.group(1), kv.group(2)
            if current_section not in sections:
                sections[current_section] = []
            sections[current_section].append(f"{key} = \"{val[:60]}\"")

    # Build public_api: one entry per section with key count + sample keys
    api = []
    for section, entries in sections.items():
        sample = entries[:3]
        api.append(f"[{section}] ({len(entries)} strings) — e.g. {', '.join(e.split('=')[0].strip() for e in sample)}")

    result["public_api"] = api[:20]

    # Detect SCENE_* entries → location map
    scene_re = re.compile(r'^SCENE_(\d+)\s*=\s*"([^"]+)"')
    scenes = {}
    for line in lines:
        m = scene_re.match(line.strip())
        if m:
            scenes[int(m.group(1))] = m.group(2)

    if scenes:
        scene_list = [f"SCENE_{k}={v}" for k, v in sorted(scenes.items())]
        result["notes"] = f"Locations ({len(scenes)}): " + ", ".join(scene_list)
        result["purpose"] = f"Game string table — {len(scenes)} locations, {sum(len(v) for v in sections.values())} total strings"
        result["entry_function"] = scene_list[0] if scene_list else ""
    elif sections:
        total = sum(len(v) for v in sections.values())
        result["purpose"] = f"Game string table — {total} strings in {len(sections)} sections"

    return result


# ── JSON data file extractor ───────────────────────────────────────────────────

def extract_json_data(source: str, filepath: Path) -> dict:
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    try:
        data = json.loads(source)
    except Exception:
        return result

    if isinstance(data, dict):
        keys = list(data.keys())
        result["public_api"] = [f"{k}: {type(data[k]).__name__}" for k in keys[:20]]
        result["purpose"] = f"JSON config/data — {len(keys)} top-level keys"
        if keys:
            result["entry_function"] = keys[0]
        # Detect common config patterns
        patterns = []
        if any(k in keys for k in ("host", "port", "url", "database")):
            patterns.append("config: connection settings")
        if any(k in keys for k in ("scenes", "levels", "locations")):
            patterns.append("game: scene/level data")
            if "scenes" in data and isinstance(data["scenes"], list):
                result["notes"] = f"Scenes count: {len(data['scenes'])}"
        if patterns:
            result["notes"] = (result["notes"] + " | " if result["notes"] else "") + "; ".join(patterns)

    elif isinstance(data, list):
        result["purpose"] = f"JSON array — {len(data)} items"
        if data and isinstance(data[0], dict):
            sample_keys = list(data[0].keys())[:8]
            result["public_api"] = [f"item[].{k}" for k in sample_keys]
            result["entry_function"] = f"array[{len(data)}] of {{{', '.join(sample_keys[:3])}, ...}}"

    return result


# ── Dispatch ──────────────────────────────────────────────────────────────────

# ── Generic extractor (fallback for any language) ─────────────────────────────

def extract_generic(source: str, filepath: Path) -> dict:
    """
    Language-agnostic extractor using regex heuristics.
    Works for: Ruby, Rust, C/C++, C#, Swift, Kotlin, Dart, Scala, Shell, etc.
    """
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}
    ext = filepath.suffix.lower()

    # ── Purpose from first meaningful comment ──────────────────────────────────
    # // single-line or /* block */ or # or --
    comment_patterns = [
        r"^(?://|#|--)\s*([A-Z][^\n]{10,})",          # // Description or # Description
        r"/\*\*?\s*\n?\s*\*?\s*([A-Z][^\n*@]{10,})",  # /** Block comment */
        r"^\s*\"\"\"([^\n]{10,})\"\"\"",               # Python triple-quote (already handled but safe)
    ]
    for pat in comment_patterns:
        m = re.search(pat, source, re.MULTILINE)
        if m:
            candidate = m.group(1).strip()
            if len(candidate) > 10 and not candidate.startswith("!"):
                result["purpose"] = candidate[:200]
                break

    # ── Class / struct / trait / interface declarations ───────────────────────
    class_patterns = [
        r"(?:^|\s)class\s+([A-Z]\w+)",           # class Foo (most languages)
        r"(?:^|\s)struct\s+([A-Z]\w+)",          # struct Foo (Rust, C, Go, Swift)
        r"(?:^|\s)trait\s+([A-Z]\w+)",           # trait Foo (Rust, Scala)
        r"(?:^|\s)interface\s+([A-Z]\w+)",       # interface Foo
        r"(?:^|\s)enum\s+([A-Z]\w+)",            # enum Foo
        r"(?:^|\s)object\s+([A-Z]\w+)",          # object Foo (Scala, Kotlin)
        r"(?:^|\s)impl\s+([A-Z]\w+)",            # impl Foo (Rust)
    ]
    classes = []
    for pat in class_patterns:
        classes.extend(re.findall(pat, source, re.MULTILINE))
    classes = list(dict.fromkeys(classes))[:5]

    # ── Function / method declarations ────────────────────────────────────────
    func_patterns = [
        r"(?:^|\s)(?:pub\s+)?fn\s+(\w+)\s*\(",          # Rust: fn / pub fn
        r"(?:^|\s)func\s+(\w+)\s*\(",                    # Swift, Go
        r"(?:^|\s)fun\s+(\w+)\s*\(",                     # Kotlin
        r"(?:^|\s)def\s+(\w+)\s*\(",                     # Ruby, Python
        r"(?:^|\s)function\s+(\w+)\s*\(",                # JS, PHP, Shell
        r"(?:^|\s)(?:public|private|protected|static)\s+\w+\s+(\w+)\s*\(", # Java, C#
        r"(?:^|\s)(\w+)\s*::\s*\w+\s*\(",               # C++: Foo::method(
        r"^(\w[\w:]+)\s*\(\)\s*\{",                      # Shell functions: foo() {
    ]
    funcs = []
    for pat in func_patterns:
        funcs.extend(re.findall(pat, source, re.MULTILINE))
    skip = {"main", "new", "init", "test", "setup", "teardown", "constructor", "if", "for", "while"}
    funcs = [f for f in dict.fromkeys(funcs) if f.lower() not in skip][:10]

    # ── Import / use / require / include ─────────────────────────────────────
    import_patterns = [
        r"^use\s+([\w:]+)",                  # Rust: use std::...
        r"^import\s+\"([^\"]+)\"",           # Go: import "pkg"
        r"^import\s+([\w.]+)",               # Java/Kotlin/Dart: import pkg.sub
        r"^require\s+['\"]([^'\"]+)['\"]",   # Ruby: require 'gem'
        r"^#include\s+[<\"]([^>\"]+)[>\"]",  # C/C++: #include <lib>
        r"^using\s+([\w.]+);",               # C#: using System.IO
        r"^import\s+(\w[\w.]*)",             # Swift: import UIKit
        r"gem\s+['\"]([^'\"]+)['\"]",        # Gemfile
    ]
    deps = set()
    for pat in import_patterns:
        for m in re.findall(pat, source, re.MULTILINE):
            top = m.split("::")[0].split(".")[0].split("/")[0]
            if top and top not in ("std", "self", "super", "crate"):
                deps.add(top)
    result["dependencies"] = sorted(deps)[:15]

    # ── Build output ──────────────────────────────────────────────────────────
    api = []
    api.extend([f"class {c}" for c in classes])
    api.extend(funcs[:8 - len(classes)])
    result["public_api"] = api

    if api:
        result["entry_function"] = api[0]
    elif funcs:
        result["entry_function"] = funcs[0]

    # Language-specific patterns in notes
    patterns = []
    if ext in (".rs",) and "async fn" in source:
        patterns.append("async Rust")
    if ext in (".cs",) and "async Task" in source:
        patterns.append("async C#")
    if ext in (".sh", ".bash", ".zsh"):
        patterns.append("shell script")
    if "#!" in source[:20]:
        shebang = source.split("\n")[0]
        patterns.append(f"shebang: {shebang.strip()}")
    if patterns:
        result["notes"] = "; ".join(patterns)

    return result


# ── Svelte extractor ──────────────────────────────────────────────────────────

def extract_svelte(source: str, filepath: Path) -> dict:
    """Svelte single-file components — similar to Vue but different syntax."""
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    component_name = filepath.stem
    script_match = re.search(r"<script[^>]*>(.*?)</script>", source, re.DOTALL | re.IGNORECASE)
    script = script_match.group(1) if script_match else ""

    # Purpose from comment
    comment = re.search(r"/\*\*?\s*\n?\s*\*?\s*([^\n\*@][^\n]{5,})", script)
    if comment:
        result["purpose"] = comment.group(1).strip()[:200]
    else:
        has_form = bool(re.search(r"on:submit|bind:value|<form", source))
        has_list = bool(re.search(r"#each|<table", source))
        suffix = " form" if has_form else " list" if has_list else ""
        words = re.sub(r"([A-Z])", r" \1", component_name).strip()
        result["purpose"] = f"{words}{suffix} Svelte component"

    # Exports (props in Svelte = export let)
    props = re.findall(r"export\s+let\s+(\w+)", script)
    if props:
        result["public_api"] = [f"prop: {p}" for p in props[:8]]

    imports = re.findall(r"""import\s+(?:\{[^}]*\}|[\w*]+)?\s*from\s*['"]([^'"]+)['"]""", script)
    result["dependencies"] = sorted({i.split("/")[0] for i in imports if not i.startswith(".")})[:15]
    result["entry_function"] = f"{component_name} component"

    patterns = []
    if "onMount" in script:
        patterns.append("onMount lifecycle")
    if "$:" in script:
        patterns.append("reactive statements ($:)")
    if patterns:
        result["notes"] = "; ".join(patterns)

    return result


def extract_vue(source: str, filepath: Path) -> dict:
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    # Component name from filename
    component_name = filepath.stem

    # Script setup or Options API
    script_match = re.search(r"<script[^>]*>(.*?)</script>", source, re.DOTALL | re.IGNORECASE)
    script = script_match.group(1) if script_match else ""

    # Purpose: from file-level comment in <script> or component name
    comment = re.search(r"/\*\*?\s*\n?\s*\*?\s*([^\n\*@][^\n]{5,})", script)
    if comment:
        result["purpose"] = comment.group(1).strip()[:200]
    else:
        # Infer from component name + template content
        has_form = bool(re.search(r"<form|v-model|@submit", source))
        has_table = bool(re.search(r"<table|v-for.*tr|<thead", source))
        has_modal = bool(re.search(r"modal|dialog|overlay", source, re.IGNORECASE))
        has_chart = bool(re.search(r"chart|canvas|graph", source, re.IGNORECASE))

        suffix = ""
        if has_modal:
            suffix = " modal dialog"
        elif has_form:
            suffix = " form"
        elif has_table:
            suffix = " list/table view"
        elif has_chart:
            suffix = " chart/visualization"

        words = re.sub(r"([A-Z])", r" \1", component_name).strip()
        result["purpose"] = f"{words}{suffix} Vue component"

    # Props
    props = re.findall(r"(?:defineProps|props:)[^;{]*(?:\{([^}]{0,300})\})?", script, re.DOTALL)
    prop_names = re.findall(r"(\w+)\s*:", props[0]) if props else []

    # Emits
    emits = re.findall(r"defineEmits\(\[([^\]]+)\]\)", script)
    emit_names = re.findall(r"'(\w+)'|\"(\w+)\"", emits[0]) if emits else []
    emit_list = [e[0] or e[1] for e in emit_names]

    # Composables / imports used
    imports = re.findall(r"""import\s+(?:\{[^}]*\}|[\w*]+)?\s*from\s*['"]([^'"]+)['"]""", script)
    deps = set()
    for imp in imports:
        if not imp.startswith("."):
            deps.add(imp.split("/")[0])
    result["dependencies"] = sorted(deps)[:15]

    # API entries
    api = []
    if prop_names:
        api.append(f"props: {', '.join(prop_names[:5])}")
    if emit_list:
        api.append(f"emits: {', '.join(emit_list[:5])}")
    # Exposed functions (defineExpose)
    exposed = re.findall(r"defineExpose\(\{([^}]{0,200})\}\)", script)
    if exposed:
        exp_names = re.findall(r"(\w+)\s*[,}]", exposed[0])
        api.extend(exp_names[:5])
    result["public_api"] = api
    result["entry_function"] = f"{component_name} component"

    # Notes: detect key patterns
    patterns = []
    if "useRouter" in script or "useRoute" in script:
        patterns.append("uses Vue Router")
    if "usePage" in script or "Inertia" in source:
        patterns.append("Inertia.js page")
    if "pinia" in script.lower() or "useStore" in script:
        patterns.append("Pinia store")
    if "axios" in script or "fetch(" in script:
        patterns.append("HTTP requests")
    if "computed(" in script:
        patterns.append("computed properties")
    if patterns:
        result["notes"] = "Patterns: " + "; ".join(patterns)

    return result


# ── PHP extractor ─────────────────────────────────────────────────────────────

def extract_php(source: str, filepath: Path) -> dict:
    result = {"purpose": "", "entry_function": "", "public_api": [], "dependencies": [], "notes": ""}

    # File docblock
    docblock = re.search(r"^<\?php\s*/\*\*?\s*\n?\s*\*?\s*([^\n\*@][^\n]{5,})", source)
    if docblock:
        result["purpose"] = docblock.group(1).strip()[:200]

    # Class declaration
    cls = re.search(r"class\s+(\w+)(?:\s+extends\s+(\w+))?(?:\s+implements\s+([\w,\s]+))?", source)
    if cls:
        cls_name = cls.group(1)
        base = cls.group(2) or ""
        interfaces = cls.group(3) or ""

        if not result["purpose"]:
            # Infer purpose from class name and base class
            if "Controller" in cls_name:
                resource = cls_name.replace("Controller", "").strip()
                result["purpose"] = f"{resource} HTTP controller (Laravel)"
            elif "Model" in cls_name or base in ("Model", "Authenticatable"):
                result["purpose"] = f"{cls_name} Eloquent model"
            elif "Request" in cls_name:
                result["purpose"] = f"{cls_name} form request validation"
            elif "Middleware" in cls_name:
                result["purpose"] = f"{cls_name} HTTP middleware"
            elif "Seeder" in cls_name:
                result["purpose"] = f"{cls_name} database seeder"
            elif "Observer" in cls_name:
                result["purpose"] = f"{cls_name} model observer"
            elif "Job" in cls_name:
                result["purpose"] = f"{cls_name} queued job"
            else:
                result["purpose"] = f"{cls_name} class" + (f" extends {base}" if base else "")

        result["entry_function"] = f"class {cls_name}" + (f" extends {base}" if base else "")

    # Public methods
    public_methods = re.findall(
        r"public\s+(?:static\s+)?function\s+(\w+)\s*\(([^)]{0,80})\)",
        source
    )
    api = []
    for name, params in public_methods[:12]:
        if name not in ("__construct", "boot", "setUp", "tearDown"):
            api.append(f"{name}({params.strip()})")
    result["public_api"] = api[:10]
    if api and not result["entry_function"]:
        result["entry_function"] = api[0]

    # use statements → dependencies
    uses = re.findall(r"^use\s+([\w\\]+)", source, re.MULTILINE)
    deps = set()
    for u in uses:
        top = u.split("\\")[0]
        if top not in ("App", "Illuminate", "Laravel"):
            deps.add(top)
        elif "\\" in u:
            # Keep meaningful Laravel sub-packages
            parts = u.split("\\")
            if len(parts) >= 2:
                deps.add(f"{parts[0]}\\{parts[1]}")
    result["dependencies"] = sorted(deps)[:15]

    # Special handling for Laravel route files (routes/web.php, routes/admin.php, etc.)
    is_route_file = "Route::" in source and filepath.parent.name in ("routes", "route")
    if is_route_file and not result["purpose"]:
        result["purpose"] = f"Laravel route definitions — {filepath.stem} routes"
        result["entry_function"] = "Route::group / Route::prefix"
        # Extract route verbs + URIs
        routes = re.findall(r"Route::(get|post|put|patch|delete|resource|apiResource)\s*\(\s*['\"]([^'\"]+)['\"]", source)
        route_lines = [f"{verb.upper()} {uri}" for verb, uri in routes[:15]]
        result["public_api"] = route_lines
        # Extract middleware groups
        middleware = re.findall(r"['\"]middleware['\"]\s*=>\s*['\"]([^'\"]+)['\"]", source)
        if middleware:
            result["dependencies"] = sorted(set(middleware))

    # Detect patterns
    patterns = []
    if is_route_file:
        patterns.append(f"{len(re.findall(r'Route::', source))} route definitions")
    if "Eloquent" in source or "$this->belongsTo" in source or "$this->hasMany" in source:
        patterns.append("Eloquent ORM")
    if "Queue" in source or "implements ShouldQueue" in source:
        patterns.append("queued job")
    if "Middleware" in source:
        patterns.append("middleware")
    if "validate(" in source or "Validator::" in source:
        patterns.append("input validation")
    if patterns:
        result["notes"] = "Patterns: " + "; ".join(patterns)

    return result


def extract_markdown(source: str, filepath: Path) -> dict:
    """Extract purpose and structure from a Markdown knowledge/doc file."""
    lines = source.splitlines()
    result: dict = {}

    # First H1 or H2 heading → purpose
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("# "):
            result["purpose"] = stripped[2:].strip()
            break
        if stripped.startswith("## "):
            result["purpose"] = stripped[3:].strip()
            break

    if not result.get("purpose"):
        result["purpose"] = filepath.stem.replace("-", " ").replace("_", " ")

    # Collect H2 section names as public_api surrogate
    sections = [
        line.strip()[3:].strip()
        for line in lines
        if line.strip().startswith("## ")
    ]
    if sections:
        result["public_api"] = sections

    # First non-heading paragraph as notes
    body_lines = [
        l.strip() for l in lines
        if l.strip() and not l.strip().startswith("#")
    ]
    if body_lines:
        result["notes"] = " ".join(body_lines[:3])[:300]

    return result


def extract_yaml_config(source: str, filepath: Path) -> dict:
    """Extract purpose and top-level keys from a YAML config file."""
    result: dict = {}
    result["purpose"] = filepath.stem.replace("-", " ").replace("_", " ") + " config"

    # Top-level keys as public_api surrogate
    top_keys = [
        line.split(":")[0].strip()
        for line in source.splitlines()
        if line and not line.startswith(" ") and not line.startswith("#")
        and ":" in line and not line.startswith("-")
    ]
    if top_keys:
        result["public_api"] = [k for k in top_keys if k][:15]

    # First comment block as notes
    comments = [
        line.lstrip("# ").strip()
        for line in source.splitlines()[:10]
        if line.strip().startswith("#")
    ]
    if comments:
        result["notes"] = " ".join(comments)[:300]

    return result


def extract_from_file(filepath: Path) -> dict:
    try:
        source = filepath.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return {}

    ext = filepath.suffix.lower()
    if ext == ".py":
        return extract_python(source, filepath)
    elif ext in {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}:
        return extract_typescript(source, filepath)
    elif ext == ".vue":
        return extract_vue(source, filepath)
    elif ext == ".svelte":
        return extract_svelte(source, filepath)
    elif ext == ".php":
        return extract_php(source, filepath)
    elif ext == ".go":
        return extract_go(source, filepath)
    elif ext == ".lua":
        return extract_lua(source, filepath)
    elif ext == ".json":
        if filepath.name in ("package.json", "tsconfig.json", "tsconfig.node.json",
                              ".eslintrc.json", "launch.json", "tasks.json"):
            return {}
        return extract_json_data(source, filepath)
    elif ext == ".txt":
        if re.search(r'^[\w]+\s*=\s*"', source, re.MULTILINE):
            return extract_game_strings(source, filepath)
        return {}
    elif ext == ".md":
        return extract_markdown(source, filepath)
    elif ext in (".yaml", ".yml"):
        return extract_yaml_config(source, filepath)
    elif ext in SOURCE_EXTENSIONS:
        # Generic fallback: Rust, Ruby, C/C++, C#, Swift, Kotlin, Dart, Scala, Shell, etc.
        return extract_generic(source, filepath)
    return {}


# ── Main ──────────────────────────────────────────────────────────────────────

_print_lock = threading.Lock()


def _safe_print(msg: str) -> None:
    """Thread-safe stdout print."""
    with _print_lock:
        print(msg, flush=True)


def artifact_key(filepath: Path, project_dir: Path) -> str:
    """
    Build a unique artifact key from the relative path.
    app/Http/Controllers/UserController.php  →  app--Http--Controllers--UserController
    Prevents stem collisions (Edit.vue vs Edit.php, Index.vue vs Index.ts etc.)
    """
    try:
        rel = filepath.resolve().relative_to(project_dir.resolve())
    except ValueError:
        rel = Path(filepath.name)
    no_ext = rel.with_suffix("")
    return str(no_ext).replace("\\", "/").replace("/", "--")


def process_file(filepath: Path, project_dir: Path, artifacts_dir: Path, overwrite_empty: bool):
    key = artifact_key(filepath, project_dir)
    artifact_path = artifacts_dir / "modules" / f"{key}.json"

    if not artifact_path.exists():
        return  # silently skip — init creates artifacts

    with open(artifact_path, encoding="utf-8") as f:
        artifact = json.load(f)

    # Verify this source file matches the artifact's registered file path
    artifact_file = artifact.get("file", "")
    if artifact_file:
        expected = (project_dir / artifact_file).resolve()
        actual = filepath.resolve()
        if expected != actual:
            # Stem collision — this file doesn't own this artifact, skip
            return

    extracted = extract_from_file(filepath)
    if not extracted:
        return

    changed = False

    _PLACEHOLDERS = {
        "purpose": f"<!-- Describe what {filepath.stem} does -->",
        "entry_function": "",
        "public_api": "",
        "dependencies": [],
        "notes": "<!-- non-obvious behavior, constraints, gotchas -->",
    }

    # When overwrite_empty, first reset fields that look like they were filled
    # by a different file type (e.g. JSON extractor ran on the artifact itself)
    if overwrite_empty:
        for field, placeholder in _PLACEHOLDERS.items():
            current = artifact.get(field, "")
            if isinstance(current, str) and current and is_placeholder(current):
                continue  # already a real placeholder, leave it
            # If current value was auto-generated from a mismatched file type, reset it
            src_ext = filepath.suffix.lower()
            is_json_artifact = isinstance(current, str) and (
                current.startswith("JSON config/data") or current.startswith("JSON array")
            )
            is_game_string_artifact = isinstance(current, str) and current.startswith("Game string table")
            if src_ext in (".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".php", ".go", ".rs", ".java", ".kt", ".scala", ".cs", ".c", ".cpp", ".h", ".hpp", ".swift", ".dart", ".rb", ".sh", ".lua") and (is_json_artifact or is_game_string_artifact):
                artifact[field] = placeholder
                changed = True

    # Fields that are always safe to fill/overwrite when extracted has content
    fillable_fields = [
        "purpose", "entry_function", "public_api", "dependencies", "notes",
        "prompt_locations", "token_controls", "entry_flows",
    ]
    for field in fillable_fields:
        new_val = extracted.get(field)
        if not new_val:
            continue
        current = artifact.get(field, "")
        if is_placeholder(current) or overwrite_empty or (isinstance(current, list) and len(current) == 0):
            artifact[field] = new_val
            changed = True

    # Synthesize purpose from name/path when extractor found nothing
    if is_placeholder(artifact.get("purpose", "")):
        synth = synthesize_purpose(
            filepath,
            artifact.get("entry_function", ""),
            artifact.get("dependencies", []),
        )
        if synth:
            artifact["purpose"] = synth
            changed = True

    # contracts — merge sub-fields
    if "contracts" in extracted:
        if "contracts" not in artifact or not isinstance(artifact["contracts"], dict):
            artifact["contracts"] = {}
        for sub in ["input", "output", "side_effects"]:
            new_sub = extracted["contracts"].get(sub, "")
            cur_sub = artifact["contracts"].get(sub, "")
            if new_sub and (is_placeholder(cur_sub) or overwrite_empty):
                artifact["contracts"][sub] = new_sub
                changed = True

    # why — merge without overwriting manually added entries
    if "why" in extracted and extracted["why"]:
        if "why" not in artifact or not isinstance(artifact["why"], dict):
            artifact["why"] = {}
        for k, v in extracted["why"].items():
            if k not in artifact["why"]:
                artifact["why"][k] = v
                changed = True

    if changed:
        artifact["generated_at"] = datetime.utcnow().isoformat() + "Z"
        artifact["stale"] = False
        with open(artifact_path, "w", encoding="utf-8") as f:
            json.dump(artifact, f, indent=2, ensure_ascii=False)


def find_source_files(project_dir: Path) -> list[Path]:
    _LANG_PREFIXES = {"en.", "uk.", "ua.", "ru.", "fr.", "de.", "es.", "pl.", "pt.", "it.", "zh.", "ja.", "ko."}
    _LANG_DIRS = {"lang", "i18n", "locales", "locale"}

    files = []
    for root, dirs, filenames in os.walk(project_dir):
        dirs[:] = [d for d in dirs if d not in IGNORE_DIRS and not d.startswith(".")]
        dir_name = Path(root).name.lower()
        for name in filenames:
            p = Path(root) / name
            if not p.name.endswith(".d.ts") and p.suffix in SOURCE_EXTENSIONS:
                # Skip large lang/i18n JSON files — they are translation dictionaries, not code
                if p.suffix == ".json":
                    try:
                        size = p.stat().st_size
                        if size > 50 * 1024:
                            continue  # >50 KB JSON = data, not logic
                    except OSError:
                        pass
                    lower = p.name.lower()
                    if dir_name in _LANG_DIRS or any(lower.startswith(pfx) for pfx in _LANG_PREFIXES):
                        continue
                files.append(p)
    return files


def _run_parallel(
    files: list,
    project_dir: Path,
    artifacts_dir: Path,
    overwrite_empty: bool,
    workers: int,
) -> None:
    """Process files in parallel. Emits 'DONE: <name>' to stdout after each file."""

    def _task(filepath: Path):
        try:
            process_file(filepath, project_dir, artifacts_dir, overwrite_empty)
        except Exception as exc:
            _safe_print(f"ERROR: {filepath.name}: {exc}")
        _safe_print(f"DONE: {filepath.name}")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_task, f) for f in files]
        for _ in as_completed(futures):
            pass  # progress is emitted inside _task


def main():
    default_workers = min(os.cpu_count() or 4, 8)

    parser = argparse.ArgumentParser(
        description="Auto-fill artifact fields from source code (no AI needed)"
    )
    parser.add_argument("--file", type=str, help="Process single file")
    parser.add_argument("--file-list", type=str, help="Path to a text file with one source path per line")
    parser.add_argument("--all", action="store_true", help="Process all source files")
    parser.add_argument(
        "--no-overwrite",
        action="store_true",
        default=False,
        help="Skip fields that already have non-placeholder content",
    )
    parser.add_argument("--dir", default=".", help="Project root")
    parser.add_argument(
        "--workers",
        type=int,
        default=default_workers,
        help=f"Parallel worker threads (default: {default_workers}, auto = CPU count capped at 8)",
    )
    args = parser.parse_args()

    project_dir = Path(args.dir).resolve()
    artifacts_dir = project_dir / "artifacts"
    overwrite_empty = not args.no_overwrite
    workers = max(1, args.workers)

    if not artifacts_dir.exists():
        print("ERROR: artifacts/ not found. Run Initialize first.")
        sys.exit(1)

    if args.file:
        filepath = Path(args.file).resolve()
        process_file(filepath, project_dir, artifacts_dir, overwrite_empty)
        print(f"DONE: {filepath.name}", flush=True)

    elif args.file_list:
        list_path = Path(args.file_list)
        if not list_path.exists():
            print(f"ERROR: file list not found: {list_path}")
            sys.exit(1)
        raw_lines = [l.strip() for l in list_path.read_text(encoding="utf-8").splitlines() if l.strip()]
        files = [Path(r).resolve() for r in raw_lines if Path(r).exists()]
        if not files:
            sys.exit(0)
        _run_parallel(files, project_dir, artifacts_dir, overwrite_empty, workers)

    elif args.all:
        files = find_source_files(project_dir)
        print(f"Processing {len(files)} files with {workers} workers...", flush=True)
        _run_parallel(files, project_dir, artifacts_dir, overwrite_empty, workers)
        print("Done.", flush=True)

    else:
        parser.print_help()


if __name__ == "__main__":
    main()
