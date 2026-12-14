
#!/usr/bin/env python3
"""Discover CALET publications with conservative bibliographic matching.

Discovery:
  Official CALET peer-reviewed publication list

Metadata:
  Crossref REST API (primary)
  NASA ADS API (optional fallback; requires NASA_ADS_TOKEN)

Matching policy:
  - Extract the title from the official citation.
  - Require title similarity >= 0.92.
  - Require an exact publication-year match when the official year is known.
  - Never attach a DOI to an ambiguous or year-conflicting result.
  - Preserve unmatched official citations for manual review.

Abstract policy:
  - Retain abstracts deposited with Crossref.
  - Do not bulk-copy abstracts from NASA ADS.
  - When ADS finds a record, retain its bibcode and record URL.

Environment:
  CROSSREF_MAILTO (optional)
  NASA_ADS_TOKEN (optional)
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
ADS_URL = "https://api.adsabs.harvard.edu/v1/search/query"

USER_AGENT = (
    "AstronomicalTime-CALET-Publication-Discovery/2.0 "
    "(bibliographic metadata research)"
)

DEFAULT_OUTPUT = Path("results/calet-publications-v2.json")
DEFAULT_REPORT = Path("results/calet-publications-v2-report.json")

MIN_TITLE_SIMILARITY = 0.92
REQUEST_TIMEOUT = 35
MAX_RETRIES = 5
CROSSREF_DELAY_SECONDS = 1.1
ADS_DELAY_SECONDS = 0.35


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalise_text(value: str) -> str:
    value = value.replace("\u2010", "-").replace("\u2011", "-")
    value = value.replace("\u2012", "-").replace("\u2013", "-")
    value = value.replace("\u2014", "-").replace("\u2212", "-")
    value = value.replace("\u00a0", " ")
    value = re.sub(r"<[^>]+>", " ", value)
    value = re.sub(r"\s+", " ", value)
    return value.strip()


def normalise_title(value: str) -> str:
    value = normalise_text(value).lower()
    value = value.replace("&", " and ")
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


def extract_title(citation: str) -> str | None:
    """Extract the first quoted title, supporting several quote styles."""

    quote_pairs = [
        ("“", "”"),
        ("„", "”"),
        ("‟", "”"),
        ("「", "」"),
        ("『", "』"),
        ('"', '"'),
        ("‘", "’"),
        ("'", "'"),
    ]

    for opening, closing in quote_pairs:
        start = citation.find(opening)
        if start < 0:
            continue

        end = citation.find(closing, start + len(opening))
        if end <= start:
            continue

        title = normalise_text(
            citation[start + len(opening):end]
        ).strip(" ,.;:、，")

        if len(title) >= 15:
            return title

    # Fallback for citations whose quotation marks are malformed:
    # retain the citation rather than inventing a title.
    return None


def extract_publication_year(citation: str) -> int | None:
    """Use the last four-digit year in the citation.

    The final year normally denotes the publication year. Earlier years
    may occur inside the title, for example a paper about a 2024 event
    published in 2026.
    """

    years = re.findall(r"\b(?:19|20)\d{2}\b", citation)
    if not years:
        return None

    try:
        return int(years[-1])
    except ValueError:
        return None


class PublicationListParser(HTMLParser):
    """Extract text from top-level list items."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.current_parts: list[str] | None = None
        self.depth = 0
        self.entries: list[str] = []

    def handle_starttag(
        self,
        tag: str,
        attrs: list[tuple[str, str | None]],
    ) -> None:
        if tag.lower() != "li":
            return

        if self.current_parts is None:
            self.current_parts = []
            self.depth = 1
        else:
            self.depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() != "li" or self.current_parts is None:
            return

        self.depth -= 1

        if self.depth <= 0:
            text = normalise_text(" ".join(self.current_parts))

            if len(text) >= 50 and re.search(
                r"\b(?:19|20)\d{2}\b", text
            ):
                self.entries.append(text)

            self.current_parts = None
            self.depth = 0

    def handle_data(self, data: str) -> None:
        if self.current_parts is not None:
            self.current_parts.append(data)


class TextOnlyParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        self.parts.append(data)


