from __future__ import annotations

import json
from typing import Any
from urllib.parse import parse_qs, urlparse

import requests
from bs4 import BeautifulSoup

from backend.cache import TTLCache
from backend.config import Config
from backend.errors import ApiError
from backend.text_utils import clean, sanitize_domains, site_of

try:
    from ddgs import DDGS
except ImportError:
    DDGS = None


def has_ddgs() -> bool:
    return DDGS is not None


class SearchService:
    def __init__(self, config: Config, cache: TTLCache):
        self.config = config
        self.cache = cache

    def _ddgs_search(self, query: str, limit: int, kind: str, region: str, timelimit: str | None) -> list[dict[str, Any]]:
        if DDGS is None:
            raise RuntimeError("ddgs not installed")
        kwargs: dict[str, Any] = {
            "max_results": limit,
            "region": region or "wt-wt",
            "safesearch": "moderate",
        }
        if timelimit:
            kwargs["timelimit"] = timelimit
        with DDGS(timeout=self.config.search_timeout) as client:
            if kind == "news":
                rows = client.news(query, **kwargs)
                return [
                    {
                        "title": clean(row.get("title")),
                        "url": row.get("url") or row.get("href"),
                        "snippet": clean(row.get("body"), 400),
                        "date": row.get("date"),
                        "source": row.get("source"),
                    }
                    for row in rows or []
                ]
            rows = client.text(query, backend="auto", **kwargs)
            return [
                {
                    "title": clean(row.get("title")),
                    "url": row.get("href") or row.get("url"),
                    "snippet": clean(row.get("body"), 400),
                }
                for row in rows or []
            ]

    def _ddg_html_search(self, query: str, limit: int, region: str) -> list[dict[str, Any]]:
        response = requests.post(
            "https://html.duckduckgo.com/html/",
            data={"q": query, "kl": region or "wt-wt"},
            headers=self.config.default_headers,
            timeout=self.config.search_timeout,
        )
        response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")
        results: list[dict[str, Any]] = []
        for row in soup.select(".result"):
            anchor = row.select_one("a.result__a")
            if not anchor or not anchor.get("href"):
                continue
            href = anchor["href"]
            if "uddg=" in href:
                href = parse_qs(urlparse(href).query).get("uddg", [href])[0]
            if href.startswith("//"):
                href = "https:" + href
            if "duckduckgo.com/y.js" in href:
                continue
            snippet_el = row.select_one(".result__snippet")
            results.append(
                {
                    "title": clean(anchor.get_text()),
                    "url": href,
                    "snippet": clean(snippet_el.get_text() if snippet_el else "", 400),
                }
            )
            if len(results) >= limit:
                break
        return results

    def search(
        self,
        query: str,
        max_results: int = 8,
        sites: list[str] | None = None,
        kind: str = "web",
        region: str = "wt-wt",
        timelimit: str | None = None,
    ) -> dict[str, Any]:
        cleaned_query = clean(query, 400)
        if not cleaned_query:
            raise ApiError("Empty query")
        valid_kind = kind if kind in ("web", "news") else "web"
        valid_region = clean(region, 20) or "wt-wt"
        valid_time = timelimit if timelimit in ("d", "w", "m", "y") else None
        domains = sanitize_domains(sites, limit=6)
        full_query = cleaned_query
        if domains:
            full_query += " (" + " OR ".join("site:" + d for d in domains) + ")"
        cache_key = json.dumps([full_query, max_results, valid_kind, valid_region, valid_time])
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        raw_results: list[dict[str, Any]] = []
        engine: str | None = None
        errors: list[str] = []
        try:
            raw_results = self._ddgs_search(full_query, max_results, valid_kind, valid_region, valid_time)
            engine = "ddgs"
        except Exception as exc:
            errors.append("ddgs: " + str(exc)[:200])
        if not raw_results:
            try:
                raw_results = self._ddg_html_search(full_query, max_results, valid_region)
                engine = "duckduckgo-html"
            except Exception as exc:
                errors.append("duckduckgo: " + str(exc)[:200])
        seen: set[str] = set()
        unique: list[dict[str, Any]] = []
        for item in raw_results:
            url = item.get("url")
            if not url or url in seen:
                continue
            seen.add(url)
            item["site"] = site_of(url)
            unique.append(item)
        if not unique and errors:
            raise ApiError("Search failed. " + "; ".join(errors), 502)
        payload = {"query": full_query, "engine": engine, "results": unique}
        self.cache.put(cache_key, payload)
        return payload
