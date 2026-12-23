from __future__ import annotations

import re
import threading
import time
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from typing import Any

from backend.config import Config
from backend.errors import ApiError
from backend.extractor import PageReader
from backend.llm import dispatch_llm
from backend.search import SearchService
from backend.text_utils import clamp_int, clean, sanitize_domains


@dataclass(frozen=True)
class SubagentRole:
    id: str
    label: str
    description: str
    search_kind: str
    query_suffix: str
    default_timelimit: str | None
    use_archive: bool
    default_enabled: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "description": self.description,
            "search_kind": self.search_kind,
            "default_timelimit": self.default_timelimit,
            "use_archive": self.use_archive,
            "default_enabled": self.default_enabled,
        }


SUBAGENT_ROLES: dict[str, SubagentRole] = {
    "web_scout": SubagentRole(
        id="web_scout",
        label="Web Scout",
        description="Broad open-web discovery and full-page text extraction.",
        search_kind="web",
        query_suffix="",
        default_timelimit=None,
        use_archive=True,
        default_enabled=True,
    ),
    "news_monitor": SubagentRole(
        id="news_monitor",
        label="News Monitor",
        description="Recent news coverage, statements, and breaking developments.",
        search_kind="news",
        query_suffix="",
        default_timelimit="m",
        use_archive=True,
        default_enabled=True,
    ),
    "fact_checker": SubagentRole(
        id="fact_checker",
        label="Fact Checker",
        description="Cross-checks claims for corroboration, denials, or contradictions.",
        search_kind="web",
        query_suffix="(investigation OR audit OR statement OR response OR denied)",
        default_timelimit=None,
        use_archive=True,
        default_enabled=True,
    ),
    "entity_profiler": SubagentRole(
        id="entity_profiler",
        label="Entity Profiler",
        description="Profiles named individuals, companies, filings, and affiliations.",
        search_kind="web",
        query_suffix="(director OR filing OR registry OR ownership OR profile)",
        default_timelimit=None,
        use_archive=True,
        default_enabled=False,
    ),
    "archive_hunter": SubagentRole(
        id="archive_hunter",
        label="Archive Hunter",
        description="Hunts primary PDFs, reports, and archived snapshots via Wayback.",
        search_kind="web",
        query_suffix="filetype:pdf",
        default_timelimit=None,
        use_archive=True,
        default_enabled=False,
    ),
}

DEFAULT_ROLE_IDS = [role.id for role in SUBAGENT_ROLES.values() if role.default_enabled]

EXCERPT_STOP = {
    "about", "after", "again", "before", "being", "between", "could", "does", "from",
    "have", "into", "more", "most", "other", "over", "said", "says", "should", "some",
    "such", "than", "that", "their", "there", "these", "they", "this", "those", "under",
    "were", "what", "when", "where", "which", "while", "with", "would",
}


def list_roles() -> list[dict[str, Any]]:
    return [role.to_dict() for role in SUBAGENT_ROLES.values()]


def _query_terms(text: str) -> list[str]:
    tokens = re.findall(r"[\w'-]{3,}", (text or "").lower())
    seen: set[str] = set()
    terms: list[str] = []
    for token in tokens:
        if token in EXCERPT_STOP or token in seen:
            continue
        seen.add(token)
        terms.append(token)
    return terms


def extract_key_excerpts(query: str, pages: list[dict[str, Any]], limit: int = 4) -> list[dict[str, Any]]:
    terms = _query_terms(query)
    if not terms:
        return []
    candidates: list[tuple[float, dict[str, Any]]] = []
    seen: set[str] = set()
    need = max(1, (len(terms) + 2) // 3)
    for page in pages:
        if not page.get("ok"):
            continue
        raw = re.sub(r"\s+", " ", page.get("text") or "")
        sentences = re.split(r"(?<=[.!?;])\s+(?=[A-Z0-9\"'(])", raw)
        per_page = 0
        for sentence in sentences:
            cleaned = sentence.strip()
            if len(cleaned) < 40 or len(cleaned) > 380:
                continue
            low = cleaned.lower()
            hits = sum(1 for term in terms if term in low)
            if hits < need:
                continue
            fingerprint = low[:64]
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            score = hits + (0.4 if re.search(r"\d", cleaned) else 0.0)
            candidates.append(
                (
                    score,
                    {
                        "text": cleaned,
                        "url": page.get("url", ""),
                        "site": page.get("site", ""),
                        "title": page.get("title", ""),
                    },
                )
            )
            per_page += 1
            if per_page >= 2:
                break
    candidates.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in candidates[:limit]]


