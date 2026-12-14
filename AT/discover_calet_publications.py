
#!/usr/bin/env python3
"""Discover CALET publications and retrieve matching bibliographic abstracts.

Sources:
  CALET official publication list
  Crossref REST API

No API key is required. Abstracts are retained only when a Crossref
record has a sufficiently close title match.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from difflib import SequenceMatcher
from html.parser import HTMLParser
from pathlib import Path
from typing import Any


OFFICIAL_URL = "https://calet.jp/publications/"
CROSSREF_URL = "https://api.crossref.org/works"
USER_AGENT = "AstronomicalTime-CALET-Publication-Discovery/1.0"
DEFAULT_OUTPUT = Path("results/calet-publications.json")
DEFAULT_REPORT = Path("results/calet-publications-report.json")

MIN_TITLE_SIMILARITY = 0.78
REQUEST_TIMEOUT = 30
REQUEST_DELAY_SECONDS = 0.15


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalise_text(value: str) -> str:
    value = value.replace("\u2010", "-").replace("\u2011", "-")
    value = value.replace("\u2012", "-").replace("\u2013", "-")
    value = value.replace("\u2014", "-").replace("\u2212", "-")
    value = re.sub(r"<[^>]+>", " ", value)
    value = re.sub(r"\s+", " ", value)
    return value.strip()


def normalise_title(value: str) -> str:
    value = normalise_text(value).lower()
    value = value.replace("&", " and ")
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


class PublicationListParser(HTMLParser):
    """Extract likely bibliographic list items from the CALET page."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.depth = 0
        self.current_parts: list[str] | None = None
        self.entries: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() == "li":
            if self.current_parts is None:
                self.current_parts = []
                self.depth = 1
            else:
                self.depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "li" and self.current_parts is not None:
            self.depth -= 1
            if self.depth <= 0:
                text = normalise_text(" ".join(self.current_parts))
                if len(text) >= 60 and re.search(r"\b(?:19|20)\d{2}\b", text):
                    self.entries.append(text)
                self.current_parts = None
                self.depth = 0

    def handle_data(self, data: str) -> None:
        if self.current_parts is not None:
            self.current_parts.append(data)


def request_bytes(url: str) -> bytes:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        return response.read()


def fetch_official_entries() -> tuple[list[str], str]:
    raw = request_bytes(OFFICIAL_URL)
    html = raw.decode("utf-8", errors="replace")

    parser = PublicationListParser()
    parser.feed(html)
    parser.close()

    # Preserve order while removing exact duplicate entries.
    entries = list(dict.fromkeys(parser.entries))
    if not entries:
        raise RuntimeError(
            "No publication entries were extracted from the official CALET page."
        )

    digest = hashlib.sha256(raw).hexdigest()
    return entries, digest