def abstract_to_text(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None

    parser = TextOnlyParser()
    parser.feed(value)
    parser.close()

    text = normalise_text(" ".join(parser.parts))
    text = re.sub(r"^abstract\s*", "", text, flags=re.IGNORECASE)

    return text or None


def retry_after_seconds(headers: Any) -> float | None:
    value = headers.get("Retry-After") if headers else None
    if not value:
        return None

    try:
        return max(0.0, float(value))
    except (TypeError, ValueError):
        return None


def request_bytes(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    max_retries: int = MAX_RETRIES,
) -> bytes:
    request_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json,text/html;q=0.9,*/*;q=0.8",
    }
    if headers:
        request_headers.update(headers)

    for attempt in range(max_retries + 1):
        request = urllib.request.Request(
            url,
            headers=request_headers,
        )

        try:
            with urllib.request.urlopen(
                request,
                timeout=REQUEST_TIMEOUT,
            ) as response:
                return response.read()

        except urllib.error.HTTPError as exc:
            retryable = exc.code == 429 or 500 <= exc.code <= 599

            if not retryable or attempt >= max_retries:
                raise

            delay = retry_after_seconds(exc.headers)
            if delay is None:
                delay = min(60.0, 2.0 ** attempt)

            print(
                f"  HTTP {exc.code}; retrying in {delay:.1f}s "
                f"(attempt {attempt + 1}/{max_retries})",
                file=sys.stderr,
            )
            time.sleep(delay)

        except (urllib.error.URLError, TimeoutError) as exc:
            if attempt >= max_retries:
                raise

            delay = min(60.0, 2.0 ** attempt)
            print(
                f"  Network error: {exc}; retrying in {delay:.1f}s",
                file=sys.stderr,
            )
            time.sleep(delay)

    raise RuntimeError("Request retry loop ended unexpectedly.")


def fetch_official_entries() -> tuple[list[str], str]:
    raw = request_bytes(OFFICIAL_URL)
    html = raw.decode("utf-8", errors="replace")

    parser = PublicationListParser()
    parser.feed(html)
    parser.close()

    entries = list(dict.fromkeys(parser.entries))

    if not entries:
        raise RuntimeError(
            "No publication entries extracted from the official CALET page."
        )

    digest = hashlib.sha256(raw).hexdigest()
    return entries, digest


def first_value(value: Any) -> str | None:
    if isinstance(value, list) and value:
        value = value[0]

    if isinstance(value, str) and value.strip():
        return normalise_text(value)

    return None


def get_year_from_crossref(item: dict[str, Any]) -> int | None:
    for key in (
        "published-print",
        "published-online",
        "published",
        "issued",
        "created",
    ):
        date_parts = item.get(key, {}).get("date-parts")

        if date_parts and date_parts[0]:
            try:
                return int(date_parts[0][0])
            except (TypeError, ValueError, IndexError):
                continue

    return None


def get_year_from_ads(item: dict[str, Any]) -> int | None:
    value = item.get("year")

    if isinstance(value, list) and value:
        value = value[0]

    try:
        return int(str(value)[:4])
    except (TypeError, ValueError):
        return None


def author_names(item: dict[str, Any]) -> list[str]:
    result = []

    for author in item.get("author", []) or []:
        name = " ".join(
            part
            for part in (
                author.get("given"),
                author.get("family"),
            )
            if part
        ).strip()

        if not name and author.get("name"):
            name = str(author["name"]).strip()

        if name:
            result.append(name)

    return result


def title_similarity(source_title: str, candidate_title: str) -> float:
    source = normalise_title(source_title)
    candidate = normalise_title(candidate_title)

    if not source or not candidate:
        return 0.0

    return SequenceMatcher(None, source, candidate).ratio()


def find_best_candidate(
    source_title: str,
    candidates: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, float, bool]:
    """Return best candidate, score and whether the match is ambiguous."""

    scored = []

    for item in candidates:
        candidate_title = first_value(item.get("title"))
        if not candidate_title:
            continue

        score = title_similarity(source_title, candidate_title)
        scored.append((score, item))

    scored.sort(key=lambda entry: entry[0], reverse=True)

    if not scored:
        return None, 0.0, False

    best_score, best_item = scored[0]

    ambiguous = (
        len(scored) > 1
        and best_score >= MIN_TITLE_SIMILARITY
        and scored[1][0] >= MIN_TITLE_SIMILARITY
        and abs(best_score - scored[1][0]) < 0.015
    )

    return best_item, best_score, ambiguous


def crossref_search(
    title: str,
    mailto: str | None,
) -> list[dict[str, Any]]:
    params = {
        "query.title": title,
        "rows": "10",
        "select": (
            "DOI,title,author,published,published-print,"
            "published-online,issued,created,container-title,"
            "volume,issue,page,article-number,publisher,type,"
            "URL,abstract"
        ),
    }

    if mailto:
        params["mailto"] = mailto

    url = CROSSREF_URL + "?" + urllib.parse.urlencode(params)
    raw = request_bytes(url)
    payload = json.loads(raw.decode("utf-8"))

    return payload.get("message", {}).get("items", [])


def ads_search(
    title: str,
    token: str,
) -> list[dict[str, Any]]:
    query = f'title:"{title}"'

    params = {
        "q": query,
        "fl": (
            "title,author,year,pub,volume,issue,page,"
            "doi,bibcode"
        ),
        "rows": "10",
    }

    url = ADS_URL + "?" + urllib.parse.urlencode(params)

    raw = request_bytes(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
        },
    )

    payload = json.loads(raw.decode("utf-8"))
    return payload.get("response", {}).get("docs", [])


def make_base_record(
    index: int,
    citation: str,
    title: str | None,
    year: int | None,
) -> dict[str, Any]:
    return {
        "publication_id": f"calet-publication-{index:04d}",
        "mission": "CALET",
        "official_citation": citation,
        "official_title": title,
        "official_publication_year": year,
        "title": title,
        "authors": [],
        "publication_year": year,
        "journal": None,
        "volume": None,
        "issue": None,
        "page": None,
        "article_number": None,
        "doi": None,
        "doi_url": None,
        "abstract": None,
        "abstract_source": None,
        "publisher_url": None,
        "ads_bibcode": None,
        "ads_url": None,
        "source_urls": [OFFICIAL_URL],
        "metadata_source": None,
        "match_status": "unmatched",
        "review_status": "needs_manual_review",
        "match_reasons": [],
        "title_similarity": None,
        "abstract_status": "not_available",
        "instruments": [],
        "data_products": [],
    }


def apply_crossref_match(
    record: dict[str, Any],
    item: dict[str, Any],
    score: float,
) -> None:
    doi = item.get("DOI")
    doi = doi.strip() if isinstance(doi, str) else None

    doi_url = f"https://doi.org/{doi}" if doi else None

    record.update({
        "title": first_value(item.get("title")) or record["official_title"],
        "authors": author_names(item),
        "publication_year": get_year_from_crossref(item),
        "journal": first_value(item.get("container-title")),
        "volume": item.get("volume"),
        "issue": item.get("issue"),
        "page": item.get("page"),
        "article_number": item.get("article-number"),
        "doi": doi,
        "doi_url": doi_url,
        "abstract": abstract_to_text(item.get("abstract")),
        "abstract_source": "Crossref" if item.get("abstract") else None,
        "publisher_url": item.get("URL") or doi_url,
        "metadata_source": "Crossref",
        "match_status": "crossref_matched",
        "review_status": "verified_title_and_year",
        "title_similarity": round(score, 4),
        "abstract_status": (
            "retrieved"
            if item.get("abstract")
            else "not_deposited_with_crossref"
        ),
    })

    if doi_url:
        record["source_urls"].append(doi_url)


def apply_ads_match(
    record: dict[str, Any],
    item: dict[str, Any],
    score: float,
) -> None:
    bibcode = item.get("bibcode")
    if isinstance(bibcode, list) and bibcode:
        bibcode = bibcode[0]

    if isinstance(bibcode, str) and bibcode:
        record["ads_bibcode"] = bibcode
        record["ads_url"] = (
            f"https://ui.adsabs.harvard.edu/abs/{bibcode}/abstract"
        )
        record["source_urls"].append(record["ads_url"])

    record["title_similarity"] = round(score, 4)
    record["ads_metadata_match"] = True

    if not record.get("doi") and item.get("doi"):
        doi_value = item["doi"]
        if isinstance(doi_value, list) and doi_value:
            doi_value = doi_value[0]

        if isinstance(doi_value, str):
            record["doi"] = doi_value
            record["doi_url"] = f"https://doi.org/{doi_value}"
            record["source_urls"].append(record["doi_url"])

    if not record.get("authors"):
        authors = item.get("author", [])
        record["authors"] = [
            author for author in authors if isinstance(author, str)
        ]

    if not record.get("journal"):
        record["journal"] = first_value(item.get("pub"))

    if not record.get("publication_year"):
        record["publication_year"] = get_year_from_ads(item)

    record["metadata_source"] = (
        "Crossref+NASA ADS"
        if record.get("metadata_source") == "Crossref"
        else "NASA ADS"
    )

    # ADS abstracts are deliberately not copied into this dataset.
    if not record.get("abstract"):
        record["abstract_status"] = "available_via_ads_not_copied"


def evaluate_year(
    official_year: int | None,
    candidate_year: int | None,
) -> str:
    if official_year is None:
        return "official_year_unavailable"

    if candidate_year is None:
        return "candidate_year_unavailable"

    if official_year == candidate_year:
        return "year_match"

    return "year_conflict"


def deduplicate_records(
    records: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    output = []
    seen_dois = set()
    seen_titles = set()

    for record in records:
        doi = record.get("doi")
        title_key = normalise_title(
            record.get("official_title") or record.get("official_citation") or ""
        )

        if doi:
            doi_key = doi.lower().strip()
            if doi_key in seen_dois:
                record["review_status"] = "duplicate_doi_review"
                record["match_reasons"].append("duplicate_doi")
                continue
            seen_dois.add(doi_key)

        if title_key and title_key in seen_titles:
            record["review_status"] = "duplicate_title_review"
            record["match_reasons"].append("duplicate_title")
            continue

        if title_key:
            seen_titles.add(title_key)

        output.append(record)

    return output


def process_citation(
    index: int,
    citation: str,
    mailto: str | None,
    ads_token: str | None,
    counters: dict[str, int],
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    title = extract_title(citation)
    official_year = extract_publication_year(citation)

    record = make_base_record(index, citation, title, official_year)
    errors: list[dict[str, str]] = []

    if not title:
        record["match_status"] = "title_extraction_failed"
        record["match_reasons"].append("quoted_title_not_extracted")
        return record, errors

    crossref_items = []

    try:
        crossref_items = crossref_search(title, mailto)
        counters["crossref_queries"] += 1
    except Exception as exc:
        counters["crossref_failures"] += 1
        errors.append({
            "source": "Crossref",
            "citation": citation,
            "error": str(exc),
        })
        record["match_reasons"].append("crossref_request_failed")

    crossref_item, crossref_score, crossref_ambiguous = (
        find_best_candidate(title, crossref_items)
    )

    if crossref_ambiguous:
        record["match_status"] = "ambiguous_crossref_match"
        record["title_similarity"] = round(crossref_score, 4)
        record["match_reasons"].append("multiple_similar_crossref_candidates")

    elif crossref_item and crossref_score >= MIN_TITLE_SIMILARITY:
        candidate_year = get_year_from_crossref(crossref_item)
        year_result = evaluate_year(official_year, candidate_year)

        if year_result == "year_match":
            apply_crossref_match(record, crossref_item, crossref_score)
            counters["crossref_matches"] += 1

            if record.get("abstract"):
                counters["abstracts_retrieved"] += 1

        elif year_result == "year_conflict":
            record["match_status"] = "year_conflict"
            record["title_similarity"] = round(crossref_score, 4)
            record["match_reasons"].append(
                f"official_year_{official_year}_crossref_year_{candidate_year}"
            )

        else:
            record["match_status"] = "candidate_year_unavailable"
            record["title_similarity"] = round(crossref_score, 4)
            record["match_reasons"].append(year_result)

    elif crossref_item:
        record["title_similarity"] = round(crossref_score, 4)
        record["match_reasons"].append("crossref_title_below_threshold")
    else:
        record["match_reasons"].append("no_crossref_candidate")

    # Optional ADS fallback. Search when Crossref did not produce a
    # verified match, or when it produced a verified record without
    # a Crossref abstract.
    needs_ads = (
        record["match_status"] != "crossref_matched"
        or not record.get("abstract")
    )

    if ads_token and needs_ads:
        try:
            time.sleep(ADS_DELAY_SECONDS)
            ads_items = ads_search(title, ads_token)
            counters["ads_queries"] += 1

            ads_item, ads_score, ads_ambiguous = find_best_candidate(
                title,
                ads_items,
            )

            if ads_ambiguous:
                record["match_reasons"].append(
                    "multiple_similar_ads_candidates"
                )

            elif ads_item and ads_score >= MIN_TITLE_SIMILARITY:
                ads_year = get_year_from_ads(ads_item)
                year_result = evaluate_year(official_year, ads_year)

                if year_result == "year_match":
                    apply_ads_match(record, ads_item, ads_score)

                    if record["match_status"] != "crossref_matched":
                        record["match_status"] = "ads_metadata_matched"
                        record["review_status"] = (
                            "verified_title_and_year_ads"
                        )
                        counters["ads_matches"] += 1

                elif year_result == "year_conflict":
                    record["match_reasons"].append(
                        f"ads_year_conflict_{official_year}_{ads_year}"
                    )

                else:
                    record["match_reasons"].append(year_result)

            else:
                record["match_reasons"].append(
                    "no_confident_ads_match"
                )

        except Exception as exc:
            counters["ads_failures"] += 1
            errors.append({
                "source": "NASA ADS",
                "citation": citation,
                "error": str(exc),
            })
            record["match_reasons"].append("ads_request_failed")

    if record["match_status"] == "unmatched":
        if "crossref_request_failed" in record["match_reasons"]:
            record["review_status"] = "source_error_retry"
        else:
            record["review_status"] = "manual_review"

    return record, errors


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Discover CALET publications and verified metadata."
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument(
        "--mailto",
        default=os.getenv("CROSSREF_MAILTO"),
    )
    parser.add_argument(
        "--enable-ads",
        action="store_true",
        help="Use NASA ADS when NASA_ADS_TOKEN is available.",
    )
    args = parser.parse_args()

    ads_token = os.getenv("NASA_ADS_TOKEN") if args.enable_ads else None

    started_at = utc_now()
    errors: list[dict[str, str]] = []

    counters = {
        "crossref_queries": 0,
        "crossref_matches": 0,
        "crossref_failures": 0,
        "abstracts_retrieved": 0,
        "ads_queries": 0,
        "ads_matches": 0,
        "ads_failures": 0,
    }

    print("Fetching official CALET peer-reviewed publication list...")

    try:
        citations, source_sha256 = fetch_official_entries()
    except Exception as exc:
        print(f"ERROR: official source retrieval failed: {exc}", file=sys.stderr)
        return 1

    print(f"Official entries: {len(citations)}")
    print(f"NASA ADS enabled: {'yes' if ads_token else 'no'}")

    records = []

    for index, citation in enumerate(citations, start=1):
        title = extract_title(citation) or citation
        print(f"\n[{index}/{len(citations)}] {title[:110]}")

        record, citation_errors = process_citation(
            index,
            citation,
            args.mailto,
            ads_token,
            counters,
        )

        records.append(record)
        errors.extend(citation_errors)

        time.sleep(CROSSREF_DELAY_SECONDS)

    records = deduplicate_records(records)

    matched_count = sum(
        record["match_status"] in (
            "crossref_matched",
            "ads_metadata_matched",
        )
        for record in records
    )

    unmatched_count = len(records) - matched_count

    output = {
        "schema_version": "2.0",
        "mission": "CALET",
        "record_type": "scientific_publication",
        "discovery_source": OFFICIAL_URL,
        "metadata_sources": [
            "Crossref REST API",
            "NASA ADS API (optional)",
        ],
        "retrieved_at_utc": utc_now(),
        "official_source_sha256": source_sha256,
        "matching_policy": {
            "minimum_title_similarity": MIN_TITLE_SIMILARITY,
            "publication_year_must_match": True,
            "ambiguous_matches_rejected": True,
            "ads_abstracts_copied": False,
        },
        "record_count": len(records),
        "records": records,
    }

    report = {
        "schema_version": "2.0",
        "mission": "CALET",
        "started_at_utc": started_at,
        "completed_at_utc": utc_now(),
        "official_entries_found": len(citations),
        "records_written": len(records),
        "matched_records": matched_count,
        "unmatched_records": unmatched_count,
        "crossref_queries": counters["crossref_queries"],
        "crossref_matches": counters["crossref_matches"],
        "crossref_failures": counters["crossref_failures"],
        "abstracts_retrieved": counters["abstracts_retrieved"],
        "ads_enabled": bool(ads_token),
        "ads_queries": counters["ads_queries"],
        "ads_matches": counters["ads_matches"],
        "ads_failures": counters["ads_failures"],
        "manual_review_records": sum(
            record["review_status"] in (
                "manual_review",
                "source_error_retry",
                "duplicate_doi_review",
                "duplicate_title_review",
            )
            for record in records
        ),
        "status_counts": {},
        "errors": errors,
        "output_file": str(args.output),
        "source_url": OFFICIAL_URL,
        "crossref_api": CROSSREF_URL,
        "ads_api": ADS_URL if ads_token else None,
    }

    for record in records:
        status = record["match_status"]
        report["status_counts"][status] = (
            report["status_counts"].get(status, 0) + 1
        )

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
    print(f"Official entries:    {len(citations)}")
    print(f"Matched records:     {matched_count}")
    print(f"Unmatched records:   {unmatched_count}")
    print(f"Crossref matches:    {counters['crossref_matches']}")
    print(f"Abstracts retrieved: {counters['abstracts_retrieved']}")
    print(f"ADS matches:         {counters['ads_matches']}")
    print(f"Errors:              {len(errors)}")
    print(f"Output:              {args.output}")
    print(f"Report:              {args.report}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