def plan_subagent_tasks(
    query: str,
    role_ids: list[str] | None = None,
    entity: str | None = None,
    sites: list[str] | None = None,
    region: str = "wt-wt",
    timelimit: str | None = None,
    max_results: int = 6,
    max_pages: int = 3,
    max_chars: int = 16000,
    archive: bool | None = None,
    config: Config | None = None,
) -> list[dict[str, Any]]:
    base_query = clean(query, 320)
    if not base_query:
        raise ApiError("Empty query")
    focus_entity = clean(entity, 120)
    max_count = config.subagent_max_count if config else 5
    cap_results = config.subagent_max_results if config else 10
    cap_pages = config.subagent_max_pages if config else 6
    resolved_results = clamp_int(max_results, 6, 1, max(1, cap_results))
    resolved_pages = clamp_int(max_pages, 3, 0, max(0, cap_pages))
    resolved_chars = clamp_int(max_chars, 16000, 1000, 100000)
    clean_sites = sanitize_domains(sites, limit=6)
    valid_region = clean(region, 20) or "wt-wt"
    valid_timelimit = timelimit if timelimit in ("d", "w", "m", "y") else None

    requested = role_ids if isinstance(role_ids, list) and role_ids else list(DEFAULT_ROLE_IDS)
    selected: list[str] = []
    for item in requested:
        if not isinstance(item, str):
            continue
        role_id = item.strip().lower()
        if role_id not in SUBAGENT_ROLES:
            raise ApiError(f"Unknown subagent role: {item}")
        if role_id not in selected:
            selected.append(role_id)
        if len(selected) >= max_count:
            break
    if not selected:
        selected = list(DEFAULT_ROLE_IDS[:max_count])

    tasks: list[dict[str, Any]] = []
    for role_id in selected:
        role = SUBAGENT_ROLES[role_id]
        target = base_query
        if role_id == "entity_profiler" and focus_entity and focus_entity.lower() not in target.lower():
            target = f"{focus_entity} {target}"
        elif focus_entity and role_id == "fact_checker" and focus_entity.lower() not in target.lower():
            target = f"{focus_entity} {target}"
        effective_query = f"{target} {role.query_suffix}".strip() if role.query_suffix else target
        task_timelimit = valid_timelimit if role.search_kind == "news" else None
        if role.search_kind == "news" and not task_timelimit:
            task_timelimit = role.default_timelimit
        tasks.append(
            {
                "id": "sa-" + uuid.uuid4().hex[:8],
                "role": role.id,
                "label": role.label,
                "query": base_query,
                "effective_query": clean(effective_query, 380),
                "search_kind": role.search_kind,
                "sites": clean_sites,
                "region": valid_region,
                "timelimit": task_timelimit,
                "max_results": resolved_results,
                "max_pages": resolved_pages,
                "max_chars": resolved_chars,
                "archive": role.use_archive if archive is None else bool(archive),
            }
        )
    return tasks


