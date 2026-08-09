"""
ElevenLabs is the recommended hosted TTS provider once a candidate
wants a natural sounding interviewer voice instead of the local OS
voice. Uses the streaming synthesis endpoint so playback can begin
before the full audio is generated. Requires ELEVENLABS_API_KEY.
"""

from __future__ import annotations

from typing import AsyncIterator

import httpx

from app.voice.base_tts import TtsProvider

DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM"  # ElevenLabs default "Rachel" voice


class ElevenLabsTts(TtsProvider):
    id = "elevenlabs"
    display_name = "ElevenLabs API"
    is_local = False

    def __init__(self, api_key: str, voice_id: str = DEFAULT_VOICE_ID, model_id: str = "eleven_turbo_v2_5"):
        self.api_key = api_key
        self.voice_id = voice_id
        self.model_id = model_id
        self.base_url = "https://api.elevenlabs.io/v1"

    async def synthesize_stream(self, text: str) -> AsyncIterator[bytes]:
        if not text.strip():
            return
        url = f"{self.base_url}/text-to-speech/{self.voice_id}/stream"
        payload = {"text": text, "model_id": self.model_id}
        headers = {"xi-api-key": self.api_key, "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                async with client.stream("POST", url, json=payload, headers=headers) as res:
                    res.raise_for_status()
                    async for chunk in res.aiter_bytes(chunk_size=4096):
                        if chunk:
                            yield chunk
        except Exception:
            # No audio fallback here on purpose, the candidate still has
            # the text version of the reply in chat if voice synthesis fails.
            return

    async def health_check(self) -> bool:
        return bool(self.api_key)
