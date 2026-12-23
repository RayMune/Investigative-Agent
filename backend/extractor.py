from __future__ import annotations

import io
import json
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import requests
from bs4 import BeautifulSoup

from backend.cache import TTLCache
from backend.config import Config
from backend.errors import ApiError
from backend.security import safe_get
from backend.text_utils import clean, site_of

try:
    import trafilatura
except ImportError:
    trafilatura = None

try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None


def has_trafilatura() -> bool:
    return trafilatura is not None


def has_pypdf() -> bool:
    return PdfReader is not None


def extract_pdf_text(data: bytes, max_pages: int = 200) -> tuple[str, str, int]:
    if PdfReader is None:
        raise ApiError("pypdf not installed")
    reader = PdfReader(io.BytesIO(data))
    parts: list[str] = []
    for idx, page in enumerate(reader.pages[:max_pages]):
        content = page.extract_text() or ""
        if content.strip():
            parts.append(f"[Page {idx + 1}]\n{content.strip()}")
    title = ""
    try:
        title = (reader.metadata or {}).get("/Title") or ""
    except Exception:
        pass
    return str(title), "\n\n".join(parts), len(reader.pages)


def extract_html_text(html: str, url: str) -> tuple[dict[str, Any], str]:
    meta: dict[str, Any] = {}
    text = ""
    if trafilatura is not None:
        text = (
            trafilatura.extract(
                html,
                url=url,
                output_format="txt",
                include_tables=True,
                include_comments=False,
                favor_recall=True,
            )
            or ""
        )
        extracted_meta = trafilatura.extract_metadata(html, default_url=url)
        if extracted_meta:
            meta = {
                "title": extracted_meta.title,
                "date": extracted_meta.date,
                "author": extracted_meta.author,
                "sitename": extracted_meta.sitename,
            }
    if len(text) < 200:
        soup = BeautifulSoup(html, "html.parser")
        for tag in soup(["script", "style", "nav", "header", "footer", "aside", "form", "noscript"]):
            tag.decompose()
        blocks = [clean(el.get_text(" ")) for el in soup.find_all(["p", "li", "h1", "h2", "h3", "td"])]
        alt = "\n\n".join(block for block in blocks if block)
        if len(alt) > len(text):
            text = alt
        if not meta.get("title") and soup.title:
            meta["title"] = clean(soup.title.get_text())
    return meta, text.strip()


def find_wayback_snapshot(url: str, config: Config) -> str | None:
    response = requests.get(
        "https://archive.org/wayback/available",
        params={"url": url},
        timeout=config.wayback_timeout,
        headers=config.default_headers,
    )
    response.raise_for_status()
    snapshot = (response.json().get("archived_snapshots") or {}).get("closest") or {}
    if not snapshot.get("available"):
        return None
    timestamp = snapshot.get("timestamp")
    if not timestamp:
        return None
    return f"https://web.archive.org/web/{timestamp}id_/{url}"


class PageReader:
    def __init__(self, config: Config, cache: TTLCache, pool: ThreadPoolExecutor):
        self.config = config
        self.cache = cache
        self.pool = pool

    def _attempt_fetch(self, target_url: str) -> dict[str, Any]:
        response = safe_get(target_url, self.config)
        if response.status_code >= 400:
            raise ApiError(f"HTTP {response.status_code}")
        content_type = (response.headers.get("Content-Type") or "").lower()
        data = response.content
        if "pdf" in content_type or data[:5] == b"%PDF-":
            title, text, pages = extract_pdf_text(data, max_pages=self.config.max_pdf_pages)
            return {"title": title, "text": text, "kind": "pdf", "pages": pages}
        if content_type and not any(token in content_type for token in ("html", "xml", "text/plain")):
            raise ApiError("Unsupported content type " + content_type.split(";")[0])
        encoding = (
            response.encoding
            if response.encoding and response.encoding.lower() != "iso-8859-1"
            else (response.apparent_encoding or "utf-8")
        )
        decoded = data.decode(encoding, errors="replace")
        if "text/plain" in content_type:
            return {"title": "", "text": decoded, "kind": "text"}
        meta, text = extract_html_text(decoded, target_url)
        filtered_meta = {key: value for key, value in meta.items() if value}
        return {**filtered_meta, "text": text, "kind": "html"}

    def read_one(self, url: str, max_chars: int = 40000, archive: bool | None = None) -> dict[str, Any]:
        target = (url or "").strip()
        use_archive = self.config.enable_archive_fallback if archive is None else bool(archive)
        cache_key = json.dumps([target, max_chars])
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        result: dict[str, Any] = {"url": target, "site": site_of(target), "ok": False}
        try:
            fetched = self._attempt_fetch(target)
            if len(fetched.get("text", "")) < 150:
                raise ApiError("No readable text on the page")
            result.update(fetched, ok=True, via="direct")
        except Exception as exc:
            error_text = str(exc)[:200]
            result["error"] = error_text
            if use_archive and not re.search(r"private|Only http|resolve", error_text):
                try:
                    snapshot = find_wayback_snapshot(target, self.config)
                    if snapshot:
                        archived = self._attempt_fetch(snapshot)
                        if len(archived.get("text", "")) >= 150:
                            result.update(archived, ok=True, via="web.archive.org", archived=snapshot)
                            result.pop("error", None)
                except Exception as archive_exc:
                    result["error"] += "; archive: " + str(archive_exc)[:120]
        if result.get("ok"):
            text = result["text"]
            result["chars"] = len(text)
            result["truncated"] = len(text) > max_chars
            result["text"] = text[:max_chars]
            result["title"] = clean(result.get("title")) or result["site"]
            self.cache.put(cache_key, result)
        return result

    def read_many(
        self,
        urls: list[str],
        max_chars: int = 40000,
        archive: bool | None = None,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        selected = [u.strip() for u in urls if isinstance(u, str) and u.strip()][:limit]
        return list(self.pool.map(lambda u: self.read_one(u, max_chars=max_chars, archive=archive), selected))
