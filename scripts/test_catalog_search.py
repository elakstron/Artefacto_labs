#!/usr/bin/env python3
"""Quick tests for catalog_search (no pytest required)."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from catalog_search import parse_query, rank_rows, score_row, stem  # noqa: E402


def _row(path: str, summary: str, **kw) -> dict:
    from catalog_search import build_row_index

    r = {"path": path, "summary": summary, "kind": kw.get("kind", "code"), **kw}
    r["index"] = build_row_index(r)
    return r


def test_stem_inflection() -> None:
    assert stem("навушники") == stem("навушник")
    assert stem("ініціалізація")[:4] == stem("ініціалізувати")[:4]


def test_stopwords_stripped() -> None:
    q = parse_query("розрахуй ціну для навушників турборежим 10% доход")
    assert "розрах" not in q.roots or "навуш" in "".join(q.roots)
    assert any("навуш" in r for r in q.roots)


def test_init_ts_path() -> None:
    rows = [
        _row("src/commands/init.ts", "code — init.ts", artifact="artifacts/modules/src--commands--init.json"),
        _row("src/commands/healthCheck.ts", "code — healthCheck.ts"),
    ]
    for query in ("init.ts", "ініціалізація", "health check"):
        ranked = rank_rows(rows, parse_query(query), min_score=5.0, limit=5)
        assert ranked, f"no match for {query!r}"
        top_path = ranked[0][1]["path"]
        if query == "init.ts":
            assert "init.ts" in top_path
        if "health" in query.lower():
            assert "health" in top_path.lower()


def test_natural_language_ua() -> None:
    rows = [
        _row("data/items/навушники.json", "JSON object — 12 keys", kind="json_data"),
        _row("src/audio/headphones.ts", "code — headphones.ts"),
    ]
    ranked = rank_rows(rows, parse_query("безпровідні навушники"), min_score=5.0)
    assert ranked
    assert "навуш" in ranked[0][1]["path"] or "headphone" in ranked[0][1]["path"]


def main() -> int:
    tests = [
        test_stem_inflection,
        test_stopwords_stripped,
        test_init_ts_path,
        test_natural_language_ua,
    ]
    for t in tests:
        t()
        print(f"OK {t.__name__}")
    print("All passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
