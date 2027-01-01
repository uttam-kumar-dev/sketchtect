"""
Authenticated symmetric encryption (Fernet: AES-128-CBC + HMAC-SHA256)
for storing user-provided API keys securely in the database.

Key loading order:
1. API_KEY_ENCRYPTION_SECRET environment variable (recommended in production)
2. Local gitignored file apps/server/.encryption_key (auto-generated once so
   encrypted keys survive restarts in local development without hardcoded secrets)
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

_KEY_FILE = Path(__file__).resolve().parents[2] / ".encryption_key"
_OWNER_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{8,64}$")
_fernet: Optional[Fernet] = None


def _load_fernet() -> Fernet:
    global _fernet
    if _fernet is not None:
        return _fernet

    is_prod = os.getenv("APP_ENV", "development").strip().lower() == "production"
    env_secret = os.getenv("API_KEY_ENCRYPTION_SECRET", "").strip()
    if env_secret:
        if is_prod and len(env_secret) < 32:
            raise RuntimeError(
                "API_KEY_ENCRYPTION_SECRET must be at least 32 characters in production."
            )
        digest = hashlib.sha256(env_secret.encode("utf-8")).digest()
        key = base64.urlsafe_b64encode(digest)
        _fernet = Fernet(key)
        return _fernet

    if is_prod:
        raise RuntimeError(
            "API_KEY_ENCRYPTION_SECRET environment variable is required when APP_ENV=production."
        )

    if _KEY_FILE.exists():
        raw = _KEY_FILE.read_bytes().strip()
        _fernet = Fernet(raw)
        return _fernet

    key = Fernet.generate_key()
    _KEY_FILE.write_bytes(key)
    try:
        os.chmod(_KEY_FILE, 0o600)
    except OSError:
        pass
    _fernet = Fernet(key)
    return _fernet


def verify_encryption_config() -> None:
    """Fail fast at startup if production encryption configuration is invalid."""
    _load_fernet()


def sanitize_owner_id(raw_id: Optional[str]) -> str:
    if not raw_id:
        return "default"
    candidate = raw_id.strip()
    if _OWNER_ID_RE.match(candidate):
        return candidate
    return "default"


def validate_groq_api_key(raw_key: str) -> str:
    key = (raw_key or "").strip()
    if not key:
        raise ValueError("Please enter a Groq API key.")
    if any(ch.isspace() for ch in key):
        raise ValueError("API key must not contain spaces or newlines.")
    if len(key) < 20 or len(key) > 200:
        raise ValueError("API key length looks invalid.")
    if not key.startswith("gsk_"):
        raise ValueError("Groq API keys must start with 'gsk_'.")
    return key


def mask_api_key(plaintext: str) -> str:
    key = (plaintext or "").strip()
    if len(key) <= 10:
        return "••••"
    return f"{key[:4]}••••••••{key[-4:]}"


def encrypt_api_key(plaintext: str) -> str:
    token = _load_fernet().encrypt(plaintext.encode("utf-8"))
    return token.decode("utf-8")


def decrypt_api_key(ciphertext: str) -> Optional[str]:
    if not ciphertext:
        return None
    try:
        raw = _load_fernet().decrypt(ciphertext.encode("utf-8"))
        return raw.decode("utf-8")
    except (InvalidToken, ValueError):
        return None
