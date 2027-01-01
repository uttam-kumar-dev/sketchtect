"""
Groq TTS using the Orpheus model (canopylabs/orpheus-v1-english).
Endpoint is OpenAI-compatible: POST /openai/v1/audio/speech.
Response format is WAV only. The API does not stream, so we get the
full WAV back in one shot and yield it as a single chunk. This still
satisfies the TtsProvider contract and gives the frontend enough to
start playback immediately after the first (and only) chunk arrives.

The Orpheus model supports expressive vocal direction tags in the input
text: [cheerful], [whispering], [dramatic], [laughing], etc. The
provider wraps the interviewer reply with a neutral tag by default so
the voice sounds naturally conversational rather than flat.

Requires the same GROQ_API_KEY used for the LLM and STT providers.
"""

from __future__ import annotations

import logging
import re
from typing import AsyncIterator

import httpx

from app.models.base_provider import API_LIMIT_MESSAGE, ApiRateLimitError
from app.models.providers.groq_provider import get_shared_groq_client
from app.voice.base_tts import TtsProvider

logger = logging.getLogger("sketchtect.voice.tts")

DEFAULT_MODEL = "canopylabs/orpheus-v1-english"
# Valid voices: autumn, diana, hannah (female) | austin, daniel, troy (male)
DEFAULT_VOICE = "autumn"
# 200 chars is the Orpheus per-request limit (spoken characters only).
_CHUNK_LIMIT = 190
_EMOTION_TAG_RE = re.compile(r"<(?:sigh|chuckle|laugh|gasp|groan|sniff)>", re.IGNORECASE)


def _spoken_len(text: str) -> int:
    """Character count excluding emotion tags, which produce no spoken audio."""
    return len(_EMOTION_TAG_RE.sub("", text))


def _split_by_limit(text: str, limit: int) -> list[str]:
    """Split text into chunks whose spoken length fits within the per-request limit."""
    words = text.split()
    chunks: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip() if current else word
        if _spoken_len(candidate) > limit:
            if current:
                chunks.append(current)
            current = word
        else:
            current = candidate
    if current:
        chunks.append(current)
    return chunks or [text[:limit]]


class GroqOrpheusTts(TtsProvider):
    id = "groq_orpheus"
    display_name = "Groq Orpheus TTS"
    is_local = False

    def __init__(
        self,
        api_key: str,
        model: str = DEFAULT_MODEL,
        voice: str = DEFAULT_VOICE,
    ):
        self.api_key = api_key
        self.model = model
        self.voice = voice
        self.base_url = "https://api.groq.com/openai/v1"

    async def _synthesize_chunk(self, client: httpx.AsyncClient, text: str) -> bytes:
        payload = {
            "model": self.model,
            "input": text,
            "voice": self.voice,
            "response_format": "wav",
        }
        logger.info("Groq TTS request — model=%r voice=%r text=%r", self.model, self.voice, text[:60])
        res = await client.post(
            f"{self.base_url}/audio/speech",
            headers={"Authorization": f"Bearer {self.api_key}"},
            json=payload,
            timeout=30,
        )
        res.raise_for_status()
        return res.content

    async def synthesize_single(self, text: str) -> list[bytes]:
        """Synthesize a sentence/phrase (splitting safely if longer than Orpheus limit)."""
        if not text or not text.strip():
            return []
        audio_parts: list[bytes] = []
        client = get_shared_groq_client()
        for chunk in _split_by_limit(text.strip(), _CHUNK_LIMIT):
            try:
                audio = await self._synthesize_chunk(client, chunk)
                if audio:
                    audio_parts.append(audio)
            except httpx.HTTPStatusError as e:
                if e.response.status_code == 429:
                    logger.warning("Groq Orpheus TTS rate limit reached")
                    raise ApiRateLimitError(API_LIMIT_MESSAGE) from e
                logger.error(
                    "Groq Orpheus TTS HTTP %s for chunk %r: %s",
                    e.response.status_code,
                    chunk[:40],
                    e.response.text,
                )
            except ApiRateLimitError:
                raise
            except Exception:
                logger.exception("Groq Orpheus TTS unexpected error for chunk %r", chunk[:40])
        return audio_parts

    async def synthesize_stream(self, text: str) -> AsyncIterator[bytes]:
        if not text.strip():
            return
        chunks = _split_by_limit(text.strip(), _CHUNK_LIMIT)
        client = get_shared_groq_client()
        for chunk in chunks:
            try:
                audio = await self._synthesize_chunk(client, chunk)
                if audio:
                    yield audio
            except httpx.HTTPStatusError as e:
                if e.response.status_code == 429:
                    logger.warning("Groq Orpheus TTS rate limit reached")
                    raise ApiRateLimitError(API_LIMIT_MESSAGE) from e
                logger.error(
                    "Groq Orpheus TTS HTTP %s for chunk %r: %s",
                    e.response.status_code,
                    chunk[:40],
                    e.response.text,
                )
                continue
            except ApiRateLimitError:
                raise
            except Exception:
                logger.exception("Groq Orpheus TTS unexpected error for chunk %r", chunk[:40])
                continue

    async def health_check(self) -> bool:
        return bool(self.api_key)
