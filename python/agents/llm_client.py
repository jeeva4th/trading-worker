"""Structured LLM helper with strict timeout and graceful deterministic fallback."""

from __future__ import annotations

import asyncio
import json
import os
import re
from typing import Any, Type, TypeVar

import requests
from pydantic import BaseModel, ValidationError

T = TypeVar("T", bound=BaseModel)


def _extract_json_block(raw_text: str) -> dict[str, Any] | None:
    """Extract and parse a JSON object from raw model output."""
    text = (raw_text or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fenced:
        text = fenced.group(1).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        parsed = json.loads(text[start : end + 1])
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def _call_openai_sync(
    system_prompt: str,
    user_prompt: str,
    api_key: str,
    timeout_sec: float,
    model: str,
) -> str | None:
    resp = requests.post(
        "https://api.openai.com/v1/chat/completions",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json={
            "model": model,
            "temperature": 0.15,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        },
        timeout=timeout_sec,
    )
    if resp.status_code != 200:
        return None
    data = resp.json()
    choices = data.get("choices") or []
    if not choices:
        return None
    return ((choices[0].get("message") or {}).get("content")) or None


def _call_gemini_sync(
    system_prompt: str,
    user_prompt: str,
    api_key: str,
    timeout_sec: float,
    model: str,
) -> str | None:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    resp = requests.post(
        url,
        params={"key": api_key},
        headers={"Content-Type": "application/json"},
        json={
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {
                "temperature": 0.15,
                "responseMimeType": "application/json",
            },
        },
        timeout=timeout_sec,
    )
    if resp.status_code != 200:
        return None
    data = resp.json()
    candidates = data.get("candidates") or []
    if not candidates:
        return None
    parts = ((candidates[0].get("content") or {}).get("parts")) or []
    return "".join(str(p.get("text") or "") for p in parts) or None


async def request_structured_json(
    system_prompt: str,
    user_prompt: str,
    schema_cls: Type[T],
    timeout_sec: float | None = None,
    disable_llm: bool = False,
) -> tuple[T | None, str | None]:
    """Request a strict Pydantic-validated JSON object from configured LLM APIs.

    Returns `(model_instance, None)` on success, or `(None, warning_reason)` on
    timeout, API failure, missing keys, or schema validation failure.
    """
    if disable_llm or os.getenv("MACRO_DISABLE_LLM", "").lower() in {"1", "true", "yes"}:
        return None, None

    timeout = float(timeout_sec or os.getenv("MACRO_LLM_TIMEOUT_SEC", "8") or 8.0)
    gemini_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    openai_key = (os.getenv("OPENAI_API_KEY") or "").strip()

    if not gemini_key and not openai_key:
        return None, None

    schema_hint = json.dumps(schema_cls.model_json_schema(), ensure_ascii=True)
    full_system = (
        f"{system_prompt}\n\n"
        "Respond strictly with ONE valid JSON object matching this Pydantic JSON schema. "
        "Do not output prose or markdown outside the JSON object.\n"
        f"Schema: {schema_hint}"
    )

    try:
        asyncio.get_running_loop()
        in_async_loop = True
    except RuntimeError:
        in_async_loop = False

    errors: list[str] = []
    if gemini_key:
        gemini_model = (os.getenv("MACRO_GEMINI_MODEL") or "gemini-2.0-flash").strip()
        try:
            if in_async_loop:
                raw = await asyncio.to_thread(
                    _call_gemini_sync, full_system, user_prompt, gemini_key, timeout, gemini_model
                )
            else:
                raw = _call_gemini_sync(full_system, user_prompt, gemini_key, timeout, gemini_model)
            parsed = _extract_json_block(raw or "")
            if parsed is not None:
                return schema_cls.model_validate(parsed), None
            errors.append("Gemini returned empty or invalid JSON")
        except (requests.RequestException, ValidationError, ValueError) as exc:
            errors.append(f"Gemini fallback: {exc.__class__.__name__}: {exc}")

    if openai_key:
        openai_model = (os.getenv("MACRO_OPENAI_MODEL") or "gpt-4o-mini").strip()
        try:
            if in_async_loop:
                raw = await asyncio.to_thread(
                    _call_openai_sync, full_system, user_prompt, openai_key, timeout, openai_model
                )
            else:
                raw = _call_openai_sync(full_system, user_prompt, openai_key, timeout, openai_model)
            parsed = _extract_json_block(raw or "")
            if parsed is not None:
                return schema_cls.model_validate(parsed), None
            errors.append("OpenAI returned empty or invalid JSON")
        except (requests.RequestException, ValidationError, ValueError) as exc:
            errors.append(f"OpenAI fallback: {exc.__class__.__name__}: {exc}")

    return None, "; ".join(errors) if errors else "LLM unavailable"
