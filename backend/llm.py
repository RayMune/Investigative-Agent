from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

import requests

from backend.config import Config
from backend.errors import ApiError
from backend.security import validate_local_endpoint
from backend.text_utils import clean

try:
    import anthropic
except ImportError:
    anthropic = None


FALLBACK_MODELS = {
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-sonnet-5-5",
}


def has_anthropic() -> bool:
    return anthropic is not None


def _http_error(response: requests.Response, provider_label: str) -> ApiError:
    try:
        payload = response.json()
        err = payload.get("error")
        message = err.get("message") if isinstance(err, dict) else err or payload.get("message")
    except Exception:
        message = response.text[:200]
    status = response.status_code if response.status_code in (400, 401, 403, 404, 429) else 502
    return ApiError(f"{provider_label} error {response.status_code}: {clean(message, 300)}", status)


def call_anthropic(
    key: str,
    model: str,
    system: str,
    messages: list[dict[str, str]],
    max_tokens: int,
    config: Config,
) -> dict[str, Any]:
    if anthropic is None:
        raise ApiError("The anthropic package is not installed on the server", 500)
    client = anthropic.Anthropic(
        api_key=key,
        timeout=config.anthropic_timeout,
        max_retries=config.anthropic_max_retries,
    )
    filtered = [{"role": m["role"], "content": m["content"]} for m in messages if m.get("role") in ("user", "assistant")]
    kwargs: dict[str, Any] = {"model": model, "max_tokens": max_tokens, "messages": filtered}
    if system:
        kwargs["system"] = system
    try:
        if model in FALLBACK_MODELS:
            response = client.beta.messages.create(
                **kwargs,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        else:
            response = client.messages.create(**kwargs)
    except anthropic.AuthenticationError:
        raise ApiError("Anthropic rejected the API key", 401)
    except anthropic.PermissionDeniedError as exc:
        raise ApiError("Anthropic: permission denied. " + str(exc.message)[:200], 403)
    except anthropic.NotFoundError:
        raise ApiError(f"Anthropic: model '{model}' not found", 404)
    except anthropic.RateLimitError:
        raise ApiError("Anthropic: rate limited, try again shortly", 429)
    except anthropic.BadRequestError as exc:
        raise ApiError("Anthropic: " + str(exc.message)[:300], 400)
    except anthropic.APIStatusError as exc:
        raise ApiError(f"Anthropic error {exc.status_code}: " + str(exc.message)[:200], 502)
    except anthropic.APIConnectionError:
        raise ApiError("Could not reach Anthropic", 502)
    if response.stop_reason == "refusal":
        raise ApiError("The model declined this request", 422)
    text = "".join(block.text for block in response.content if getattr(block, "type", "") == "text")
    return {
        "text": text,
        "model": response.model,
        "stop": response.stop_reason,
        "usage": {
            "in": response.usage.input_tokens,
            "out": response.usage.output_tokens,
        },
    }


def call_openai_compatible(
    base_url: str,
    key: str,
    model: str,
    system: str,
    messages: list[dict[str, str]],
    max_tokens: int,
    want_json: bool,
    provider_label: str,
    config: Config,
) -> dict[str, Any]:
    endpoint = base_url.rstrip("/") + "/chat/completions"
    formatted = ([{"role": "system", "content": system}] if system else []) + [
        {"role": m["role"], "content": m["content"]} for m in messages
    ]
    payload: dict[str, Any] = {"model": model, "messages": formatted, "stream": False}
    if provider_label == "OpenAI":
        payload["max_completion_tokens"] = max_tokens
    else:
        payload["max_tokens"] = max_tokens
    if want_json:
        payload["response_format"] = {"type": "json_object"}
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    timeout = (config.llm_timeout_connect, config.llm_timeout_read)
    try:
        response = requests.post(endpoint, json=payload, headers=headers, timeout=timeout)
        if response.status_code == 400 and want_json:
            payload.pop("response_format", None)
            response = requests.post(endpoint, json=payload, headers=headers, timeout=timeout)
    except requests.RequestException as exc:
        raise ApiError(f"Could not reach {provider_label} at {base_url}: {str(exc)[:150]}", 502)
    if response.status_code >= 400:
        raise _http_error(response, provider_label)
    data = response.json()
    choice = (data.get("choices") or [{}])[0]
    message = choice.get("message") or {}
    usage = data.get("usage") or {}
    if choice.get("finish_reason") == "content_filter":
        raise ApiError("The model declined this request", 422)
    return {
        "text": message.get("content") or "",
        "model": data.get("model", model),
        "stop": choice.get("finish_reason"),
        "usage": {"in": usage.get("prompt_tokens"), "out": usage.get("completion_tokens")},
    }


def call_google(
    key: str,
    model: str,
    system: str,
    messages: list[dict[str, str]],
    max_tokens: int,
    want_json: bool,
    config: Config,
) -> dict[str, Any]:
    clean_model = model.removeprefix("models/")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{quote(clean_model)}:generateContent"
    payload: dict[str, Any] = {
        "contents": [
            {
                "role": "model" if m["role"] == "assistant" else "user",
                "parts": [{"text": m["content"]}],
            }
            for m in messages
        ],
        "generationConfig": {"maxOutputTokens": max_tokens},
    }
    if system:
        payload["systemInstruction"] = {"parts": [{"text": system}]}
    if want_json:
        payload["generationConfig"]["responseMimeType"] = "application/json"
    timeout = (config.llm_timeout_connect, config.llm_timeout_read)
    try:
        response = requests.post(url, json=payload, headers={"x-goog-api-key": key}, timeout=timeout)
    except requests.RequestException as exc:
        raise ApiError("Could not reach Google: " + str(exc)[:150], 502)
    if response.status_code >= 400:
        raise _http_error(response, "Google")
    data = response.json()
    candidate = (data.get("candidates") or [{}])[0]
    if not candidate.get("content") and (data.get("promptFeedback") or {}).get("blockReason"):
        raise ApiError("The model declined this request", 422)
    parts = (candidate.get("content") or {}).get("parts", [])
    text = "".join(part.get("text", "") for part in parts if not part.get("thought"))
    usage = data.get("usageMetadata") or {}
    return {
        "text": text,
        "model": clean_model,
        "stop": candidate.get("finishReason"),
        "usage": {"in": usage.get("promptTokenCount"), "out": usage.get("candidatesTokenCount")},
    }


def dispatch_llm(
    provider: str | None,
    model: str,
    api_key: str,
    system: str,
    messages: list[dict[str, str]],
    max_tokens: int,
    want_json: bool,
    base_url: str | None,
    config: Config,
) -> dict[str, Any]:
    if provider == "anthropic":
        return call_anthropic(api_key, model, system, messages, max_tokens, config)
    if provider == "openai":
        return call_openai_compatible(
            "https://api.openai.com/v1",
            api_key,
            model,
            system,
            messages,
            max_tokens,
            want_json,
            "OpenAI",
            config,
        )
    if provider == "google":
        return call_google(api_key, model, system, messages, max_tokens, want_json, config)
    if provider == "local":
        return call_openai_compatible(
            validate_local_endpoint(base_url),
            api_key,
            model,
            system,
            messages,
            max_tokens,
            want_json,
            "Local server",
            config,
        )
    raise ApiError("Unknown provider")


def list_provider_models(provider: str | None, api_key: str, base_url: str | None) -> list[str]:
    try:
        if provider == "anthropic":
            if not api_key:
                raise ApiError("No API key", 401)
            if anthropic is None:
                raise ApiError("The anthropic package is not installed on the server", 500)
            client = anthropic.Anthropic(api_key=api_key, timeout=20.0)
            try:
                return [item.id for item in client.models.list(limit=100)]
            except anthropic.AuthenticationError:
                raise ApiError("Anthropic rejected the API key", 401)
            except anthropic.APIError as exc:
                raise ApiError("Anthropic: " + str(exc)[:200], 502)
        if provider == "openai":
            if not api_key:
                raise ApiError("No API key", 401)
            response = requests.get(
                "https://api.openai.com/v1/models",
                headers={"Authorization": "Bearer " + api_key},
                timeout=20,
            )
            if response.status_code >= 400:
                raise _http_error(response, "OpenAI")
            items = response.json().get("data", [])
            return sorted(
                (
                    item["id"]
                    for item in items
                    if re.match(r"^(gpt|o\d|chatgpt)", item["id"])
                    and not re.search(
                        r"audio|realtime|tts|transcribe|image|search|embedding|moderation",
                        item["id"],
                    )
                ),
                reverse=True,
            )
        if provider == "google":
            if not api_key:
                raise ApiError("No API key", 401)
            response = requests.get(
                "https://generativelanguage.googleapis.com/v1beta/models",
                headers={"x-goog-api-key": api_key},
                params={"pageSize": 200},
                timeout=20,
            )
            if response.status_code >= 400:
                raise _http_error(response, "Google")
            models = response.json().get("models", [])
            return [
                item["name"].removeprefix("models/")
                for item in models
                if "generateContent" in item.get("supportedGenerationMethods", [])
                and not re.search(r"embedding|aqa|imagen|tts|image", item["name"])
            ]
        if provider == "local":
            base = validate_local_endpoint(base_url).rstrip("/")
            headers = {"Authorization": "Bearer " + api_key} if api_key else {}
            response = requests.get(base + "/models", headers=headers, timeout=10)
            if response.status_code >= 400:
                raise _http_error(response, "Local server")
            return [item.get("id") for item in response.json().get("data", []) if item.get("id")]
    except requests.RequestException as exc:
        raise ApiError("Could not connect: " + str(exc)[:200], 502)
    raise ApiError("Unknown provider")
