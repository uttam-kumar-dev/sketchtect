from __future__ import annotations

import json
from typing import AsyncIterator

import httpx

from app.models.base_provider import GenerateOptions, GenerateResult, ModelProvider

FALLBACK_MESSAGE = "I could not reach the local model. Check that Ollama is running."


def _to_ollama_messages(messages) -> list[dict]:
    role_map = {"candidate": "user", "interviewer": "assistant", "system": "system"}
    return [{"role": role_map[m.role], "content": m.content} for m in messages]


class OllamaProvider(ModelProvider):
    id = "ollama"
    display_name = "Local model (Ollama)"
    is_local = True

    def __init__(self, base_url: str = "http://localhost:11434", model: str = "llama3.1"):
        self.base_url = base_url.rstrip("/")
        self.model = model

    async def generate(self, options: GenerateOptions) -> GenerateResult:
        payload = {
            "model": self.model,
            "messages": _to_ollama_messages(options.messages),
            "stream": False,
            "options": {"temperature": options.temperature, "num_predict": options.max_tokens},
        }
        try:
            async with httpx.AsyncClient(timeout=60) as client:
                res = await client.post(f"{self.base_url}/api/chat", json=payload)
                res.raise_for_status()
                data = res.json()
                text = (data.get("message") or {}).get("content", "").strip()
                return GenerateResult(text=text)
        except Exception:
            return GenerateResult(text=FALLBACK_MESSAGE, degraded=True)

    async def generate_stream(self, options: GenerateOptions) -> AsyncIterator[str]:
        payload = {
            "model": self.model,
            "messages": _to_ollama_messages(options.messages),
            "stream": True,
            "options": {"temperature": options.temperature, "num_predict": options.max_tokens},
        }
        try:
            async with httpx.AsyncClient(timeout=60) as client:
                async with client.stream("POST", f"{self.base_url}/api/chat", json=payload) as res:
                    res.raise_for_status()
                    async for line in res.aiter_lines():
                        if not line.strip():
                            continue
                        parsed = json.loads(line)
                        piece = (parsed.get("message") or {}).get("content", "")
                        if piece:
                            yield piece
        except Exception:
            yield FALLBACK_MESSAGE

    async def health_check(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=5) as client:
                res = await client.get(f"{self.base_url}/api/tags")
                return res.status_code == 200
        except Exception:
            return False
