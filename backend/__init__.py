from __future__ import annotations

import logging
import mimetypes
import time
from concurrent.futures import ThreadPoolExecutor

from flask import Flask, request

from backend.cache import RateLimiter, TTLCache
from backend.config import Config
from backend.errors import register_error_handlers
from backend.extractor import PageReader
from backend.routes import register_blueprints
from backend.search import SearchService
from backend.subagents import SubagentRegistry, SubagentRunner

try:
    from dotenv import load_dotenv
except ImportError:
    load_dotenv = None


def _register_mime_types() -> None:
    for ext, mime_type in (
        (".js", "text/javascript"),
        (".mjs", "text/javascript"),
        (".wasm", "application/wasm"),
        (".json", "application/json"),
    ):
        mimetypes.add_type(mime_type, ext)


def _configure_logging(level: str) -> None:
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="%(asctime)s %(levelname)s %(message)s",
    )


def _register_headers(app: Flask, config: Config) -> None:
    @app.after_request
    def apply_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("X-Frame-Options", "DENY")
        origin = request.headers.get("Origin", "").rstrip("/")
        if origin and origin in config.allowed_origins:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response.headers["Vary"] = "Origin"
        return response


def create_app(config: Config | None = None) -> Flask:
    if load_dotenv is not None:
        load_dotenv()
    resolved_config = config or Config.from_env()
    _register_mime_types()
    _configure_logging(resolved_config.log_level)

    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = resolved_config.max_content_length

    pool = ThreadPoolExecutor(max_workers=resolved_config.thread_pool_workers)
    search_cache = TTLCache(size=resolved_config.search_cache_size, ttl=resolved_config.search_cache_ttl)
    page_cache = TTLCache(size=resolved_config.page_cache_size, ttl=resolved_config.page_cache_ttl)
    search_limiter = RateLimiter(resolved_config.rate_limit_search_rpm)
    read_limiter = RateLimiter(resolved_config.rate_limit_read_rpm)
    subagent_limiter = RateLimiter(resolved_config.rate_limit_subagent_rpm)
    search_service = SearchService(resolved_config, search_cache)
    page_reader = PageReader(resolved_config, page_cache, pool)
    subagent_registry = SubagentRegistry(max_jobs=resolved_config.subagent_max_jobs)
    subagent_runner = SubagentRunner(resolved_config, search_service, page_reader, pool, subagent_registry)

    app.config["IJA_CONFIG"] = resolved_config
    app.config["IJA_STARTED_AT"] = time.time()
    app.config["IJA_POOL"] = pool
    app.config["IJA_SEARCH_CACHE"] = search_cache
    app.config["IJA_PAGE_CACHE"] = page_cache
    app.config["IJA_SEARCH_LIMITER"] = search_limiter
    app.config["IJA_READ_LIMITER"] = read_limiter
    app.config["IJA_SUBAGENT_LIMITER"] = subagent_limiter
    app.config["IJA_SEARCH_SERVICE"] = search_service
    app.config["IJA_PAGE_READER"] = page_reader
    app.config["IJA_SUBAGENT_REGISTRY"] = subagent_registry
    app.config["IJA_SUBAGENT_RUNNER"] = subagent_runner

    register_error_handlers(app)
    _register_headers(app, resolved_config)
    register_blueprints(app)
    return app
