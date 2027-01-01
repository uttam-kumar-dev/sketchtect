from __future__ import annotations

from app.config import Settings
from app.models.base_provider import ModelProvider
from app.models.providers.groq_provider import GroqProvider
from app.models.providers.ollama_provider import OllamaProvider


class ProviderRegistry:
    def __init__(self, settings: Settings):
        self._providers: dict[str, ModelProvider] = {}
        self._default_id = settings.default_model_provider
        self._groq_model = settings.groq_model

        ollama = OllamaProvider(base_url=settings.ollama_base_url, model=settings.ollama_model)
        self._providers[ollama.id] = ollama

        if settings.groq_api_key:
            groq = GroqProvider(api_key=settings.groq_api_key, model=settings.groq_model)
            self._providers[groq.id] = groq

    def get(self, provider_id: str | None = None, groq_api_key: str | None = None) -> ModelProvider:
        chosen = provider_id or self._default_id
        if groq_api_key and (chosen == "groq" or (chosen not in self._providers and self._default_id == "groq")):
            return GroqProvider(api_key=groq_api_key, model=self._groq_model)
        provider = self._providers.get(chosen)
        if provider is None:
            if groq_api_key:
                return GroqProvider(api_key=groq_api_key, model=self._groq_model)
            provider = self._providers["ollama"]
        return provider

    def list_available(self) -> list[ModelProvider]:
        return list(self._providers.values())
