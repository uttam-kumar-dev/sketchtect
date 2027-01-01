from __future__ import annotations

import json
import logging
from typing import AsyncIterator

import httpx

from app.models.base_provider import (
    API_LIMIT_MESSAGE,
    ApiRateLimitError,
    GenerateOptions,
    GenerateResult,
    ModelProvider,
)

logger = logging.getLogger(__name__)

FALLBACK_MESSAGE = "The Groq API call failed. Check GROQ_API_KEY and network access."
DEFAULT_MODEL = "openai/gpt-oss-120b"

# Shared keep-alive HTTP client avoids repeated TLS handshakes to api.groq.com.
_shared_client: httpx.AsyncClient | None = None


def get_shared_groq_client() -> httpx.AsyncClient:
    global _shared_client
    if _shared_client is None or _shared_client.is_closed:
        _shared_client = httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=8.0),
            limits=httpx.Limits(max_keepalive_connections=20, max_connections=40),
        )
    return _shared_client


def _is_rate_limit_response(exc: httpx.HTTPStatusError) -> bool:
    if exc.response.status_code == 429:
        return True
    try:
        body = exc.response.text.lower()
    except Exception:
        return False
    return "rate_limit" in body or "quota" in body or "tokens per day" in body


def _to_openai_messages(messages) -> list[dict]:
    role_map = {"candidate": "user", "interviewer": "assistant", "system": "system"}
    return [{"role": role_map[m.role], "content": m.content} for m in messages]


class GroqProvider(ModelProvider):
    id = "groq"
    display_name = "Groq API"
    is_local = False

    def __init__(self, api_key: str, model: str = DEFAULT_MODEL):
        self.api_key = api_key
        self.model = model
        self.base_url = "https://api.groq.com/openai/v1"

    def _headers(self) -> dict:
        return {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}

    async def generate(self, options: GenerateOptions) -> GenerateResult:
        payload = {
            "model": self.model,
            "messages": _to_openai_messages(options.messages),
            "temperature": options.temperature,
            "max_tokens": options.max_tokens,
            "stream": False,
        }
        try:
            client = get_shared_groq_client()
            res = await client.post(f"{self.base_url}/chat/completions", json=payload, headers=self._headers())
            res.raise_for_status()
            data = res.json()
            message_content = data["choices"][0]["message"].get("content") or ""
            text = message_content.strip()
            return GenerateResult(text=text)
        except httpx.HTTPStatusError as e:
            if _is_rate_limit_response(e):
                logger.warning("Groq API rate limit reached: %s", str(e))
                raise ApiRateLimitError(API_LIMIT_MESSAGE) from e
            logger.error("Groq API error: %s", str(e))
            return GenerateResult(text=FALLBACK_MESSAGE, degraded=True)
        except ApiRateLimitError:
            raise
        except Exception as e:
            logger.exception("An unexpected error occurred during Groq generation")
            return GenerateResult(text=FALLBACK_MESSAGE, degraded=True)

    async def generate_stream(self, options: GenerateOptions) -> AsyncIterator[str]:
        payload = {
            "model": self.model,
            "messages": _to_openai_messages(options.messages),
            "temperature": options.temperature,
            "max_tokens": options.max_tokens,
            "stream": True,
        }
        try:
            client = get_shared_groq_client()
            async with client.stream(
                "POST", f"{self.base_url}/chat/completions", json=payload, headers=self._headers()
            ) as res:
                res.raise_for_status()
                async for line in res.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    data_str = line[len("data: ") :].strip()
                    if data_str == "[DONE]":
                        continue
                    try:
                        parsed = json.loads(data_str)
                        piece = parsed["choices"][0].get("delta", {}).get("content", "")
                        if piece:
                            yield piece
                    except (json.JSONDecodeError, KeyError, IndexError):
                        continue
        except httpx.HTTPStatusError as e:
            if _is_rate_limit_response(e):
                logger.warning("Groq API stream rate limit reached: %s", str(e))
                raise ApiRateLimitError(API_LIMIT_MESSAGE) from e
            logger.error("Groq API stream error: %s", str(e))
            yield FALLBACK_MESSAGE
        except ApiRateLimitError:
            raise
        except Exception as e:
            logger.exception("An unexpected error occurred during Groq stream")
            yield FALLBACK_MESSAGE

    async def health_check(self) -> bool:
        return bool(self.api_key)
