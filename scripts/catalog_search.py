"""
catalog_search.py — Language-tolerant catalog search (Ukrainian/English).

Adapted from Articles/backend category_classifier.py:
- Cyrillic stemming (inflections, plural/gender)
- Stopwords (questions, marketplace noise, particles)
- Weighted tokens (domain from "для …", generic terms down-ranked)
- Substring stem matching on pre-indexed catalog rows

No LLM, no repo grep — scores paths/summaries built at catalog time (not artifact JSON).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# ─── Stopwords (UA + EN + agent-query noise) ─────────────────────────────────

_STOP_UA = {
    "для", "та", "або", "але", "що", "який", "яка", "яке", "яку", "якого",
    "цей", "ця", "це", "ці", "той", "така", "таке", "такі", "при", "від",
    "до", "на", "по", "за", "під", "над", "між", "через", "після", "перед",
    "без", "про", "як", "ніж", "якщо", "коли", "де", "тут", "там", "вже",
    "ще", "лише", "тільки", "навіть", "дуже", "добре", "нових", "новий",
    "нова", "нове", "великий", "велика", "велике", "малий", "інший",
    "загальне", "загальний", "інше", "тощо", "тобто", "наприклад",
    "товар", "товари", "продукт", "продукція",
    "яка", "яке", "який", "яку", "скільки", "яким", "яких", "якою",
    "чому", "хто", "чи", "ось", "же", "би", "б",
    "комісія", "комісію", "режим", "режимі", "турбо", "турборежим",
    "турборежимі", "економ", "просейл", "маркетплейс",
    "розрахуй", "порахуй", "визнач", "знайди", "поверни", "покажи",
    "відсоток", "відсотк", "процент", "вартість", "ціна",
    "продаж", "продажу", "закупівля", "закупки",
    "потрібно", "хочеться", "зробити", "щоб", "отримати", "дохід",
    "чистий", "варто", "поставити", "замовлення", "купив", "скористався",
    "зробив", "покриття", "сплатити", "врахуй", "відповідну", "відповідний",
    "файл", "файли", "модуль", "модулі", "код", "дані", "артефакт",
}
_STOP_EN = {
    "and", "or", "the", "for", "with", "from", "into", "that", "this",
    "new", "used", "type", "part", "item", "product", "accessory",
    "what", "which", "where", "when", "how", "why", "who", "does", "did",
    "file", "files", "module", "modules", "code", "data", "artifact",
    "show", "find", "search", "open", "read", "grep",
}

# Query words that are too generic for file discovery
_GENERIC_QUERY = {
    "json", "data", "src", "lib", "app", "test", "main", "index",
}

_STEM_ALIASES: dict[str, set[str]] = {
    "праль": {"пран"},
    "пран": {"праль"},
    "ініці": {"init"},
    "init": {"ініці"},
    "катал": {"catalog"},
    "catalog": {"катал"},
}


def stem(word: str) -> str:
    """Cyrillic stem; Latin/numeric returned lowercased as-is."""
    w = word.lower().strip()
    if not w:
        return w
    if re.search(r"[а-яіїє]", w):
        n = len(w)
        if n >= 8:
            return w[:5]
        if n >= 5:
            return w[:4]
        return w
    return w


def raw_tokens(text: str, *, min_cyrillic: int = 3, min_latin: int = 2) -> list[str]:
    cyrillic = [w.lower() for w in re.findall(r"[а-яіїєА-ЯІЇЄ]+", text) if len(w) >= min_cyrillic]
    latin = [
        w.lower()
        for w in re.findall(r"\b[a-zA-Z][a-zA-Z0-9\-_]{0,24}\b", text)
        if len(w) >= min_latin
    ]
    digits = [w.lower() for w in re.findall(r"\b\d{2,}\b", text)]
    out: list[str] = []
    for w in cyrillic + latin + digits:
        if w in _STOP_UA or w in _STOP_EN:
            continue
        if w in _GENERIC_QUERY and len(cyrillic) + len(latin) > 1:
            continue
        out.append(w)
    return out


@dataclass
class QueryTokens:
    roots: list[str] = field(default_factory=list)
    weights: dict[str, float] = field(default_factory=dict)


def parse_query(text: str) -> QueryTokens:
    """Tokenise user query with context weights (domain / generic)."""
    text_lc = (text or "").lower().strip()
    if not text_lc:
        return QueryTokens()

    domain_raw: set[str] = set()
    for m in re.finditer(
        r"для\s+([а-яіїєa-z0-9][а-яіїєa-z0-9\s\-_]{1,50}?)(?=[,;.!?\n()\[\]]|$)",
        text_lc,
    ):
        for w in raw_tokens(m.group(1).strip()):
            domain_raw.add(w)

    all_raw = raw_tokens(text_lc)
    domain_stems = {stem(d) for d in domain_raw}
    seen: dict[str, float] = {}
    ordered: list[str] = []

    def add_root(root: str, w: float) -> None:
        if root not in seen:
            seen[root] = w
            ordered.append(root)
        else:
            seen[root] = max(seen[root], w)

    for raw in all_raw:
        root = stem(raw)
        if not root:
            continue
        if root in domain_raw or root in domain_stems:
            w = 3.0
        elif root in _GENERIC_QUERY:
            w = 0.35
        else:
            w = 1.0
        add_root(root, w)
        for alias in _STEM_ALIASES.get(root, ()):
            add_root(alias, max(w, 2.0))

    return QueryTokens(roots=ordered, weights=seen)


def path_segments(path: str) -> list[str]:
    return [s for s in re.split(r"[/\\._\-]+", path) if len(s) >= 2]


def row_search_text(row: dict[str, Any]) -> str:
    parts = [
        str(row.get("path") or ""),
        str(row.get("summary") or ""),
        str(row.get("ref") or ""),
        str(row.get("artifact") or ""),
        str(row.get("kind") or ""),
    ]
    return " ".join(parts)


def stems_for_text(text: str) -> set[str]:
    stems: set[str] = set()
    for raw in raw_tokens(text, min_cyrillic=2, min_latin=2):
        r = stem(raw)
        if r:
            stems.add(r)
        for alias in _STEM_ALIASES.get(r, ()):
            stems.add(alias)
    return stems


def build_row_index(row: dict[str, Any]) -> dict[str, Any]:
    """Precomputed search index stored in catalog.jsonl at build time."""
    text = row_search_text(row)
    stems = stems_for_text(text)
    for seg in path_segments(str(row.get("path") or "")):
        stems |= stems_for_text(seg)
    return {
        "stems": sorted(stems),
        "path_lc": str(row.get("path") or "").lower(),
    }


def enrich_stems_from_artifact(
    row: dict[str, Any],
    project_dir: Path,
) -> set[str]:
    """Optional: add artifact purpose keywords (source of truth at build time)."""
    art = row.get("artifact")
    if not art:
        return set()
    art_path = project_dir / str(art).replace("/", "\\")
    if not art_path.exists():
        return set()
    try:
        data = json.loads(art_path.read_text(encoding="utf-8"))
    except Exception:
        return set()
    extra = set()
    for field in ("purpose", "file", "module"):
        val = data.get(field)
        if isinstance(val, str) and val.strip():
            extra |= stems_for_text(val)
    for dep in data.get("dependencies") or []:
        if isinstance(dep, str):
            extra |= stems_for_text(dep)
    return extra


def row_index_with_artifact(row: dict[str, Any], project_dir: Path | None) -> set[str]:
    idx = row.get("index") or {}
    stems = set(idx.get("stems") or [])
    if not stems:
        stems = set(build_row_index(row)["stems"])
    if project_dir:
        stems |= enrich_stems_from_artifact(row, project_dir)
    return stems


def _stem_hits(query_root: str, hay_stems: set[str], path_lc: str) -> tuple[float, str]:
    """Return (points, matched_label)."""
    if query_root in hay_stems:
        return 12.0, query_root

    for h in hay_stems:
        if len(query_root) >= 4 and len(h) >= 4:
            if query_root in h or h in query_root:
                return 8.0, h

    if len(query_root) >= 3 and query_root in path_lc:
        return 10.0, f"path:{query_root}"

    # Latin filename: init matches init.ts
    if re.search(r"[a-z0-9]", query_root):
        for seg in path_segments(path_lc):
            if query_root in seg.lower():
                return 9.0, seg

    return 0.0, ""


def score_row(
    row: dict[str, Any],
    query: QueryTokens,
    *,
    hay_stems: set[str] | None = None,
    path_lc: str | None = None,
) -> tuple[float, list[str]]:
    if not query.roots:
        return 0.0, []

    if hay_stems is None:
        idx = row.get("index") or build_row_index(row)
        hay_stems = set(idx.get("stems") or [])
        path_lc = idx.get("path_lc") or str(row.get("path") or "").lower()
    path_lc = path_lc or str(row.get("path") or "").lower()

    score = 0.0
    matched: list[str] = []
    domain_hits = 0
    any_hit = False

    for root in query.roots:
        weight = query.weights.get(root, 1.0)
        pts, label = _stem_hits(root, hay_stems, path_lc)
        if pts <= 0:
            continue
        any_hit = True
        score += pts * weight
        matched.append(label)
        if weight >= 3.0:
            domain_hits += 1

    if not any_hit:
        return 0.0, []

    if domain_hits >= 2:
        score += (domain_hits - 1) * 8.0

    kind = row.get("kind", "")
    if kind == "code" and any_hit:
        score += 2.0
    if row.get("artifact") and kind == "code":
        score += 1.5

    # Prefer shorter, more specific paths when scores tie
    depth = path_lc.count("/")
    score -= depth * 0.15

    return score, matched


def rank_rows(
    rows: list[dict[str, Any]],
    query: QueryTokens,
    *,
    project_dir: Path | None = None,
    min_score: float = 6.0,
    limit: int = 20,
) -> list[tuple[float, dict[str, Any], list[str]]]:
    ranked: list[tuple[float, dict[str, Any], list[str]]] = []
    for row in rows:
        hay = row_index_with_artifact(row, project_dir) if project_dir else None
        if hay is None:
            idx = row.get("index") or build_row_index(row)
            hay = set(idx.get("stems") or [])
            path_lc = idx.get("path_lc") or str(row.get("path") or "").lower()
        else:
            path_lc = str(row.get("path") or "").lower()
        sc, matched = score_row(row, query, hay_stems=hay, path_lc=path_lc)
        if sc >= min_score:
            ranked.append((sc, row, matched))
    ranked.sort(key=lambda x: (-x[0], x[1].get("path", "")))
    return ranked[:limit]
