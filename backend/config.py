from __future__ import annotations

import os
from dataclasses import dataclass


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _env_int(name: str, default: int, minimum: int = 0) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        return default
    return max(minimum, value)


def _env_origins(name: str) -> tuple[str, ...]:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return ()
    return tuple(item.strip().rstrip("/") for item in raw.split(",") if item.strip())


@dataclass(frozen=True)
class Config:
    root_dir: str
    static_dir: str
    host: str
    port: int
    debug: bool
    log_level: str
    user_agent: str
    allow_private_fetch: bool
    enable_archive_fallback: bool
    max_content_length: int
    max_fetch_bytes: int
    max_pdf_pages: int
    max_redirects: int
    thread_pool_workers: int
    search_cache_size: int
    search_cache_ttl: int
    page_cache_size: int
    page_cache_ttl: int
    request_timeout_connect: int
    request_timeout_read: int
    search_timeout: int
    wayback_timeout: int
    llm_timeout_connect: int
    llm_timeout_read: int
    anthropic_timeout: float
    anthropic_max_retries: int
    rate_limit_search_rpm: int
    rate_limit_read_rpm: int
    subagent_max_count: int
    subagent_max_results: int
    subagent_max_pages: int
    subagent_max_jobs: int
    subagent_timeout: int
    rate_limit_subagent_rpm: int
    allowed_origins: tuple[str, ...]
    vendor_cache_max_age: int

    @classmethod
    def from_env(cls, root_dir: str | None = None) -> Config:
        resolved_root = root_dir or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        return cls(
            root_dir=resolved_root,
            static_dir=os.path.join(resolved_root, "static"),
            host=os.environ.get("HOST", "127.0.0.1"),
            port=_env_int("PORT", 5000, minimum=1),
            debug=_env_bool("FLASK_DEBUG", False),
            log_level=os.environ.get("IJA_LOG_LEVEL", "INFO").upper(),
            user_agent=os.environ.get(
                "IJA_USER_AGENT",
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
            ),
            allow_private_fetch=_env_bool("IJA_ALLOW_PRIVATE_FETCH", False),
            enable_archive_fallback=_env_bool("IJA_ENABLE_ARCHIVE_FALLBACK", True),
            max_content_length=_env_int("IJA_MAX_REQUEST_MB", 8, minimum=1) * 1024 * 1024,
            max_fetch_bytes=_env_int("IJA_MAX_FETCH_MB", 12, minimum=1) * 1024 * 1024,
            max_pdf_pages=_env_int("IJA_MAX_PDF_PAGES", 200, minimum=1),
            max_redirects=_env_int("IJA_MAX_REDIRECTS", 6, minimum=1),
            thread_pool_workers=_env_int("IJA_WORKERS", 8, minimum=1),
            search_cache_size=_env_int("IJA_SEARCH_CACHE_SIZE", 300, minimum=1),
            search_cache_ttl=_env_int("IJA_SEARCH_CACHE_TTL", 1800, minimum=1),
            page_cache_size=_env_int("IJA_PAGE_CACHE_SIZE", 600, minimum=1),
            page_cache_ttl=_env_int("IJA_PAGE_CACHE_TTL", 21600, minimum=1),
            request_timeout_connect=_env_int("IJA_FETCH_CONNECT_TIMEOUT", 6, minimum=1),
            request_timeout_read=_env_int("IJA_FETCH_READ_TIMEOUT", 20, minimum=1),
            search_timeout=_env_int("IJA_SEARCH_TIMEOUT", 15, minimum=1),
            wayback_timeout=_env_int("IJA_WAYBACK_TIMEOUT", 12, minimum=1),
            llm_timeout_connect=_env_int("IJA_LLM_CONNECT_TIMEOUT", 10, minimum=1),
            llm_timeout_read=_env_int("IJA_LLM_READ_TIMEOUT", 600, minimum=1),
            anthropic_timeout=float(_env_int("IJA_ANTHROPIC_TIMEOUT", 300, minimum=5)),
            anthropic_max_retries=_env_int("IJA_ANTHROPIC_MAX_RETRIES", 2, minimum=0),
            rate_limit_search_rpm=_env_int("IJA_RATE_LIMIT_SEARCH_RPM", 0, minimum=0),
            rate_limit_read_rpm=_env_int("IJA_RATE_LIMIT_READ_RPM", 0, minimum=0),
            subagent_max_count=_env_int("IJA_SUBAGENT_MAX_COUNT", 5, minimum=1),
            subagent_max_results=_env_int("IJA_SUBAGENT_MAX_RESULTS", 6, minimum=1),
            subagent_max_pages=_env_int("IJA_SUBAGENT_MAX_PAGES", 3, minimum=0),
            subagent_max_jobs=_env_int("IJA_SUBAGENT_MAX_JOBS", 50, minimum=1),
            subagent_timeout=_env_int("IJA_SUBAGENT_TIMEOUT", 60, minimum=5),
            rate_limit_subagent_rpm=_env_int("IJA_SUBAGENT_RATE_LIMIT_RPM", 0, minimum=0),
            allowed_origins=_env_origins("IJA_ALLOWED_ORIGINS"),
            vendor_cache_max_age=_env_int("IJA_VENDOR_CACHE_MAX_AGE", 604800, minimum=0),
        )

    @property
    def default_headers(self) -> dict[str, str]:
        return {
            "User-Agent": self.user_agent,
            "Accept-Language": "en;q=0.9",
            "Accept": "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8",
        }
