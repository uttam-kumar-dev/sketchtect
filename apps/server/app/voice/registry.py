"""
Same pattern as app/models/registry.py: local providers are always
registered since they need no credentials, API providers register
only when their key is present. New voice providers go here.
"""

from __future__ import annotations

from app.config import Settings
from app.voice.base_stt import SttProvider
from app.voice.base_tts import TtsProvider
from app.voice.providers.elevenlabs_tts import ElevenLabsTts
from app.voice.providers.groq_stt import GroqWhisperStt
from app.voice.providers.groq_tts import GroqOrpheusTts
from app.voice.providers.local_pyttsx3 import LocalPyttsx3Tts
from app.voice.providers.local_stt import LocalWhisperStt


class VoiceRegistry:
    def __init__(self, settings: Settings):
        self._stt_providers: dict[str, SttProvider] = {}
        self._tts_providers: dict[str, TtsProvider] = {}
        self._default_stt_id = settings.default_stt_provider
        self._default_tts_id = settings.default_tts_provider
        self._groq_tts_voice = settings.groq_tts_voice

        local_stt = LocalWhisperStt(
            model_size=settings.whisper_model_size,
            device=settings.whisper_device,
            compute_type=settings.whisper_compute_type,
            cpu_threads=settings.whisper_cpu_threads,
            num_workers=settings.whisper_num_workers,
            beam_size=settings.whisper_beam_size,
        )
        self._stt_providers[local_stt.id] = local_stt

        local_tts = LocalPyttsx3Tts(rate=settings.tts_rate)
        self._tts_providers[local_tts.id] = local_tts

        if settings.groq_api_key:
            groq_stt = GroqWhisperStt(api_key=settings.groq_api_key)
            self._stt_providers[groq_stt.id] = groq_stt

            groq_tts = GroqOrpheusTts(
                api_key=settings.groq_api_key,
                voice=settings.groq_tts_voice,
            )
            self._tts_providers[groq_tts.id] = groq_tts

        if settings.elevenlabs_api_key:
            elevenlabs_tts = ElevenLabsTts(
                api_key=settings.elevenlabs_api_key, voice_id=settings.elevenlabs_voice_id
            )
            self._tts_providers[elevenlabs_tts.id] = elevenlabs_tts

    def get_stt(self, provider_id: str | None = None, groq_api_key: str | None = None) -> SttProvider:
        chosen = provider_id or self._default_stt_id
        if chosen == "groq_whisper" and groq_api_key:
            return GroqWhisperStt(api_key=groq_api_key)
        return self._stt_providers.get(chosen, self._stt_providers["local_whisper"])

    def get_tts(self, provider_id: str | None = None, groq_api_key: str | None = None) -> TtsProvider:
        chosen = provider_id or self._default_tts_id
        if chosen == "groq_orpheus" and groq_api_key:
            return GroqOrpheusTts(api_key=groq_api_key, voice=self._groq_tts_voice)
        return self._tts_providers.get(chosen, self._tts_providers["local_pyttsx3"])

    def list_stt(self) -> list[SttProvider]:
        return list(self._stt_providers.values())

    def list_tts(self) -> list[TtsProvider]:
        return list(self._tts_providers.values())
