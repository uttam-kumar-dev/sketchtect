"""
Every STT backend, local or API based, implements SttProvider. The
voice gateway only ever talks to this interface. Streaming ASR is hard
to do well, so the contract here is deliberately simple: feed it audio
bytes as they arrive, ask for a partial guess whenever you want a live
caption, and ask for a final transcript once the candidate stops
talking. A provider is free to implement partial() as a cheap re-run
over the buffered audio, it does not need true incremental decoding.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass
class TranscriptResult:
    text: str
    language: str | None = None
    language_probability: float | None = None
    # True if the provider could not transcribe and this is a fallback.
    degraded: bool = False


class SttProvider(ABC):
    id: str
    display_name: str
    is_local: bool

    @abstractmethod
    async def transcribe_partial(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        """
        Best-effort transcript of whatever audio has been buffered so
        far for the current turn. Called periodically while the
        candidate is still talking, purely to drive a live caption. Cost
        matters more than accuracy here.
        """
        raise NotImplementedError

    @abstractmethod
    async def transcribe_final(self, audio_bytes: bytes, sample_rate: int) -> TranscriptResult:
        """
        Full transcript of the complete utterance, called once the
        candidate's turn has ended. This is what gets recorded into the
        transcript and sent to the model.
        """
        raise NotImplementedError

    @abstractmethod
    async def health_check(self) -> bool:
        raise NotImplementedError