def abstract_to_text(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None

    parser = TextOnlyParser()
    parser.feed(value)
    parser.close()

    result = normalise_text(" ".join(parser.parts))
    return result or None


class TextOnlyParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        self.parts.append(data)


def first_value(value: Any) -> str | None:
    if isinstance(value, list) and value:
        value = value[0]
    if isinstance(value, str) and value.strip():
        return normalise_text(value)
    return None


def publication_year(item: dict[str, Any]) -> int | None:
    for key in ("published-print", "published-online", "published", "created"):
        date_parts = item.get(key, {}).get("date-parts")
        if date_parts and date_parts[0]:
            try:
                return int(date_parts[0][0])
            except (TypeError, ValueError, IndexError):
                pass
    return None


def crossref_search(citation: str, mailto: str | None) -> list[dict[str, Any]]:
    params = {
        "query.bibliographic": citation,
        "rows": "5",
        "select": (
            "DOI,title,author,published,published-print,published-online,"
            "created,container-title,volume,issue,page,article-number,"
            "publisher,type,URL,abstract,link"
        ),
    }
    if mailto:
        params["mailto"] = mailto

    url = CROSSREF_URL + "?" + urllib.parse.urlencode(params)
    raw = request_bytes(url)
    payload = json.loads(raw.decode("utf-8"))
    return payload.get("message", {}).get("items", [])


def author_names(item: dict[str, Any]) -> list[str]:
    result = []
    for author in item.get("author", []) or []:
        name = " ".join(
            part for part in (author.get("given"), author.get("family")) if part
        ).strip()
        if not name and author.get("name"):
            name = str(author["name"]).strip()
        if name:
            result.append(name)
    return result



def extract_citation_title(citation: str) -> str:
    """Extract the title enclosed in the first pair of quotation marks."""
    pairs = [
        ("“", "”"),
        ("”", "”"),
        ('"', '"'),
        ("‘", "’"),
        ("'", "'"),
    ]

    for opening, closing in pairs:
        start = citation.find(opening)
        if start < 0:
            continue

        end = citation.find(closing, start + len(opening))
        if end > start:
            title = citation[start + len(opening):end].strip()
            if len(title) >= 15:
                return title

    # Fallback: use the complete citation, but it may not meet the
    # confidence threshold.
    return citation


def match_candidate(
    citation: str, candidates: list[dict[str, Any]]
) -> tuple[dict[str, Any] | None, float]:
    source_title = normalise_title(extract_citation_title(citation))
    best_item = None
    best_score = 0.0

    for item in candidates:
        candidate_title = first_value(item.get("title"))
        if not candidate_title:
            continue

        score = SequenceMatcher(
            None, source_title, normalise_title(candidate_title)
        ).ratio()

        if score > best_score:
            best_score = score
            best_item = item

    if best_score < MIN_TITLE_SIMILARITY:
        return None, best_score

    return best_item, best_score



def make_record(
    index: int,
    citation: str,
    item: dict[str, Any] | None,
    score: float,
) -> dict[str, Any]:
    if item is None:
        return {
            "publication_id": f"calet-publication-{index:04d}",
            "mission": "CALET",
            "official_citation": citation,
            "title": None,
            "authors": [],
            "publication_year": None,
            "journal": None,
            "doi": None,
            "doi_url": None,
            "abstract": None,
            "publisher_url": None,
            "source_urls": [OFFICIAL_URL],
            "metadata_source": None,
            "match_status": "no_confident_crossref_match",
            "title_similarity": round(score, 4),
            "abstract_status": "not_available",
            "instruments": [],
            "data_products": [],
        }

    doi = item.get("DOI")
    doi = doi.strip() if isinstance(doi, str) else None
    doi_url = f"https://doi.org/{doi}" if doi else None

    abstract = abstract_to_text(item.get("abstract"))
    title = first_value(item.get("title"))
    journal = first_value(item.get("container-title"))

    return {
        "publication_id": f"doi:{doi.lower()}" if doi else f"calet-publication-{index:04d}",
        "mission": "CALET",
        "official_citation": citation,
        "title": title,
        "authors": author_names(item),
        "publication_year": publication_year(item),
        "journal": journal,
        "volume": item.get("volume"),
        "issue": item.get("issue"),
        "page": item.get("page"),
        "article_number": item.get("article-number"),
        "doi": doi,
        "doi_url": doi_url,
        "abstract": abstract,
        "publisher_url": item.get("URL"),
        "source_urls": [OFFICIAL_URL] + ([doi_url] if doi_url else []),
        "metadata_source": "Crossref",
        "match_status": "matched",
        "title_similarity": round(score, 4),
        "abstract_status": "retrieved" if abstract else "not_deposited_with_crossref",
        "instruments": [],
        "data_products": [],
    }


def deduplicate(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    output = []
    seen = set()

    for record in records:
        doi = record.get("doi")
        key = f"doi:{doi.lower()}" if doi else normalise_title(
            record.get("title") or record.get("official_citation") or ""
        )

        if key in seen:
            continue

        seen.add(key)
        output.append(record)

    return output


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--mailto", default=os.getenv("CROSSREF_MAILTO"))
    args = parser.parse_args()

    started_at = utc_now()
    errors: list[dict[str, str]] = []
    records: list[dict[str, Any]] = []

    print("Fetching official CALET publication list...")
    try:
        citations, source_sha256 = fetch_official_entries()
    except Exception as exc:
        print(f"ERROR: official publication retrieval failed: {exc}", file=sys.stderr)
        return 1

    print(f"Found {len(citations)} official citation entries.")

    for index, citation in enumerate(citations, start=1):
        print(f"[{index}/{len(citations)}] {citation[:100]}")

        try:
            candidates = crossref_search(citation, args.mailto)
            matched, score = match_candidate(citation, candidates)
            records.append(make_record(index, citation, matched, score))
        except Exception as exc:
            errors.append({
                "citation": citation,
                "error": str(exc),
            })
            records.append(make_record(index, citation, None, 0.0))

        time.sleep(REQUEST_DELAY_SECONDS)

    records = deduplicate(records)

    matched_count = sum(r["match_status"] == "matched" for r in records)
    abstract_count = sum(bool(r.get("abstract")) for r in records)

    output = {
        "schema_version": "1.0",
        "mission": "CALET",
        "record_type": "scientific_publication",
        "discovery_source": OFFICIAL_URL,
        "metadata_source": "Crossref REST API",
        "retrieved_at_utc": utc_now(),
        "official_source_sha256": source_sha256,
        "record_count": len(records),
        "records": records,
    }

    report = {
        "schema_version": "1.0",
        "mission": "CALET",
        "started_at_utc": started_at,
        "completed_at_utc": utc_now(),
        "official_entries_found": len(citations),
        "records_written": len(records),
        "crossref_matches": matched_count,
        "abstracts_retrieved": abstract_count,
        "unmatched_records": len(records) - matched_count,
        "errors": errors,
        "output_file": str(args.output),
        "source_url": OFFICIAL_URL,
        "crossref_api": CROSSREF_URL,
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.report.parent.mkdir(parents=True, exist_ok=True)

    args.output.write_text(
        json.dumps(output, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    args.report.write_text(
        json.dumps(report, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    print("\nDiscovery complete.")
    print(f"Records:             {len(records)}")
    print(f"Crossref matches:    {matched_count}")
    print(f"Abstracts retrieved: {abstract_count}")
    print(f"Errors:              {len(errors)}")
    print(f"Output:              {args.output}")
    print(f"Report:              {args.report}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
