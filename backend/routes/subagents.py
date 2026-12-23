from __future__ import annotations

from flask import Blueprint, current_app, jsonify, request

from backend.errors import ApiError
from backend.subagents import list_roles, plan_subagent_tasks
from backend.text_utils import clamp_int, client_ip, json_body

subagents_bp = Blueprint("subagents", __name__, url_prefix="/api/subagents")


def _enforce_rate_limit() -> None:
    limiter = current_app.config["IJA_SUBAGENT_LIMITER"]
    allowed, retry_after = limiter.check(client_ip())
    if not allowed:
        raise ApiError(
            "Too many subagent requests. Please wait before trying again.",
            status=429,
            headers={"Retry-After": str(retry_after)},
        )


def _prepare_request(data: dict) -> tuple[list[dict], dict | None]:
    config = current_app.config["IJA_CONFIG"]
    tasks = plan_subagent_tasks(
        query=data.get("query", ""),
        role_ids=data.get("roles"),
        entity=data.get("entity"),
        sites=data.get("sites"),
        region=data.get("region", "wt-wt"),
        timelimit=data.get("timelimit"),
        max_results=data.get("max_results", 6),
        max_pages=data.get("max_pages", 3),
        max_chars=data.get("max_chars", 16000),
        archive=data.get("archive"),
        config=config,
    )
    llm_config = data.get("llm") if isinstance(data.get("llm"), dict) else None
    return tasks, llm_config


@subagents_bp.get("/roles")
def api_roles():
    config = current_app.config["IJA_CONFIG"]
    return jsonify(
        {
            "roles": list_roles(),
            "limits": {
                "max_count": config.subagent_max_count,
                "max_results": config.subagent_max_results,
                "max_pages": config.subagent_max_pages,
                "timeout_seconds": config.subagent_timeout,
            },
        }
    )


@subagents_bp.post("/run")
def api_run():
    _enforce_rate_limit()
    data = json_body()
    tasks, llm_config = _prepare_request(data)
    runner = current_app.config["IJA_SUBAGENT_RUNNER"]
    result = runner.run_sync(tasks, llm_config=llm_config)
    return jsonify(result)


@subagents_bp.post("/dispatch")
def api_dispatch():
    _enforce_rate_limit()
    data = json_body()
    tasks, llm_config = _prepare_request(data)
    runner = current_app.config["IJA_SUBAGENT_RUNNER"]
    job = runner.dispatch_async(tasks, llm_config=llm_config)
    return jsonify(job), 202


@subagents_bp.get("/jobs")
def api_jobs():
    registry = current_app.config["IJA_SUBAGENT_REGISTRY"]
    limit = clamp_int(request.args.get("limit"), 20, 1, 100)
    return jsonify({"jobs": registry.list_jobs(limit=limit)})


@subagents_bp.get("/jobs/<job_id>")
def api_job_detail(job_id: str):
    registry = current_app.config["IJA_SUBAGENT_REGISTRY"]
    job = registry.get(job_id)
    if job is None:
        raise ApiError("Subagent job not found", status=404)
    return jsonify(job)
