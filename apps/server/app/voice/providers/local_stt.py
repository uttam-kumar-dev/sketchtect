"""
Local STT using multilingual faster-whisper (CTranslate2 Whisper). The
default `small` model recognizes Hindi and English and detects the spoken
language per turn; do not use an `.en` model for multilingual speech.

Expects raw PCM16 mono audio at the sample rate the client actually
recorded at (the web client records at 16kHz, see
apps/web/src/hooks/useVoiceCapture.ts). Loading the model is
expensive, so it is loaded once and reused across requests.
"""

from __future__ import annotations

import asyncio
import logging
import numpy as np

from app.voice.base_stt import SttProvider, TranscriptResult

FALLBACK_MESSAGE = ""  # empty transcript is the safest degraded fallback for STT
logger = logging.getLogger("sketchtect.voice.stt")


def _pcm16_bytes_to_float32(audio_bytes: bytes) -> np.ndarray:
    if not audio_bytes:
        return np.zeros(0, dtype=np.float32)
    ints = np.frombuffer(audio_bytes, dtype=np.int16)
    return ints.astype(np.float32) / 32768.0


class LocalWhisperStt(SttProvider):
    id = "local_whisper"
    display_name = "Local model (faster-whisper)"
    is_local = True

    def __init__(
        self,
        model_size: str = "small",
        device: str = "cpu",
        compute_type: str = "int8",
        cpu_threads: int = 0,
        num_workers: int = 1,
        beam_size: int = 5,
    ):
        self.model_size = model_size
        self.device = device
        self.compute_type = compute_type
        self.cpu_threads = cpu_threads
        self.num_workers = num_workers
        self.beam_size = beam_size
        self._model = None  # lazy loaded, see _get_model

    def _get_model(self):
        if self._model is None:
            # Imported lazily so the rest of the app can run even if
            # faster-whisper is not installed, only voice mode needs it.
            from faster_whisper import WhisperModel

            kwargs = {
                "device": self.device,
                "compute_type": self.compute_type,
                "num_workers": self.num_workers,
            }
            if self.cpu_threads > 0:
                kwargs["cpu_threads"] = self.cpu_threads
            self._model = WhisperModel(self.model_size, **kwargs)
        return self._model

    def _transcribe_sync(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        audio = _pcm16_bytes_to_float32(audio_bytes)
        if audio.size == 0:
            return TranscriptResult(text="")
        model = self._get_model()
        segments, info = model.transcribe(
            audio,
            language=None,  # Whisper detects Hindi / English for every turn.
            task="transcribe",
            beam_size=self.beam_size,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 450},
            condition_on_previous_text=False,
        )
        return TranscriptResult(
            text=" ".join(seg.text.strip() for seg in segments).strip(),
            language=info.language,
            language_probability=info.language_probability,
        )

    async def transcribe_partial(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        try:
            # Partial passes use the same engine, callers should throttle
            # how often they call this since it re-decodes the whole buffer.
            return await asyncio.to_thread(self._transcribe_sync, audio_bytes, sample_rate)
        except Exception:
            return TranscriptResult(text=FALLBACK_MESSAGE, degraded=True)

    async def transcribe_final(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        try:
            return await asyncio.to_thread(self._transcribe_sync, audio_bytes, sample_rate)
        except Exception:
            # Do not hide model-load/download errors. Without this, an
            # incomplete Whisper cache looks like the user said nothing.
            logger.exception("Local Whisper transcription failed")
            return TranscriptResult(text=FALLBACK_MESSAGE, degraded=True)

    async def health_check(self) -> bool:
        try:
            # Loading/downloading Whisper can take a long time. Health
            # checks must not freeze the API event loop while it happens.
            await asyncio.wait_for(asyncio.to_thread(self._get_model), timeout=10)
            return True
        except Exception:
            return False
