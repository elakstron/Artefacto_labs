#!/usr/bin/env python3

"""

search_catalog.py — Find which files the agent should read (no LLM, no full-repo grep).



Uses language-tolerant stemming (UA/EN) — same family as Articles category_classifier.



Usage:

    python scripts/search_catalog.py boss level

    python scripts/search_catalog.py безпровідні навушники

    python scripts/search_catalog.py --path data/levels/L042.json

    python scripts/search_catalog.py --letter L

    python scripts/search_catalog.py --kind code

    python scripts/search_catalog.py --query "розрахуй комісію для навушників"

"""

from __future__ import annotations



import argparse

import json

import sys

from pathlib import Path



from catalog_search import parse_query, rank_rows





def load_catalog(catalog_path: Path) -> list[dict]:

    rows: list[dict] = []

    if not catalog_path.exists():

        return rows

    with open(catalog_path, encoding="utf-8") as f:

        for line in f:

            line = line.strip()

            if not line:

                continue

            obj = json.loads(line)

            if obj.get("_type") == "catalog_meta":

                continue

            rows.append(obj)

    return rows





def search(

    rows: list[dict],

    query_text: str,

    *,

    project_dir: Path | None = None,

    path_sub: str | None = None,

    letter: str | None = None,

    kind: str | None = None,

    limit: int = 20,

    min_score: float = 6.0,

) -> tuple[list[dict], list[dict]]:

    filtered: list[dict] = []

    for row in rows:

        if kind and row.get("kind") != kind:

            continue

        p = row.get("path", "")

        if path_sub and path_sub.replace("\\", "/") not in p:

            continue

        if letter:

            base = Path(p).name

            if not base.lower().startswith(letter.lower()):

                continue

        filtered.append(row)



    if path_sub or letter or kind:

        work = filtered

    else:

        work = rows



    query = parse_query(query_text)

    if not query.roots and (path_sub or letter or kind):

        # Filter-only mode: return filtered rows with neutral score

        ranked = [(1.0, r, []) for r in work[:limit]]

    elif not query.roots:

        return [], []

    else:

        ranked = rank_rows(

            work if query.roots else rows,

            query,

            project_dir=project_dir,

            min_score=min_score,

            limit=limit,

        )



    top = [r for _, r, _ in ranked]



    read_list: list[dict] = []

    skip_list: list[dict] = []

    for row in top:

        policy = row.get("policy", "read_ok")

        kind_v = row.get("kind", "")

        if policy == "skip" or kind_v == "bulk":

            skip_list.append(row)

        elif policy in ("artifact_only",) or kind_v in ("pointer", "trivial"):

            skip_list.append(row)

            if row.get("artifact"):

                read_list.append({**row, "_via": "artifact"})

        elif policy == "use_artifact" and row.get("artifact"):

            read_list.append({**row, "_via": "artifact"})

        else:

            read_list.append({**row, "_via": "source"})



    return read_list, skip_list





def format_output(

    read_list: list[dict],

    skip_list: list[dict],

    query: str,

    *,

    scores: list[tuple[float, list[str]]] | None = None,

) -> str:

    lines = [f"# Artifacto search: {query}", ""]



    lines.append("## READ (open these only)")

    if not read_list:

        lines.append("- (none)")

    for i, row in enumerate(read_list):

        via = row.get("_via", "source")

        score_hint = ""

        if scores and i < len(scores):

            sc, kw = scores[i]

            if kw:

                score_hint = f" score={sc:.0f} [{', '.join(kw[:4])}]"

        if via == "artifact":

            lines.append(

                f"- {row.get('artifact')}  ← catalog: {row.get('path')} "

                f"({row.get('summary')}){score_hint}"

            )

        else:

            lines.append(

                f"- {row.get('path')}  ({row.get('kind')}: {row.get('summary')}){score_hint}"

            )



    lines.append("")

    lines.append("## DO NOT READ (use summary / artifact only)")

    if not skip_list:

        lines.append("- (none)")

    for row in skip_list[:15]:

        ref = f" → {row['ref']}" if row.get("ref") else ""

        lines.append(f"- {row.get('path')}{ref}  [{row.get('kind')}] {row.get('summary')}")

    if len(skip_list) > 15:

        lines.append(f"- ... and {len(skip_list) - 15} more skipped")



    lines.append("")

    lines.append("Do not grep the repo. Use this list unless the user asks for a full scan.")

    return "\n".join(lines)





def main() -> int:

    parser = argparse.ArgumentParser(description="Search catalog.jsonl for files to read")

    parser.add_argument("query", nargs="*", help="Keywords (natural language OK)")

    parser.add_argument("--query", dest="query_str", help="Full query string (quoted)")

    parser.add_argument("--dir", default=".", help="Project root")

    parser.add_argument("--artifacts-dir", default="artifacts")

    parser.add_argument("--path", dest="path_sub", help="Path must contain this substring")

    parser.add_argument("--letter", help="Filename must start with this letter")

    parser.add_argument("--kind", help="Filter: code, json_data, pointer, trivial, bulk, txt")

    parser.add_argument("--limit", type=int, default=20)

    parser.add_argument("--min-score", type=float, default=6.0)

    args = parser.parse_args()



    catalog_path = Path(args.dir).resolve() / args.artifacts_dir / "catalog.jsonl"

    project_dir = Path(args.dir).resolve()

    rows = load_catalog(catalog_path)

    if not rows:

        print(

            f"ERROR: No catalog at {catalog_path}. Run: python scripts/build_catalog.py --dir {args.dir}",

            file=sys.stderr,

        )

        return 1



    q_parts = list(args.query)

    if args.query_str:

        q_parts = [args.query_str]

    query_text = " ".join(q_parts).strip()



    if not query_text and not args.path_sub and not args.letter and not args.kind:

        print(

            "Usage: python scripts/search_catalog.py <keywords> OR --query '...' OR --path / --letter / --kind",

            file=sys.stderr,

        )

        return 1



    read_list, skip_list = search(

        rows,

        query_text,

        project_dir=project_dir,

        path_sub=args.path_sub,

        letter=args.letter,

        kind=args.kind,

        limit=args.limit,

        min_score=args.min_score,

    )



    q = query_text or args.path_sub or args.letter or args.kind or "?"

    print(format_output(read_list, skip_list, q))

    return 0





if __name__ == "__main__":

    raise SystemExit(main())


