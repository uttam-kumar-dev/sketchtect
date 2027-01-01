"""
Groq's audio transcription endpoint runs Whisper large-v3 and is very
fast, which matters for voice mode latency. It is not a streaming API,
it takes a complete audio file, so like the local provider this
re-sends the whole buffered utterance on each call. Requires
GROQ_API_KEY, the same key used for the LLM provider.
"""

from __future__ import annotations

import io
import struct

import httpx

from app.models.base_provider import API_LIMIT_MESSAGE, ApiRateLimitError
from app.models.providers.groq_provider import get_shared_groq_client
from app.voice.base_stt import SttProvider, TranscriptResult

FALLBACK_MESSAGE = ""


def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int, channels: int = 1) -> bytes:
    """Wraps raw PCM16 samples in a minimal WAV header, no external deps needed."""
    byte_rate = sample_rate * channels * 2
    block_align = channels * 2
    data_size = len(pcm_bytes)

    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,  # PCM format
        channels,
        sample_rate,
        byte_rate,
        block_align,
        16,  # bits per sample
        b"data",
        data_size,
    )
    return header + pcm_bytes


class GroqWhisperStt(SttProvider):
    id = "groq_whisper"
    display_name = "Groq API (Whisper large-v3)"
    is_local = False

    def __init__(self, api_key: str, model: str = "whisper-large-v3-turbo"):
        self.api_key = api_key
        self.model = model
        self.base_url = "https://api.groq.com/openai/v1"

    async def _transcribe(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        if not audio_bytes:
            return TranscriptResult(text="")
        wav_bytes = _pcm16_to_wav_bytes(audio_bytes, sample_rate)
        try:
            client = get_shared_groq_client()
            res = await client.post(
                f"{self.base_url}/audio/transcriptions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                files={"file": ("audio.wav", io.BytesIO(wav_bytes), "audio/wav")},
                data={"model": self.model, "language": "en"},
            )
            res.raise_for_status()
            data = res.json()
            return TranscriptResult(text=data.get("text", "").strip())
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 429:
                raise ApiRateLimitError(API_LIMIT_MESSAGE) from exc
            return TranscriptResult(text=FALLBACK_MESSAGE, degraded=True)
        except ApiRateLimitError:
            raise
        except Exception:
            return TranscriptResult(text=FALLBACK_MESSAGE, degraded=True)

    async def transcribe_partial(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        return await self._transcribe(audio_bytes, sample_rate)

    async def transcribe_final(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        return await self._transcribe(audio_bytes, sample_rate)

    async def health_check(self) -> bool:
        return bool(self.api_key)
