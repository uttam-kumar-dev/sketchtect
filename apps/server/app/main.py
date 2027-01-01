from __future__ import annotations

import asyncio
import logging
import random
import sys
import time
import uuid
from contextlib import asynccontextmanager
from typing import Optional

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S",
    stream=sys.stdout,
)

from fastapi import FastAPI, File, HTTPException, Request, Response, UploadFile, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel

from app.config import settings
from app.database import close_db, init_db
from app.gateway.ws import handle_session_socket
from app.models.base_provider import API_LIMIT_MESSAGE, ApiRateLimitError, GenerateOptions, ModelMessage
from app.models.registry import ProviderRegistry
from app.orchestrator.orchestrator import Orchestrator
from app.report.export import report_to_markdown
from app.report.generator import ReportStore
from app.repositories import session_repository as repo
from app.schemas.candidate_profile import CandidateProfile
from app.security import check_profile, check_text
from app.security.auth import (
    SESSION_COOKIE_NAME,
    extract_bearer_token,
    generate_session_token,
    hash_password,
    hash_token,
    normalize_and_validate_email,
    validate_password,
    verify_dummy_password,
    verify_password,
)
from app.security.key_vault import (
    decrypt_api_key,
    encrypt_api_key,
    mask_api_key,
    validate_groq_api_key,
    verify_encryption_config,
)
from app.security.rate_limit import rate_limiter
from app.security.resume_parser import (
    ResumeSecurityError,
    ResumeValidationError,
    parse_resume_to_profile,
)
from app.voice.registry import VoiceRegistry

_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60  # 30 days
_PRIVATE_PATH_PREFIXES = ("/auth/", "/profile", "/settings/", "/sessions", "/history/", "/questions/", "/resume/")


@asynccontextmanager
async def lifespan(app: FastAPI):
    verify_encryption_config()
    await init_db()
    try:
        await repo.purge_expired_auth_tokens(time.time())
    except Exception:
        pass
    yield
    await close_db()


app = FastAPI(
    title="Sketchtect server",
    version="0.1.0",
    lifespan=lifespan,
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None if settings.is_production else "/redoc",
    openapi_url=None if settings.is_production else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), geolocation=(), microphone=(self)"
    if settings.is_production:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if any(request.url.path.startswith(prefix) for prefix in _PRIVATE_PATH_PREFIXES):
        response.headers["Cache-Control"] = "no-store"
    return response


registry = ProviderRegistry(settings)
voice_registry = VoiceRegistry(settings)
orchestrator = Orchestrator(registry)
report_store = ReportStore()


# --- Request / Response models -------------------------------------------

class StartSessionRequest(BaseModel):
    question_prompt: str
    provider_id: str | None = None
    candidate_profile: Optional[CandidateProfile] = None


class StartSessionResponse(BaseModel):
    session_id: str
    phase: str
    provider_id: str


class GenerateQuestionRequest(BaseModel):
    target_role: str
    years_of_experience: int
    current_tech_stack: list[str] = []
    difficulty_hint: str | None = None
    target_company_tier: str | None = None
    areas_of_strength: list[str] = []
    areas_to_improve: list[str] = []
    exclude_questions: list[str] = []


class GenerateQuestionResponse(BaseModel):
    question: str
    saved_id: int | None = None
    domain_focus: str | None = None


class SaveApiKeyRequest(BaseModel):
    api_key: str


class RegisterRequest(BaseModel):
    email: str
    password: str
    full_name: str | None = None
    candidate_profile: Optional[CandidateProfile] = None


class LoginRequest(BaseModel):
    email: str
    password: str


class UpdateProfileRequest(BaseModel):
    full_name: str | None = None
    candidate_profile: CandidateProfile


# --- Auth, ownership & rate-limit helpers --------------------------------

def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "unknown")[:64]


def _enforce_rate_limit(bucket_key: str, limit: int, window_seconds: int) -> None:
    decision = rate_limiter.check(bucket_key, limit=limit, window_seconds=window_seconds)
    if not decision.allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please wait before trying again.",
            headers={"Retry-After": str(decision.retry_after_seconds)},
        )


