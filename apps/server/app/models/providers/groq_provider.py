from __future__ import annotations

import json
import logging
from typing import AsyncIterator

import httpx

from app.models.base_provider import GenerateOptions, GenerateResult, ModelProvider

logger = logging.getLogger(__name__)

FALLBACK_MESSAGE = "The Groq API call failed. Check GROQ_API_KEY and network access."
DEFAULT_MODEL = "llama-3.3-70b-versatile"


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
            async with httpx.AsyncClient(timeout=30) as client:
                res = await client.post(f"{self.base_url}/chat/completions", json=payload, headers=self._headers())
                res.raise_for_status()
                data = res.json()
                text = data["choices"][0]["message"]["content"].strip()
                return GenerateResult(text=text)
        except httpx.HTTPStatusError as e:
            logger.error("Groq API error: %s", str(e))
            return GenerateResult(text=FALLBACK_MESSAGE, degraded=True)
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
            async with httpx.AsyncClient(timeout=30) as client:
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
            logger.error("Groq API stream error: %s", str(e))
            yield FALLBACK_MESSAGE
        except Exception as e:
            logger.exception("An unexpected error occurred during Groq stream")
            yield FALLBACK_MESSAGE

    async def health_check(self) -> bool:
        return bool(self.api_key)
