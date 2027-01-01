from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import AsyncIterator, Literal, Optional

Role = Literal["system", "interviewer", "candidate"]

API_LIMIT_MESSAGE = "API limit reached. Retry after 24 hours."


class ApiRateLimitError(RuntimeError):
    """Raised when an upstream AI provider returns a rate-limit or quota error (HTTP 429)."""

    def __init__(self, message: str = API_LIMIT_MESSAGE):
        super().__init__(message)
        self.message = message


@dataclass
class ModelMessage:
    role: Role
    content: str


@dataclass
class GenerateOptions:
    messages: list[ModelMessage]
    max_tokens: int = 512
    temperature: float = 0.7


@dataclass
class GenerateResult:
    text: str
    # True if the provider could not fulfill the request and this is a fallback message.
    degraded: bool = False


class ModelProvider(ABC):
    id: str
    display_name: str
    is_local: bool

    @abstractmethod
    async def generate(self, options: GenerateOptions) -> GenerateResult:
        """Non streaming generation, used for report scoring and short calls."""
        raise NotImplementedError

    @abstractmethod
    async def generate_stream(self, options: GenerateOptions) -> AsyncIterator[str]:
        """
        Streaming generation, used for live interviewer responses so the
        candidate sees text (and eventually hears audio) as it is
        produced. Yields text chunks as they arrive. Callers that need
        the full text should join the yielded chunks themselves.
        """
        raise NotImplementedError
        yield ""  # pragma: no cover, makes this an async generator for type checkers

    @abstractmethod
    async def health_check(self) -> bool:
        """Cheap connectivity check used at startup and in the health endpoint."""
        raise NotImplementedError
