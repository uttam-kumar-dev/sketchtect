"""
Every TTS backend, local or API based, implements TtsProvider. Real
low-latency voice needs sentence-level streaming, not "wait for the
whole reply then synthesize", so the interface is a streaming
generator by design even for providers whose underlying engine is not
natively streaming, such providers just yield one chunk per sentence
instead of one chunk per audio frame.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import AsyncIterator


class TtsProvider(ABC):
    id: str
    display_name: str
    is_local: bool

    @abstractmethod
    async def synthesize_stream(self, text: str) -> AsyncIterator[bytes]:
        """
        Yields audio chunks (WAV or PCM bytes, provider dependent, see
        each provider's docstring) for the given text as they become
        available. Callers should treat each yielded chunk as
        independently playable.
        """
        raise NotImplementedError

    @abstractmethod
    async def health_check(self) -> bool:
        raise NotImplementedError
