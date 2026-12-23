from __future__ import annotations

import logging
import time

from flask import Blueprint, current_app, jsonify

from backend.errors import ApiError
from backend.llm import dispatch_llm, list_provider_models
from backend.text_utils import clamp_int, clean, json_body

llm_bp = Blueprint("llm", __name__, url_prefix="/api")
log = logging.getLogger("ija")


@llm_bp.post("/llm")
def api_llm():
    data = json_body()
    provider = data.get("provider")
    model = clean(data.get("model"), 200)
    api_key = (data.get("api_key") or "").strip()
    system = data.get("system") or ""
    messages = data.get("messages") or []
    if not isinstance(messages, list) or not messages:
        raise ApiError("No messages")
    for message in messages:
        if (
            not isinstance(message, dict)
            or message.get("role") not in ("user", "assistant")
            or not isinstance(message.get("content"), str)
        ):
            raise ApiError("Each message needs a role of user or assistant and text content")
    max_tokens = clamp_int(data.get("max_tokens"), 4096, 16, 32000)
    want_json = bool(data.get("json"))
    if not model:
        raise ApiError("No model chosen")
    if provider in ("anthropic", "openai", "google") and not api_key:
        raise ApiError("No API key", 401)
    config = current_app.config["IJA_CONFIG"]
    started = time.time()
    output = dispatch_llm(
        provider=provider,
        model=model,
        api_key=api_key,
        system=system,
        messages=messages,
        max_tokens=max_tokens,
        want_json=want_json,
        base_url=data.get("base_url"),
        config=config,
    )
    output["ms"] = int((time.time() - started) * 1000)
    log.info("llm %s %s %sms", provider, model, output["ms"])
    return jsonify(output)


@llm_bp.post("/models")
def api_models():
    data = json_body()
    provider = data.get("provider")
    api_key = (data.get("api_key") or "").strip()
    models = list_provider_models(provider, api_key, data.get("base_url"))
    return jsonify({"models": models})
