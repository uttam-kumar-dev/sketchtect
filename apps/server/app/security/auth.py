"""
Lightweight account authentication helpers (email + password, no email verification).
- Passwords hashed with salted stdlib scrypt and verified with hmac.compare_digest.
- Session tokens are random 256-bit opaque strings; only their SHA-256 hash is stored in DB.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from typing import Optional

SESSION_COOKIE_NAME = "sketchtect_session"
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Precomputed dummy scrypt hash used to equalize login timing when email is unknown.
_DUMMY_PASSWORD_HASH = f"scrypt${'00' * 16}${'00' * 32}"


def normalize_and_validate_email(raw_email: str) -> str:
    email = (raw_email or "").strip().lower()
    if not email or len(email) > 190 or not _EMAIL_RE.match(email):
        raise ValueError("Please enter a valid email address.")
    return email


def validate_password(raw_password: str) -> str:
    password = raw_password or ""
    if len(password) < 6:
        raise ValueError("Password must be at least 6 characters.")
    if len(password) > 128:
        raise ValueError("Password must be under 128 characters.")
    return password


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=bytes.fromhex(salt),
        n=16384,
        r=8,
        p=1,
        dklen=32,
    )
    return f"scrypt${salt}${derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, salt, expected_hex = stored_hash.split("$", 2)
        if algo != "scrypt":
            return False
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=bytes.fromhex(salt),
            n=16384,
            r=8,
            p=1,
            dklen=32,
        )
        return hmac.compare_digest(derived.hex(), expected_hex)
    except Exception:
        return False


def verify_dummy_password(password: str) -> None:
    verify_password(password or "invalid", _DUMMY_PASSWORD_HASH)


def generate_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def extract_bearer_token(auth_header: Optional[str]) -> Optional[str]:
    if not auth_header:
        return None
    parts = auth_header.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None
