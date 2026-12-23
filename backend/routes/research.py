from __future__ import annotations

from flask import Blueprint, current_app, jsonify

from backend.errors import ApiError
from backend.text_utils import clamp_int, client_ip, json_body

research_bp = Blueprint("research", __name__, url_prefix="/api")


def _enforce_rate_limit(limiter_key: str) -> None:
    limiter = current_app.config[limiter_key]
    allowed, retry_after = limiter.check(client_ip())
    if not allowed:
        raise ApiError(
            "Too many requests. Please wait before trying again.",
            status=429,
            headers={"Retry-After": str(retry_after)},
        )


@research_bp.post("/search")
def api_search():
    _enforce_rate_limit("IJA_SEARCH_LIMITER")
    data = json_body()
    max_results = clamp_int(data.get("max_results"), 8, 1, 20)
    search_service = current_app.config["IJA_SEARCH_SERVICE"]
    result = search_service.search(
        query=data.get("query", ""),
        max_results=max_results,
        sites=data.get("sites"),
        kind=data.get("kind", "web"),
        region=data.get("region", "wt-wt"),
        timelimit=data.get("timelimit"),
    )
    return jsonify(result)


@research_bp.post("/read")
def api_read():
    _enforce_rate_limit("IJA_READ_LIMITER")
    data = json_body()
    urls = data.get("urls") or ([data["url"]] if data.get("url") else [])
    if not urls or not isinstance(urls, list):
        raise ApiError("No URL given")
    max_chars = clamp_int(data.get("max_chars"), 40000, 1000, 200000)
    archive = data.get("archive")
    page_reader = current_app.config["IJA_PAGE_READER"]
    pages = page_reader.read_many(urls, max_chars=max_chars, archive=archive)
    return jsonify({"pages": pages})


@research_bp.post("/research")
def api_research():
    _enforce_rate_limit("IJA_SEARCH_LIMITER")
    _enforce_rate_limit("IJA_READ_LIMITER")
    data = json_body()
    max_results = clamp_int(data.get("max_results"), 8, 1, 20)
    target_reads = clamp_int(data.get("read"), 3, 0, 8)
    max_chars = clamp_int(data.get("max_chars"), 20000, 1000, 200000)
    archive = data.get("archive")
    search_service = current_app.config["IJA_SEARCH_SERVICE"]
    page_reader = current_app.config["IJA_PAGE_READER"]
    search_data = search_service.search(
        query=data.get("query", ""),
        max_results=max_results,
        sites=data.get("sites"),
        kind=data.get("kind", "web"),
        region=data.get("region", "wt-wt"),
        timelimit=data.get("timelimit"),
    )
    skip = set(data.get("skip_urls") or [])
    candidate_urls = [item["url"] for item in search_data["results"] if item["url"] not in skip]
    pages = []
    good = []
    idx = 0
    while len(good) < target_reads and idx < len(candidate_urls):
        batch = candidate_urls[idx : idx + (target_reads - len(good)) + 1]
        idx += len(batch)
        fetched = page_reader.read_many(batch, max_chars=max_chars, archive=archive)
        pages.extend(fetched)
        good.extend(page for page in fetched if page.get("ok"))
    return jsonify({**search_data, "pages": pages})
