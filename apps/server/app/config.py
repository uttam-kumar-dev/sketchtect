"""
Central config. Local model settings have real defaults so the app
runs with zero environment setup as long as Ollama is installed. API
provider settings default to empty, since they are optional.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from dotenv import load_dotenv

load_dotenv()


@dataclass
class Settings:
    default_model_provider: str = os.getenv("DEFAULT_MODEL_PROVIDER", "ollama")

    ollama_base_url: str = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    ollama_model: str = os.getenv("OLLAMA_MODEL", "llama3.1")

    groq_api_key: str = os.getenv("GROQ_API_KEY", "")
    groq_model: str = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    groq_tts_voice: str = os.getenv("GROQ_TTS_VOICE", "autumn")
    default_stt_provider: str = os.getenv("DEFAULT_STT_PROVIDER", "local_whisper")
    default_tts_provider: str = os.getenv("DEFAULT_TTS_PROVIDER", "local_pyttsx3")

    whisper_model_size: str = os.getenv("WHISPER_MODEL_SIZE", "small")
    whisper_device: str = os.getenv("WHISPER_DEVICE", "cpu")
    whisper_compute_type: str = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
    whisper_cpu_threads: int = int(os.getenv("WHISPER_CPU_THREADS", "0"))
    whisper_num_workers: int = int(os.getenv("WHISPER_NUM_WORKERS", "1"))
    whisper_beam_size: int = int(os.getenv("WHISPER_BEAM_SIZE", "5"))
    tts_rate: int = int(os.getenv("TTS_RATE", "175"))

    elevenlabs_api_key: str = os.getenv("ELEVENLABS_API_KEY", "")
    elevenlabs_voice_id: str = os.getenv("ELEVENLABS_VOICE_ID", "21m00Tcm4TlvDq8ikWAM")

    app_env: str = os.getenv("APP_ENV", "development").strip().lower()
    cors_origins: list[str] = None

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    def __post_init__(self):
        raw = os.getenv("CORS_ORIGINS", "http://localhost:5173")
        origins = [origin.strip() for origin in raw.split(",") if origin.strip()]
        if "*" in origins:
            raise ValueError("CORS_ORIGINS must not contain '*' when credentials are enabled.")
        self.cors_origins = origins


settings = Settings()