def _serialize_user(row: dict) -> dict:
    return {
        "id": row["id"],
        "email": row["email"],
        "full_name": row.get("full_name"),
        "profile": row.get("candidate_profile"),
    }


def _extract_request_token(request: Request) -> str | None:
    cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_token:
        return cookie_token.strip() or None
    return extract_bearer_token(request.headers.get("authorization"))


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=_TOKEN_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.is_production,
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=settings.is_production,
        path="/",
    )


async def _get_authenticated_user(request: Request) -> dict | None:
    token = _extract_request_token(request)
    if not token:
        return None
    return await repo.get_user_by_token_hash(hash_token(token), time.time())


async def _require_user(request: Request) -> dict:
    user = await _get_authenticated_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication required. Please sign in.")
    return user


def _owner_id_for_user(user: dict) -> str:
    return f"user_{user['id']}"


async def _resolve_user_groq_key(owner_id: str) -> str | None:
    row = await repo.get_user_api_key(owner_id, "groq")
    if not row:
        return None
    return decrypt_api_key(row["encrypted_key"])


# --- Account Auth & Persisted Profile endpoints --------------------------

@app.post("/auth/register")
async def register_account(body: RegisterRequest, request: Request, response: Response):
    _enforce_rate_limit(f"register:{_client_ip(request)}", limit=10, window_seconds=900)
    try:
        email = normalize_and_validate_email(body.email)
        password = validate_password(body.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    full_name = (body.full_name or "").strip()[:120] or None
    if full_name:
        name_guard = check_text(full_name, field_name="account.full_name", max_len=120)
        if name_guard.blocked:
            raise HTTPException(status_code=400, detail=name_guard.message)

    profile_dict = None
    if body.candidate_profile is not None:
        prof_guard = check_profile(body.candidate_profile)
        if prof_guard.blocked:
            raise HTTPException(status_code=400, detail=prof_guard.message)
        profile_dict = body.candidate_profile.model_dump()

    existing = await repo.get_user_by_email(email)
    if existing is not None:
        raise HTTPException(status_code=409, detail="An account with this email already exists. Please sign in.")

    now = time.time()
    user_id = str(uuid.uuid4())
    pw_hash = hash_password(password)
    await repo.create_user(user_id, email, full_name, pw_hash, profile_dict, now)

    token = generate_session_token()
    await repo.create_auth_token(hash_token(token), user_id, now, now + _TOKEN_TTL_SECONDS)
    _set_session_cookie(response, token)

    return {
        "user": {
            "id": user_id,
            "email": email,
            "full_name": full_name,
            "profile": profile_dict,
        },
    }


@app.post("/auth/login")
async def login_account(body: LoginRequest, request: Request, response: Response):
    _enforce_rate_limit(f"login:{_client_ip(request)}", limit=15, window_seconds=900)
    try:
        email = normalize_and_validate_email(body.email)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    user = await repo.get_user_by_email(email)
    if user is None:
        verify_dummy_password(body.password or "")
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    if not verify_password(body.password or "", user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    now = time.time()
    token = generate_session_token()
    await repo.create_auth_token(hash_token(token), user["id"], now, now + _TOKEN_TTL_SECONDS)
    _set_session_cookie(response, token)

    return {"user": _serialize_user(user)}


@app.post("/auth/logout")
async def logout_account(request: Request, response: Response):
    token = _extract_request_token(request)
    if token:
        await repo.delete_auth_token(hash_token(token))
    _clear_session_cookie(response)
    return {"logged_out": True}


@app.get("/auth/me")
async def get_me(request: Request):
    user = await _require_user(request)
    return {"user": _serialize_user(user)}


@app.put("/profile")
async def save_account_profile(body: UpdateProfileRequest, request: Request):
    user = await _require_user(request)
    prof_guard = check_profile(body.candidate_profile)
    if prof_guard.blocked:
        raise HTTPException(status_code=400, detail=prof_guard.message)

    full_name = None
    if body.full_name is not None:
        full_name = body.full_name.strip()[:120] or None
        if full_name:
            name_guard = check_text(full_name, field_name="account.full_name", max_len=120)
            if name_guard.blocked:
                raise HTTPException(status_code=400, detail=name_guard.message)

    profile_dict = body.candidate_profile.model_dump()
    await repo.update_user_profile(user["id"], profile_dict, time.time(), full_name=full_name)
    updated = await repo.get_user_by_id(user["id"])
    return {"user": _serialize_user(updated)}


# --- User API Key (BYOK) endpoints (strictly authenticated) --------------

@app.get("/settings/api-key")
async def get_api_key_status(request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    row = await repo.get_user_api_key(owner_id, "groq")
    system_configured = bool(settings.groq_api_key)
    if row:
        return {
            "has_user_key": True,
            "key_hint": row["key_hint"],
            "updated_at": row["updated_at"],
            "system_key_configured": system_configured,
            "active_source": "user",
        }
    return {
        "has_user_key": False,
        "key_hint": None,
        "updated_at": None,
        "system_key_configured": system_configured,
        "active_source": "system" if system_configured else "none",
    }


@app.put("/settings/api-key")
async def save_user_api_key(body: SaveApiKeyRequest, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    _enforce_rate_limit(f"apikey:{owner_id}", limit=15, window_seconds=3600)
    try:
        clean_key = validate_groq_api_key(body.api_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    encrypted = encrypt_api_key(clean_key)
    hint = mask_api_key(clean_key)
    now = time.time()
    await repo.upsert_user_api_key(owner_id, "groq", encrypted, hint, now)
    return {
        "has_user_key": True,
        "key_hint": hint,
        "updated_at": now,
        "system_key_configured": bool(settings.groq_api_key),
        "active_source": "user",
    }


@app.delete("/settings/api-key")
async def remove_user_api_key(request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    _enforce_rate_limit(f"apikey:{owner_id}", limit=15, window_seconds=3600)
    deleted = await repo.delete_user_api_key(owner_id, "groq")
    system_configured = bool(settings.groq_api_key)
    return {
        "deleted": deleted,
        "has_user_key": False,
        "key_hint": None,
        "system_key_configured": system_configured,
        "active_source": "system" if system_configured else "none",
    }


# --- Health & provider endpoints -----------------------------------------

@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/providers")
async def list_providers(request: Request):
    user = await _get_authenticated_user(request)
    user_key = await _resolve_user_groq_key(_owner_id_for_user(user)) if user else None
    providers = list(registry.list_available())
    has_groq = any(p.id == "groq" for p in providers)
    if user_key and not has_groq:
        providers.append(registry.get("groq", groq_api_key=user_key))
    availability = await asyncio.gather(*(provider.health_check() for provider in providers))
    return [
        {
            "id": provider.id,
            "display_name": provider.display_name,
            "is_local": provider.is_local,
            "is_available": True if (provider.id == "groq" and user_key) else is_available,
        }
        for provider, is_available in zip(providers, availability)
    ]


@app.get("/voice/providers")
async def list_voice_providers():
    return {
        "stt": [{"id": p.id, "display_name": p.display_name, "is_local": p.is_local} for p in voice_registry.list_stt()],
        "tts": [{"id": p.id, "display_name": p.display_name, "is_local": p.is_local} for p in voice_registry.list_tts()],
    }


@app.get("/voice/health")
async def voice_health():
    stt = voice_registry.list_stt()
    tts = voice_registry.list_tts()
    stt_status, tts_status = await asyncio.gather(
        asyncio.gather(*(provider.health_check() for provider in stt)),
        asyncio.gather(*(provider.health_check() for provider in tts)),
    )
    return {
        "stt": [{"id": provider.id, "healthy": healthy} for provider, healthy in zip(stt, stt_status)],
        "tts": [{"id": provider.id, "healthy": healthy} for provider, healthy in zip(tts, tts_status)],
    }


# --- Session endpoints (authenticated & owner-isolated) ------------------

@app.post("/sessions", response_model=StartSessionResponse)
async def start_session(body: StartSessionRequest, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    _enforce_rate_limit(f"session_create:{owner_id}", limit=20, window_seconds=3600)

    guard = check_text(body.question_prompt, field_name="session.question_prompt", max_len=2000)
    if guard.blocked:
        raise HTTPException(status_code=400, detail=guard.message)
    profile_guard = check_profile(body.candidate_profile)
    if profile_guard.blocked:
        raise HTTPException(status_code=400, detail=profile_guard.message)

    user_key = await _resolve_user_groq_key(owner_id)
    session = await orchestrator.start_session(
        body.question_prompt,
        body.provider_id,
        candidate_profile=body.candidate_profile,
        owner_id=owner_id,
    )
    provider = registry.get(session.provider_id, groq_api_key=user_key)
    return StartSessionResponse(
        session_id=session.session_id,
        phase=session.state_machine.phase.value,
        provider_id=provider.id,
    )


@app.post("/sessions/{session_id}/resume")
async def resume_session(session_id: str, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    try:
        _, payload = await orchestrator.resume_session(session_id, owner_id=owner_id)
        return payload
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Session not found.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.websocket("/ws/sessions/{session_id}")
async def session_socket(websocket: WebSocket, session_id: str):
    await handle_session_socket(websocket, session_id, orchestrator, voice_registry, report_store)


# --- Report endpoints (authenticated & owner-isolated) -------------------

@app.get("/sessions/{session_id}/report")
async def get_report(session_id: str, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)

    session = orchestrator.sessions.get(session_id)
    if session is not None:
        if session.owner_id != owner_id:
            raise HTTPException(status_code=404, detail="Unknown session id")
        if session.ended_at is None:
            raise HTTPException(status_code=409, detail="Session has not ended yet")
        user_key = await _resolve_user_groq_key(owner_id)
        return await report_store.get_or_generate(session, registry, groq_api_key=user_key)

    report = await repo.get_report(session_id, owner_id=owner_id)
    if report is None:
        detail = await repo.get_session_with_messages(session_id, owner_id=owner_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="Unknown session id")
        raise HTTPException(status_code=409, detail="Report is not ready yet")
    return report


@app.get("/sessions/{session_id}/report/export")
async def export_report(session_id: str, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)

    session = orchestrator.sessions.get(session_id)
    if session is not None:
        if session.owner_id != owner_id:
            raise HTTPException(status_code=404, detail="Completed session not found")
        if session.ended_at is None:
            raise HTTPException(status_code=409, detail="Session has not ended yet")
        user_key = await _resolve_user_groq_key(owner_id)
        report = await report_store.get_or_generate(session, registry, groq_api_key=user_key)
        question_prompt = session.question_prompt
    else:
        detail = await repo.get_session_with_messages(session_id, owner_id=owner_id)
        report = await repo.get_report(session_id, owner_id=owner_id)
        if detail is None or report is None:
            raise HTTPException(status_code=404, detail="Completed session not found")
        question_prompt = detail["question_prompt"]
    markdown = report_to_markdown(report, question_prompt)
    return PlainTextResponse(
        content=markdown,
        media_type="text/markdown",
        headers={"Content-Disposition": f'attachment; filename="sketchtect-report-{session_id[:8]}.md"'},
    )


# --- History endpoints (authenticated & owner-isolated) ------------------

@app.get("/history/sessions")
async def list_sessions(request: Request, limit: int = 20, offset: int = 0):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    sessions = await repo.list_sessions(limit=limit, offset=offset, owner_id=owner_id)
    total = await repo.get_session_count(owner_id=owner_id)
    return {"sessions": sessions, "total": total, "limit": max(1, min(100, limit)), "offset": max(0, offset)}


@app.get("/history/sessions/{session_id}")
async def get_session_detail(session_id: str, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    result = await repo.get_session_with_messages(session_id, owner_id=owner_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Session not found")
    result.pop("owner_id", None)
    result["report"] = await repo.get_report(session_id, owner_id=owner_id)
    result["diagram"] = await repo.get_latest_diagram_snapshot(session_id)
    result["code_submissions"] = await repo.get_code_submissions(session_id)
    return result


@app.delete("/history/sessions/{session_id}")
async def delete_session(session_id: str, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    deleted = await repo.delete_session(session_id, owner_id=owner_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Session not found")
    mem_session = orchestrator.sessions.get(session_id)
    if mem_session is not None and mem_session.owner_id == owner_id:
        orchestrator.sessions.pop(session_id, None)
    return {"deleted": True}


# --- Resume parsing & question generation (authenticated & rate-limited) -

DOMAIN_ANGLES: tuple[str, ...] = (
    "high-throughput event ingestion and stream processing",
    "multi-region read/write replication and conflict resolution",
    "real-time presence, fanout, and delivery guarantees",
    "financial ledger, idempotency, and auditability",
    "distributed job scheduling and workflow orchestration",
    "full-text search indexing and ranking at scale",
    "media upload, transcoding, and global CDN delivery",
    "multi-tenant API gateway, metering, and quota enforcement",
    "geospatial indexing, matching, and live dispatch",
    "observability, metrics aggregation, and alerting pipeline",
    "collaborative document editing and synchronization",
    "inventory reservation, flash-sale concurrency, and consistency",
    "feature flagging, experimentation, and progressive rollouts",
    "webhook delivery engine with retries and dead-letter handling",
)

QUESTION_GEN_PROMPT = """\
You are an enterprise interview architect generating a unique system design \
interview problem for a candidate with the following profile:
- Target role: {role}
- Years of experience: {yoe}
- Tech stack: {tech_stack}
{difficulty_line}
{company_line}
{focus_line}
- Suggested domain angle: {domain_angle}
{avoid_block}

Generate ONE original, realistic, specific system design interview question. \
Requirements:
1. Calibrate complexity accurately to the candidate's experience level and role.
2. MUST be meaningfully different from every problem listed in the avoid list above. Do NOT default to a generic URL shortener.
3. Include concrete scale constraints or latency/availability targets.
4. Keep it concise (1 short paragraph, 60-140 words), open-ended enough for clarifying questions.
5. Respond with ONLY the question text. No quotes, no markdown, no prefixes."""


@app.post("/resume/parse")
async def parse_resume(request: Request, file: UploadFile = File(...)):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    _enforce_rate_limit(f"resume:{owner_id}", limit=10, window_seconds=3600)

    raw_bytes = await file.read()
    user_key = await _resolve_user_groq_key(owner_id)
    provider = registry.get(groq_api_key=user_key)
    try:
        parsed = await parse_resume_to_profile(file.filename or "resume.txt", raw_bytes, provider)
        return {
            "profile": parsed.profile.model_dump(),
            "filename": parsed.filename,
            "word_count": parsed.word_count,
            "summary": parsed.extracted_summary,
        }
    except ResumeSecurityError as exc:
        return JSONResponse(
            status_code=400,
            content={"detail": exc.message, "code": exc.code},
        )
    except ResumeValidationError as exc:
        return JSONResponse(
            status_code=400,
            content={"detail": exc.message, "code": exc.code},
        )
    except ApiRateLimitError as exc:
        return JSONResponse(
            status_code=429,
            content={"detail": exc.message or API_LIMIT_MESSAGE, "code": "rate_limit"},
        )


@app.post("/questions/generate", response_model=GenerateQuestionResponse)
async def generate_question(body: GenerateQuestionRequest, request: Request):
    user = await _require_user(request)
    owner_id = _owner_id_for_user(user)
    _enforce_rate_limit(f"qgen:{owner_id}", limit=30, window_seconds=3600)

    for fname, val in (
        ("question_gen.target_role", body.target_role),
        ("question_gen.difficulty_hint", body.difficulty_hint or ""),
        ("question_gen.target_company_tier", body.target_company_tier or ""),
    ):
        if val:
            guard = check_text(val, field_name=fname, max_len=200)
            if guard.blocked:
                raise HTTPException(status_code=400, detail=guard.message)
    for list_name, values in (
        ("tech_stack", body.current_tech_stack),
        ("areas_of_strength", body.areas_of_strength),
        ("areas_to_improve", body.areas_to_improve),
    ):
        for idx, item in enumerate(values):
            guard = check_text(item, field_name=f"question_gen.{list_name}[{idx}]", max_len=100)
            if guard.blocked:
                raise HTTPException(status_code=400, detail=guard.message)

    recent_texts: list[str] = []
    for q in body.exclude_questions[:10]:
        if q and q.strip():
            recent_texts.append(q.strip()[:220])
    try:
        db_recent = await repo.list_questions(limit=12)
        for row in db_recent:
            qt = str(row.get("question_text", "")).strip()
            if qt:
                recent_texts.append(qt[:220])
    except Exception:
        pass

    dedup_recent: list[str] = []
    seen_q: set[str] = set()
    for txt in recent_texts:
        key = txt.lower()[:80]
        if key not in seen_q:
            seen_q.add(key)
            dedup_recent.append(txt)
        if len(dedup_recent) >= 10:
            break

    avoid_block = ""
    if dedup_recent:
        bullets = "\n".join(f"  - {q}" for q in dedup_recent)
        avoid_block = f"- Avoid repeating or closely resembling these recent questions:\n{bullets}"

    difficulty_line = f"- Difficulty level: {body.difficulty_hint}" if body.difficulty_hint else ""
    company_line = f"- Target company bar: {body.target_company_tier}" if body.target_company_tier else ""
    focus_parts: list[str] = []
    if body.areas_of_strength:
        focus_parts.append(f"strengths: {', '.join(body.areas_of_strength[:5])}")
    if body.areas_to_improve:
        focus_parts.append(f"growth areas: {', '.join(body.areas_to_improve[:3])}")
    focus_line = f"- Candidate focus ({'; '.join(focus_parts)})" if focus_parts else ""

    domain_angle = random.choice(DOMAIN_ANGLES)
    prompt = QUESTION_GEN_PROMPT.format(
        role=body.target_role,
        yoe=body.years_of_experience,
        tech_stack=", ".join(body.current_tech_stack) if body.current_tech_stack else "general distributed systems",
        difficulty_line=difficulty_line,
        company_line=company_line,
        focus_line=focus_line,
        domain_angle=domain_angle,
        avoid_block=avoid_block,
    )
    user_key = await _resolve_user_groq_key(owner_id)
    provider = registry.get(groq_api_key=user_key)
    options = GenerateOptions(
        messages=[ModelMessage(role="system", content=prompt)],
        temperature=0.9,
        max_tokens=1200,
    )
    question_text = ""
    for attempt in range(2):
        try:
            result = await provider.generate(options)
        except ApiRateLimitError as exc:
            raise HTTPException(status_code=429, detail=exc.message or API_LIMIT_MESSAGE) from exc
        if result.degraded:
            if attempt == 1:
                raise HTTPException(status_code=503, detail="Unable to fetch an interview question right now. Please retry.")
            continue
        question_text = result.text.strip().strip('"').strip("'")
        if question_text:
            break

    if not question_text:
        raise HTTPException(status_code=503, detail="Received an empty interview question. Please click Assign different problem to retry.")

    saved_id = None
    try:
        saved_id = await repo.save_question(
            question_text=question_text,
            target_role=body.target_role,
            difficulty_level=body.difficulty_hint,
            tags=body.current_tech_stack[:5] if body.current_tech_stack else None,
        )
    except Exception:
        pass

    return GenerateQuestionResponse(question=question_text, saved_id=saved_id, domain_focus=domain_angle)


@app.get("/questions/bank")
async def list_questions(request: Request, target_role: str | None = None, limit: int = 20):
    await _require_user(request)
    safe_limit = max(1, min(100, int(limit)))
    questions = await repo.list_questions(target_role=target_role, limit=safe_limit)
    return {"questions": questions}
