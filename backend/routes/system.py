from __future__ import annotations

import time

from flask import Blueprint, current_app, jsonify

from backend.extractor import has_pypdf, has_trafilatura
from backend.llm import has_anthropic
from backend.search import has_ddgs

system_bp = Blueprint("system", __name__, url_prefix="/api")


@system_bp.get("/health")
def health():
    return jsonify(
        {
            "ok": True,
            "search": "ddgs" if has_ddgs() else "duckduckgo-html",
            "extract": has_trafilatura(),
            "pdf": has_pypdf(),
            "anthropic": has_anthropic(),
        }
    )


@system_bp.get("/status")
def status():
    config = current_app.config["IJA_CONFIG"]
    started_at = current_app.config["IJA_STARTED_AT"]
    search_cache = current_app.config["IJA_SEARCH_CACHE"]
    page_cache = current_app.config["IJA_PAGE_CACHE"]
    return jsonify(
        {
            "ok": True,
            "uptime_seconds": int(time.time() - started_at),
            "capabilities": {
                "search_engine": "ddgs" if has_ddgs() else "duckduckgo-html",
                "trafilatura": has_trafilatura(),
                "pypdf": has_pypdf(),
                "anthropic_sdk": has_anthropic(),
                "archive_fallback": config.enable_archive_fallback,
                "allow_private_fetch": config.allow_private_fetch,
            },
            "limits": {
                "max_fetch_bytes": config.max_fetch_bytes,
                "max_pdf_pages": config.max_pdf_pages,
                "search_rpm": config.rate_limit_search_rpm,
                "read_rpm": config.rate_limit_read_rpm,
                "subagent_rpm": config.rate_limit_subagent_rpm,
                "subagent_max_count": config.subagent_max_count,
            },
            "cache": {
                "search": search_cache.stats(),
                "pages": page_cache.stats(),
            },
        }
    )


@system_bp.post("/cache/clear")
def clear_cache():
    search_cleared = current_app.config["IJA_SEARCH_CACHE"].clear()
    pages_cleared = current_app.config["IJA_PAGE_CACHE"].clear()
    return jsonify(
        {
            "ok": True,
            "cleared": {
                "search": search_cleared,
                "pages": pages_cleared,
            },
        }
    )