class SubagentRegistry:
    def __init__(self, max_jobs: int = 50):
        self.max_jobs = max_jobs
        self._jobs: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._lock = threading.Lock()

    def create(self, query: str, tasks: list[dict[str, Any]]) -> dict[str, Any]:
        job_id = "job-" + uuid.uuid4().hex[:10]
        now = time.time()
        record: dict[str, Any] = {
            "id": job_id,
            "query": query,
            "status": "running",
            "created_at": now,
            "completed_at": None,
            "duration_ms": 0,
            "subagents": [
                {
                    "id": task["id"],
                    "role": task["role"],
                    "label": task["label"],
                    "query": task["query"],
                    "effective_query": task["effective_query"],
                    "search_kind": task["search_kind"],
                    "status": "queued",
                    "engine": None,
                    "duration_ms": 0,
                    "results": [],
                    "pages": [],
                    "key_excerpts": [],
                    "synthesis": "",
                    "error": "",
                }
                for task in tasks
            ],
            "unique_sources": [],
            "summary": {
                "total": len(tasks),
                "completed": 0,
                "partial": 0,
                "failed": 0,
                "pages_read": 0,
                "unique_sources": 0,
            },
        }
        with self._lock:
            self._jobs[job_id] = record
            self._jobs.move_to_end(job_id)
            while len(self._jobs) > self.max_jobs:
                self._jobs.popitem(last=False)
            return self._clone(record)

    def update_subagent(self, job_id: str, subagent_id: str, patch: dict[str, Any]) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            for entry in job["subagents"]:
                if entry["id"] == subagent_id:
                    entry.update(patch)
                    break

    def finalize(self, job_id: str, unique_sources: list[dict[str, Any]]) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            completed = sum(1 for s in job["subagents"] if s["status"] == "completed")
            partial = sum(1 for s in job["subagents"] if s["status"] == "partial")
            failed = sum(1 for s in job["subagents"] if s["status"] == "failed")
            pages_read = sum(sum(1 for p in s["pages"] if p.get("ok")) for s in job["subagents"])
            job["unique_sources"] = unique_sources
            job["completed_at"] = time.time()
            job["duration_ms"] = int((job["completed_at"] - job["created_at"]) * 1000)
            job["summary"] = {
                "total": len(job["subagents"]),
                "completed": completed,
                "partial": partial,
                "failed": failed,
                "pages_read": pages_read,
                "unique_sources": len(unique_sources),
            }
            if completed + partial == 0 and failed > 0:
                job["status"] = "failed"
            elif failed > 0 or partial > 0:
                job["status"] = "partial"
            else:
                job["status"] = "completed"
            return self._clone(job)

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return self._clone(job) if job else None

    def list_jobs(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            items = list(self._jobs.values())[::-1][:limit]
            return [
                {
                    "id": item["id"],
                    "query": item["query"],
                    "status": item["status"],
                    "created_at": item["created_at"],
                    "completed_at": item["completed_at"],
                    "duration_ms": item["duration_ms"],
                    "summary": dict(item["summary"]),
                    "roles": [s["role"] for s in item["subagents"]],
                }
                for item in items
            ]

    def _clone(self, job: dict[str, Any]) -> dict[str, Any]:
        return {
            **job,
            "summary": dict(job["summary"]),
            "unique_sources": [dict(s) for s in job["unique_sources"]],
            "subagents": [
                {
                    **s,
                    "results": [dict(r) for r in s["results"]],
                    "pages": [dict(p) for p in s["pages"]],
                    "key_excerpts": [dict(k) for k in s["key_excerpts"]],
                }
                for s in job["subagents"]
            ],
        }


def _aggregate_sources(subagent_outputs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_url: dict[str, dict[str, Any]] = {}
    for output in subagent_outputs:
        role = output["role"]
        label = output["label"]
        for page in output.get("pages", []):
            url = page.get("url")
            if not page.get("ok") or not url:
                continue
            existing = by_url.get(url)
            if existing:
                if role not in existing["roles"]:
                    existing["roles"].append(role)
                    existing["role_labels"].append(label)
                continue
            by_url[url] = {
                "url": url,
                "site": page.get("site", ""),
                "title": page.get("title") or page.get("site", ""),
                "date": page.get("date") or "",
                "via": page.get("via") or "direct",
                "archived": page.get("archived") or "",
                "chars": page.get("chars") or len(page.get("text") or ""),
                "text": page.get("text") or "",
                "roles": [role],
                "role_labels": [label],
            }
    return list(by_url.values())


class SubagentRunner:
    def __init__(
        self,
        config: Config,
        search_service: SearchService,
        page_reader: PageReader,
        pool: ThreadPoolExecutor,
        registry: SubagentRegistry,
    ):
        self.config = config
        self.search_service = search_service
        self.page_reader = page_reader
        self.pool = pool
        self.registry = registry

    def _synthesize(
        self,
        task: dict[str, Any],
        pages: list[dict[str, Any]],
        llm_config: dict[str, Any],
    ) -> str:
        ok_pages = [p for p in pages if p.get("ok")][:3]
        if not ok_pages:
            return ""
        provider = llm_config.get("provider")
        model = clean(llm_config.get("model"), 200)
        api_key = (llm_config.get("api_key") or "").strip()
        base_url = llm_config.get("base_url")
        if not provider or not model:
            return ""
        if provider in ("anthropic", "openai", "google") and not api_key:
            return ""
        blocks = [
            f"[S{idx + 1}] {p.get('title') or p.get('site')} | {p.get('site')}\n{(p.get('text') or '')[:3500]}"
            for idx, p in enumerate(ok_pages)
        ]
        system = (
            f"You are the {task['label']} investigative subagent. "
            "Summarize only verifiable facts from the provided sources in 2 to 4 concise sentences. "
            "Tag claims with [S1], [S2], etc. Do not speculate or invent details."
        )
        user = f"QUERY: {task['query']}\n\nSOURCES:\n" + "\n\n".join(blocks)
        result = dispatch_llm(
            provider=provider,
            model=model,
            api_key=api_key,
            system=system,
            messages=[{"role": "user", "content": user}],
            max_tokens=512,
            want_json=False,
            base_url=base_url,
            config=self.config,
        )
        return (result.get("text") or "").strip()

    def _run_one(
        self,
        job_id: str,
        task: dict[str, Any],
        llm_config: dict[str, Any] | None,
    ) -> dict[str, Any]:
        started = time.time()
        self.registry.update_subagent(job_id, task["id"], {"status": "running"})
        try:
            search_data = self.search_service.search(
                query=task["effective_query"],
                max_results=task["max_results"],
                sites=task["sites"],
                kind=task["search_kind"],
                region=task["region"],
                timelimit=task["timelimit"],
            )
            results = search_data.get("results", [])
            urls = [item["url"] for item in results if item.get("url")]
            pages: list[dict[str, Any]] = []
            good: list[dict[str, Any]] = []
            idx = 0
            target_pages = task["max_pages"]
            while len(good) < target_pages and idx < len(urls):
                batch = urls[idx : idx + (target_pages - len(good)) + 1]
                idx += len(batch)
                fetched = self.page_reader.read_many(
                    batch,
                    max_chars=task["max_chars"],
                    archive=task["archive"],
                )
                pages.extend(fetched)
                good.extend(page for page in fetched if page.get("ok"))
            pages = pages[: max(target_pages + 2, len(good))]
            excerpts = extract_key_excerpts(task["query"], good, limit=4)
            synthesis = ""
            error = ""
            if llm_config and good:
                try:
                    synthesis = self._synthesize(task, good, llm_config)
                except Exception as exc:
                    error = "Synthesis failed: " + str(exc)[:180]
            if not results:
                status = "partial"
            elif target_pages > 0 and not good:
                status = "partial"
            elif error:
                status = "partial"
            else:
                status = "completed"
            outcome = {
                "id": task["id"],
                "role": task["role"],
                "label": task["label"],
                "query": task["query"],
                "effective_query": task["effective_query"],
                "search_kind": task["search_kind"],
                "status": status,
                "engine": search_data.get("engine"),
                "duration_ms": int((time.time() - started) * 1000),
                "results": results,
                "pages": pages,
                "key_excerpts": excerpts,
                "synthesis": synthesis,
                "error": error,
            }
        except Exception as exc:
            outcome = {
                "id": task["id"],
                "role": task["role"],
                "label": task["label"],
                "query": task["query"],
                "effective_query": task["effective_query"],
                "search_kind": task["search_kind"],
                "status": "failed",
                "engine": None,
                "duration_ms": int((time.time() - started) * 1000),
                "results": [],
                "pages": [],
                "key_excerpts": [],
                "synthesis": "",
                "error": str(exc)[:240],
            }
        self.registry.update_subagent(job_id, task["id"], outcome)
        return outcome

    def _execute_job(
        self,
        job_id: str,
        tasks: list[dict[str, Any]],
        llm_config: dict[str, Any] | None,
    ) -> dict[str, Any]:
        worker_count = max(1, min(len(tasks), self.config.subagent_max_count))
        outputs: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=worker_count) as executor:
            futures = {
                executor.submit(self._run_one, job_id, task, llm_config): task
                for task in tasks
            }
            for future in as_completed(futures, timeout=self.config.subagent_timeout):
                task = futures[future]
                try:
                    outputs.append(future.result())
                except Exception as exc:
                    failed = {
                        "id": task["id"],
                        "role": task["role"],
                        "label": task["label"],
                        "query": task["query"],
                        "effective_query": task["effective_query"],
                        "search_kind": task["search_kind"],
                        "status": "failed",
                        "engine": None,
                        "duration_ms": 0,
                        "results": [],
                        "pages": [],
                        "key_excerpts": [],
                        "synthesis": "",
                        "error": str(exc)[:240],
                    }
                    self.registry.update_subagent(job_id, task["id"], failed)
                    outputs.append(failed)
        unique_sources = _aggregate_sources(outputs)
        finalized = self.registry.finalize(job_id, unique_sources)
        return finalized or self.registry.get(job_id) or {}

    def run_sync(
        self,
        tasks: list[dict[str, Any]],
        llm_config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        query = tasks[0]["query"] if tasks else ""
        job = self.registry.create(query, tasks)
        return self._execute_job(job["id"], tasks, llm_config)

    def dispatch_async(
        self,
        tasks: list[dict[str, Any]],
        llm_config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        query = tasks[0]["query"] if tasks else ""
        job = self.registry.create(query, tasks)
        self.pool.submit(self._execute_job, job["id"], tasks, llm_config)
        return job
