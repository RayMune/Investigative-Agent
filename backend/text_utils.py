from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlparse

from flask import request

from backend.errors import ApiError


def clean(value: Any, limit: int | None = None) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return text[:limit] if limit else text


def site_of(url: str) -> str:
    host = urlparse(url).hostname or ""
    return host[4:] if host.startswith("www.") else host


def clamp_int(value: Any, default: int, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value) if value is not None and str(value).strip() != "" else default
    except (TypeError, ValueError):
        parsed = default
    return max(minimum, min(parsed, maximum))


def json_body() -> dict[str, Any]:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("Expected a JSON object")
    return data


def sanitize_domains(sites: Any, limit: int = 6) -> list[str]:
    if not isinstance(sites, list):
        return []
    cleaned: list[str] = []
    for item in sites:
        if not isinstance(item, str):
            continue
        domain = item.strip().lower().removeprefix("https://").removeprefix("http://").strip("/")
        domain = domain.split("/")[0].split("?")[0].strip()
        if domain and domain not in cleaned:
            cleaned.append(domain)
        if len(cleaned) >= limit:
            break
    return cleaned


def is_http_url(url: str) -> bool:
    parsed = urlparse((url or "").strip())
    return parsed.scheme in ("http", "https") and bool(parsed.hostname)


def client_ip() -> str:
    forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
    return forwarded or request.remote_addr or "unknown"
