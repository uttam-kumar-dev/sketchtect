from __future__ import annotations

import asyncio
import logging
import sys
from contextlib import asynccontextmanager

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S",
    stream=sys.stdout,
)

from fastapi import FastAPI, HTTPException, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel
from typing import Optional

from app.config import settings
from app.database import init_db, close_db
from app.gateway.ws import handle_session_socket
from app.models.base_provider import GenerateOptions, ModelMessage
from app.models.registry import ProviderRegistry
from app.orchestrator.orchestrator import Orchestrator
from app.report.export import report_to_markdown
from app.report.generator import ReportStore
from app.repositories import session_repository as repo
from app.schemas.candidate_profile import CandidateProfile
from app.voice.registry import VoiceRegistry


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    yield
    await close_db()


app = FastAPI(title="Sketchtect server", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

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


class GenerateQuestionResponse(BaseModel):
    question: str
    saved_id: int | None = None


# --- Health & provider endpoints -----------------------------------------

@app.get("/health")
async def health():
    provider_status = {p.id: await p.health_check() for p in registry.list_available()}
    return {"status": "ok", "providers": provider_status}


@app.get("/providers")
async def list_providers():
    providers = registry.list_available()
    availability = await asyncio.gather(*(provider.health_check() for provider in providers))
    return [
        {
            "id": provider.id,
            "display_name": provider.display_name,
            "is_local": provider.is_local,
            "is_available": is_available,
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
    """Reports whether the registered voice engines can initialize."""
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


# --- Session endpoints ---------------------------------------------------

@app.post("/sessions", response_model=StartSessionResponse)
async def start_session(body: StartSessionRequest):
    session = await orchestrator.start_session(
        body.question_prompt,
        body.provider_id,
        candidate_profile=body.candidate_profile,
    )
    provider = registry.get(session.provider_id)
    return StartSessionResponse(session_id=session.session_id, phase=session.state_machine.phase.value, provider_id=provider.id)


@app.websocket("/ws/sessions/{session_id}")
async def session_socket(websocket: WebSocket, session_id: str):
    await handle_session_socket(websocket, session_id, orchestrator, voice_registry, report_store)


# --- Report endpoints ----------------------------------------------------

def _get_ended_session(session_id: str):
    session = orchestrator.sessions.get(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Unknown session id")
    if session.ended_at is None:
        raise HTTPException(status_code=409, detail="Session has not ended yet")
    return session


@app.get("/sessions/{session_id}/report")
async def get_report(session_id: str):
    session = orchestrator.sessions.get(session_id)
    if session is not None:
        if session.ended_at is None:
            raise HTTPException(status_code=409, detail="Session has not ended yet")
        return await report_store.get_or_generate(session, registry)
    report = await repo.get_report(session_id)
    if report is None:
        detail = await repo.get_session_with_messages(session_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="Unknown session id")
        raise HTTPException(status_code=409, detail="Report is not ready yet")
    return report


@app.get("/sessions/{session_id}/report/export")
async def export_report(session_id: str):
    session = orchestrator.sessions.get(session_id)
    if session is not None:
        if session.ended_at is None:
            raise HTTPException(status_code=409, detail="Session has not ended yet")
        report = await report_store.get_or_generate(session, registry)
        question_prompt = session.question_prompt
    else:
        detail = await repo.get_session_with_messages(session_id)
        report = await repo.get_report(session_id)
        if detail is None or report is None:
            raise HTTPException(status_code=404, detail="Completed session not found")
        question_prompt = detail["question_prompt"]
    markdown = report_to_markdown(report, question_prompt)
    return PlainTextResponse(
        content=markdown,
        media_type="text/markdown",
        headers={"Content-Disposition": f'attachment; filename="sketchtect-report-{session_id[:8]}.md"'},
    )


# --- History endpoints (Phase 3) -----------------------------------------

@app.get("/history/sessions")
async def list_sessions(limit: int = 20, offset: int = 0):
    sessions = await repo.list_sessions(limit=limit, offset=offset)
    total = await repo.get_session_count()
    return {"sessions": sessions, "total": total, "limit": limit, "offset": offset}


@app.get("/history/sessions/{session_id}")
async def get_session_detail(session_id: str):
    result = await repo.get_session_with_messages(session_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Session not found")
    # Attach report if available
    report_data = await repo.get_report(session_id)
    result["report"] = report_data
    result["diagram"] = await repo.get_latest_diagram_snapshot(session_id)
    result["code_submissions"] = await repo.get_code_submissions(session_id)
    return result


@app.delete("/history/sessions/{session_id}")
async def delete_session(session_id: str):
    deleted = await repo.delete_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"deleted": True}


# --- Question generation (Phase 2 remaining) -----------------------------

QUESTION_GEN_PROMPT = """\
You are generating a system design interview question for a candidate with \
the following profile:
- Target role: {role}
- Years of experience: {yoe}
- Tech stack: {tech_stack}
{difficulty_line}

Generate ONE clear, specific system design interview question. The question \
should be:
1. Appropriate for the candidate's experience level
2. Relevant to their target role when possible
3. Include a specific scale constraint or performance requirement
4. Be a single paragraph, concise but complete
5. Keep it short, the user ask the clarify question if required
6. Keep the question under 400 words.

Respond with ONLY the question text, nothing else. No quotes, no prefixes, \
no explanation."""


@app.post("/questions/generate", response_model=GenerateQuestionResponse)
async def generate_question(body: GenerateQuestionRequest):
    difficulty_line = (
        f"- Difficulty hint: {body.difficulty_hint}" if body.difficulty_hint else ""
    )
    prompt = QUESTION_GEN_PROMPT.format(
        role=body.target_role,
        yoe=body.years_of_experience,
        tech_stack=", ".join(body.current_tech_stack) if body.current_tech_stack else "not specified",
        difficulty_line=difficulty_line,
    )
    provider = registry.get()
    options = GenerateOptions(
        messages=[ModelMessage(role="system", content=prompt)],
        temperature=0.8,
        max_tokens=500,
    )
    result = await provider.generate(options)
    question_text = result.text.strip().strip('"').strip("'")

    # Save to question bank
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

    return GenerateQuestionResponse(question=question_text, saved_id=saved_id)


@app.get("/questions/bank")
async def list_questions(target_role: str | None = None, limit: int = 20):
    questions = await repo.list_questions(target_role=target_role, limit=limit)
    return {"questions": questions}
