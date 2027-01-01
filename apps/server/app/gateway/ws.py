from __future__ import annotations

import asyncio
import json
import logging
import time

from fastapi import WebSocket, WebSocketDisconnect

from app.config import settings
from app.models.base_provider import API_LIMIT_MESSAGE, ApiRateLimitError, GenerateOptions
from app.orchestrator.orchestrator import Orchestrator
from app.report.generator import ReportStore
from app.repositories import session_repository as repo
from app.schemas.diagram import DiagramSnapshot
from app.schemas.session import MessageSource, parse_client_message
from app.security import (
    check_code_submission,
    check_diagram,
    check_profile,
    check_text,
)
from app.security.auth import SESSION_COOKIE_NAME, extract_bearer_token, hash_token
from app.security.output_verifier import (
    StreamingSanitizer,
    get_safe_redirect,
    pop_ready_sentences,
    strip_all_tags,
    verify_interviewer_reply,
)
from app.security.rate_limit import rate_limiter
from app.voice.registry import VoiceRegistry

logger = logging.getLogger("sketchtect.gateway")

MAX_VOICE_TURN_BYTES = 10 * 1024 * 1024  # ~5 min PCM16 mono @ 16kHz
MAX_AUDIO_FRAME_BYTES = 256 * 1024
MAX_TEXT_FRAME_BYTES = 64 * 1024


class _VoiceTurnBuffer:
    """Accumulates raw PCM16 audio bytes for one candidate turn with strict size cap."""

    def __init__(self):
        self.active = False
        self.sample_rate = 16000
        self.chunks: list[bytes] = []
        self.total_bytes = 0

    def start(self, sample_rate: int) -> None:
        self.active = True
        self.sample_rate = max(8000, min(48000, int(sample_rate)))
        self.chunks = []
        self.total_bytes = 0

    def append(self, data: bytes) -> bool:
        if not self.active:
            return True
        if len(data) > MAX_AUDIO_FRAME_BYTES or self.total_bytes + len(data) > MAX_VOICE_TURN_BYTES:
            self.finish()
            return False
        self.chunks.append(data)
        self.total_bytes += len(data)
        return True

    def finish(self) -> bytes:
        self.active = False
        audio = b"".join(self.chunks)
        self.chunks = []
        self.total_bytes = 0
        return audio


async def _authenticate_websocket(websocket: WebSocket) -> str | None:
    token = websocket.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        token = extract_bearer_token(websocket.headers.get("authorization"))
    if not token:
        return None
    user = await repo.get_user_by_token_hash(hash_token(token), time.time())
    if user is None:
        return None
    return f"user_{user['id']}"


def _is_allowed_origin(websocket: WebSocket) -> bool:
    origin = websocket.headers.get("origin")
    if not origin:
        # Allow non-browser API/CLI clients without an Origin header only outside strict browser CSWSH cases.
        return not settings.is_production
    return origin.rstrip("/") in {o.rstrip("/") for o in settings.cors_origins}


async def handle_session_socket(
    websocket: WebSocket,
    session_id: str,
    orchestrator: Orchestrator,
    voice_registry: VoiceRegistry,
    report_store: ReportStore,
) -> None:
    if not _is_allowed_origin(websocket):
        logger.warning(
            "WS rejected (origin) for session %s: origin=%r allowed=%r",
            session_id,
            websocket.headers.get("origin"),
            settings.cors_origins,
        )
        await websocket.close(code=1008)
        return

    owner_id = await _authenticate_websocket(websocket)
    if owner_id is None:
        logger.warning("WS rejected (unauthenticated) for session %s", session_id)
        await websocket.close(code=1008)
        return

    session_obj = orchestrator.sessions.get(session_id)
    if session_obj is None:
        try:
            session_obj, _ = await orchestrator.resume_session(session_id, owner_id=owner_id)
        except (LookupError, ValueError) as exc:
            logger.warning("WS rejected (session) for session %s: %s", session_id, exc)
            await websocket.close(code=1008)
            return
    elif session_obj.owner_id != owner_id:
        logger.warning("WS rejected (owner mismatch) for session %s", session_id)
        await websocket.close(code=1008)
        return

    await websocket.accept()

    voice_buffer = _VoiceTurnBuffer()
    # Speaker TTS state is independent of whether the candidate uses text or mic.
    speaker_enabled = False
    # The currently running reply/synthesis task, if any. Kept so a
    # barge-in "interrupt" message can cancel it cleanly rather than
    # letting two replies race each other.
    active_reply_task: asyncio.Task | None = None

    def is_speaker_enabled() -> bool:
        return speaker_enabled

    async def cancel_active_reply() -> None:
        nonlocal active_reply_task
        if active_reply_task is not None and not active_reply_task.done():
            active_reply_task.cancel()
            try:
                await active_reply_task
            except asyncio.CancelledError:
                pass
            await websocket.send_json({"type": "reply_interrupted"})
        active_reply_task = None

    # Introduction is deferred until the client sends session_ready so we
    # know whether to speak it. The client sends this immediately on open.

    try:
        while True:
            raw_frame = await websocket.receive()

            # Starlette returns a disconnect ASGI event from receive()
            # before it raises WebSocketDisconnect. If we ignore that
            # event and loop, the next receive() raises RuntimeError and
            # abandons any in-flight voice reply task.
            if raw_frame.get("type") == "websocket.disconnect":
                break

            if "bytes" in raw_frame and raw_frame["bytes"] is not None:
                # Raw microphone audio for the turn currently in progress.
                if not voice_buffer.append(raw_frame["bytes"]):
                    await websocket.send_json(
                        {"type": "error", "message": "Voice recording exceeded the maximum allowed length."}
                    )
                continue

            if "text" not in raw_frame or raw_frame["text"] is None:
                continue

            if len(raw_frame["text"]) > MAX_TEXT_FRAME_BYTES:
                await websocket.send_json({"type": "error", "message": "Message exceeds maximum allowed size."})
                continue

            decision = rate_limiter.check(f"ws:{owner_id}", limit=30, window_seconds=60)
            if not decision.allowed:
                await websocket.send_json(
                    {"type": "error", "message": "Too many messages sent. Please slow down briefly."}
                )
                continue

            try:
                raw = json.loads(raw_frame["text"])
                if not isinstance(raw, dict):
                    raise ValueError("Payload must be a JSON object")
                message = parse_client_message(raw)
            except (json.JSONDecodeError, ValueError) as exc:
                await websocket.send_json({"type": "error", "message": str(exc)})
                continue

            if message.type == "session_ready":
                speaker_enabled = message.voice
                session_state = orchestrator.sessions.get(session_id)
                has_transcript = bool(session_state and session_state.transcript)
                if not has_transcript and (active_reply_task is None or active_reply_task.done()):
                    active_reply_task = asyncio.create_task(
                        _stream_interviewer_reply(
                            websocket, orchestrator, session_id, voice_registry, is_speaker_enabled
                        )
                    )

            elif message.type == "set_speaker":
                speaker_enabled = message.enabled

            elif message.type == "interrupt":
                await cancel_active_reply()

            elif message.type == "chat_message":
                await cancel_active_reply()
                guard = check_text(message.text, field_name="chat_message")
                if guard.blocked:
                    orchestrator.record_candidate_message(session_id, message.text, MessageSource.candidate_typed)
                    active_reply_task = asyncio.create_task(
                        _send_funny_rejection(websocket, orchestrator, session_id, voice_registry, is_speaker_enabled, guard.message)
                    )
                    continue
                orchestrator.record_candidate_message(session_id, message.text, MessageSource.candidate_typed)
                active_reply_task = asyncio.create_task(
                    _stream_interviewer_reply(
                        websocket, orchestrator, session_id, voice_registry, is_speaker_enabled
                    )
                )

            elif message.type == "diagram_snapshot":
                snapshot = DiagramSnapshot.model_validate(json.loads(message.snapshot_json))
                guard = check_diagram(snapshot)
                if guard.blocked:
                    await cancel_active_reply()
                    active_reply_task = asyncio.create_task(
                        _send_funny_rejection(websocket, orchestrator, session_id, voice_registry, is_speaker_enabled, guard.message)
                    )
                    continue
                orchestrator.record_diagram_snapshot(session_id, snapshot)

            elif message.type == "voice_turn_start":
                # A voice_turn_start implies the candidate started talking,
                # which is itself a barge-in signal if a reply was still
                # in flight, so cancel defensively even if the client
                # forgot to send an explicit interrupt first.
                await cancel_active_reply()
                voice_buffer.start(message.sample_rate)
                logger.info("Voice turn started at %d Hz for session %s", message.sample_rate, session_id)

            elif message.type == "voice_turn_end":
                audio_bytes = voice_buffer.finish()
                user_groq_key = await orchestrator.get_user_groq_key(session_id)
                stt = voice_registry.get_stt(groq_api_key=user_groq_key)
                logger.info("Transcribing voice turn: %d bytes at %d Hz", len(audio_bytes), voice_buffer.sample_rate)
                try:
                    result = await stt.transcribe_final(audio_bytes, voice_buffer.sample_rate)
                except ApiRateLimitError as exc:
                    await websocket.send_json({"type": "error", "code": "rate_limit", "message": exc.message})
                    continue
                logger.info("Voice transcription completed: %d characters (degraded=%s)", len(result.text), result.degraded)

                if not result.text.strip():
                    await websocket.send_json(
                        {"type": "error", "message": "Speech could not be transcribed. Please check the server voice-model log and try again."}
                    )
                    continue

                await websocket.send_json({
                    "type": "voice_transcript_final",
                    "text": result.text,
                    "language": result.language,
                    "language_probability": result.language_probability,
                })
                guard = check_text(result.text, field_name="voice_transcript")
                if guard.blocked:
                    orchestrator.record_candidate_message(session_id, result.text, MessageSource.candidate_voice)
                    active_reply_task = asyncio.create_task(
                        _send_funny_rejection(websocket, orchestrator, session_id, voice_registry, is_speaker_enabled, guard.message)
                    )
                    continue
                orchestrator.record_candidate_message(session_id, result.text, MessageSource.candidate_voice)
                active_reply_task = asyncio.create_task(
                    _stream_interviewer_reply(
                        websocket, orchestrator, session_id, voice_registry, is_speaker_enabled
                    )
                )

            elif message.type == "code_submission":
                await cancel_active_reply()
                guard = check_code_submission(message.language, message.code)
                if guard.blocked:
                    active_reply_task = asyncio.create_task(
                        _send_funny_rejection(websocket, orchestrator, session_id, voice_registry, is_speaker_enabled, guard.message)
                    )
                    continue
                try:
                    await orchestrator.record_code_submission(session_id, message.language, message.code)
                except ValueError as exc:
                    await websocket.send_json({"type": "error", "message": str(exc)})
                    continue
                active_reply_task = asyncio.create_task(
                    _stream_interviewer_reply(
                        websocket, orchestrator, session_id, voice_registry, is_speaker_enabled
                    )
                )

            elif message.type == "candidate_profile":
                guard = check_profile(message.profile)
                if guard.blocked:
                    await cancel_active_reply()
                    active_reply_task = asyncio.create_task(
                        _send_funny_rejection(websocket, orchestrator, session_id, voice_registry, is_speaker_enabled, guard.message)
                    )
                    continue
                await orchestrator.update_candidate_profile(session_id, message.profile)

            elif message.type == "end_session":
                await cancel_active_reply()
                session = orchestrator.end_session(session_id)
                user_groq_key = await orchestrator.get_user_groq_key(session_id)
                asyncio.create_task(
                    report_store.get_or_generate(session, orchestrator.registry, groq_api_key=user_groq_key)
                )
                await websocket.send_json({"type": "report_ready", "report_id": session_id})
                # We intentionally do not break here. If the server closes the socket immediately 
                # after sending, the browser's TCP stack may drop the final frame before 
                # JavaScript can read it. Let the client close the connection instead.

    except WebSocketDisconnect:
        logger.info("Client disconnected from session %s", session_id)
    finally:
        if active_reply_task is not None and not active_reply_task.done():
            active_reply_task.cancel()


async def _speak_text(
    websocket: WebSocket,
    orchestrator: Orchestrator,
    voice_registry: VoiceRegistry,
    session_id: str,
    full_text: str,
    is_speaker_enabled,
) -> None:
    if not is_speaker_enabled() or not full_text.strip():
        return
    user_groq_key = await orchestrator.get_user_groq_key(session_id)
    tts = voice_registry.get_tts(groq_api_key=user_groq_key)
    logger.info("TTS started with provider %s for session %s", tts.id, session_id)
    await websocket.send_json({
        "type": "interviewer_audio_start",
        "mime_type": "audio/wav",
        "text": full_text,
    })
    audio_chunk_count = 0
    audio_byte_count = 0
    try:
        async for audio_chunk in tts.synthesize_stream(full_text):
            if not is_speaker_enabled():
                break
            audio_chunk_count += 1
            audio_byte_count += len(audio_chunk)
            await websocket.send_bytes(audio_chunk)
    except ApiRateLimitError as exc:
        # Send the rate_limit error before audio_end so the client clears any
        # pending browser speechSynthesis fallback instead of speaking aloud.
        await websocket.send_json({"type": "error", "code": "rate_limit", "message": exc.message})
        await websocket.send_json({"type": "interviewer_audio_end"})
        return
    await websocket.send_json({"type": "interviewer_audio_end"})
    logger.info(
        "TTS completed with provider %s: %d chunks, %d bytes for session %s",
        tts.id,
        audio_chunk_count,
        audio_byte_count,
        session_id,
    )


async def _send_funny_rejection(
    websocket: WebSocket,
    orchestrator: Orchestrator,
    session_id: str,
    voice_registry: VoiceRegistry,
    is_speaker_enabled,
    rejection_text: str,
) -> None:
    try:
        await websocket.send_json({"type": "interviewer_message_chunk", "text_chunk": rejection_text})
        phase = orchestrator.sessions[session_id].state_machine.phase
        await websocket.send_json({"type": "phase_changed", "phase": phase.value})
        await _speak_text(websocket, orchestrator, voice_registry, session_id, rejection_text, is_speaker_enabled)
    except asyncio.CancelledError:
        raise
    except ApiRateLimitError as exc:
        try:
            await websocket.send_json({"type": "error", "code": "rate_limit", "message": exc.message or API_LIMIT_MESSAGE})
        except Exception:
            pass
    except Exception:
        logger.exception("Unable to send security rejection for session %s", session_id)


async def _synthesize_sentence_bytes(tts, text: str) -> list[bytes]:
    if hasattr(tts, "synthesize_single"):
        return await tts.synthesize_single(text)
    parts: list[bytes] = []
    async for chunk in tts.synthesize_stream(text):
        if chunk:
            parts.append(chunk)
    return parts


async def _stream_interviewer_reply(
    websocket: WebSocket,
    orchestrator: Orchestrator,
    session_id: str,
    voice_registry: VoiceRegistry,
    is_speaker_enabled,
) -> None:
    tts_queue: asyncio.Queue[asyncio.Task[list[bytes]] | None] = asyncio.Queue()
    tts_tasks: list[asyncio.Task[list[bytes]]] = []
    sender_task: asyncio.Task | None = None
    audio_started = False
    rate_limited_exc: ApiRateLimitError | None = None

    def _cancel_tts_pipeline() -> None:
        for task in tts_tasks:
            if not task.done():
                task.cancel()
        if sender_task is not None and not sender_task.done():
            sender_task.cancel()

    try:
        session = orchestrator.sessions[session_id]
        speak_at_start = is_speaker_enabled()
        user_groq_key = await orchestrator.get_user_groq_key(session_id)
        provider = orchestrator.registry.get(session.provider_id, groq_api_key=user_groq_key)
        tts = voice_registry.get_tts(groq_api_key=user_groq_key)
        latest_user_message = orchestrator.get_latest_user_message(session_id)
        options = GenerateOptions(
            messages=orchestrator._build_messages(session, voice_mode=speak_at_start)
        )

        async def _audio_sender() -> None:
            nonlocal rate_limited_exc
            while True:
                item = await tts_queue.get()
                if item is None:
                    break
                if not is_speaker_enabled():
                    item.cancel()
                    continue
                try:
                    audio_parts = await item
                except asyncio.CancelledError:
                    raise
                except ApiRateLimitError as exc:
                    rate_limited_exc = exc
                    await websocket.send_json({"type": "error", "code": "rate_limit", "message": exc.message})
                    break
                except Exception:
                    continue
                for audio_chunk in audio_parts:
                    if not is_speaker_enabled():
                        break
                    await websocket.send_bytes(audio_chunk)

        async def _enqueue_tts_sentence(sentence: str) -> None:
            nonlocal audio_started, sender_task
            if not sentence.strip() or not is_speaker_enabled() or rate_limited_exc is not None:
                return
            if not audio_started:
                audio_started = True
                await websocket.send_json({
                    "type": "interviewer_audio_start",
                    "mime_type": "audio/wav",
                    "text": "",
                })
                sender_task = asyncio.create_task(_audio_sender())
            task = asyncio.create_task(_synthesize_sentence_bytes(tts, sentence))
            tts_tasks.append(task)
            await tts_queue.put(task)

        sanitizer = StreamingSanitizer()
        phase_marker = "<advance_phase/>"
        code_marker_start = "<code_challenge"
        code_marker_end = "/>"
        marker_buf = ""
        advanced = False
        code_challenge_raw: str | None = None
        tts_sentence_buf = ""
        emitted_any = False

        async for raw_chunk in provider.generate_stream(options):
            marker_buf += raw_chunk

            if phase_marker in marker_buf:
                advanced = True
                marker_buf = marker_buf.replace(phase_marker, "")

            if code_marker_start in marker_buf and code_marker_end in marker_buf:
                start_idx = marker_buf.index(code_marker_start)
                end_idx = marker_buf.index(code_marker_end, start_idx) + len(code_marker_end)
                code_challenge_raw = marker_buf[start_idx:end_idx]
                marker_buf = marker_buf[:start_idx] + marker_buf[end_idx:]

            hold_len = 0
            for marker in (phase_marker, code_marker_start):
                for i in range(1, len(marker)):
                    if marker_buf.endswith(marker[:i]):
                        hold_len = max(hold_len, i)
                        break

            if len(marker_buf) > hold_len:
                ready_raw = marker_buf[:-hold_len] if hold_len > 0 else marker_buf
                marker_buf = marker_buf[-hold_len:] if hold_len > 0 else ""
                safe_piece = sanitizer.feed(ready_raw)
                if sanitizer.aborted_for_leak:
                    _cancel_tts_pipeline()
                    redirect = get_safe_redirect()
                    await websocket.send_json({"type": "reply_replace", "text": redirect})
                    if audio_started:
                        await websocket.send_json({"type": "interviewer_audio_end"})
                    orchestrator.commit_interviewer_reply(session_id, redirect, allow_state_change=False)
                    phase = orchestrator.sessions[session_id].state_machine.phase
                    await websocket.send_json({"type": "phase_changed", "phase": phase.value})
                    await _speak_text(websocket, orchestrator, voice_registry, session_id, redirect, is_speaker_enabled)
                    return
                if safe_piece:
                    emitted_any = True
                    await websocket.send_json({"type": "interviewer_message_chunk", "text_chunk": safe_piece})
                    tts_sentence_buf += safe_piece
                    ready_sentences, tts_sentence_buf = pop_ready_sentences(tts_sentence_buf, flush=False)
                    for sentence in ready_sentences:
                        await _enqueue_tts_sentence(sentence)

        # Flush remaining control-marker and tag holdback buffers.
        if phase_marker in marker_buf:
            advanced = True
            marker_buf = marker_buf.replace(phase_marker, "")
        if code_marker_start in marker_buf and code_marker_end in marker_buf:
            start_idx = marker_buf.index(code_marker_start)
            end_idx = marker_buf.index(code_marker_end, start_idx) + len(code_marker_end)
            code_challenge_raw = marker_buf[start_idx:end_idx]
            marker_buf = marker_buf[:start_idx] + marker_buf[end_idx:]

        tail_piece = sanitizer.feed(marker_buf) + sanitizer.flush()
        if sanitizer.aborted_for_leak:
            _cancel_tts_pipeline()
            redirect = get_safe_redirect()
            await websocket.send_json({"type": "reply_replace", "text": redirect})
            if audio_started:
                await websocket.send_json({"type": "interviewer_audio_end"})
            orchestrator.commit_interviewer_reply(session_id, redirect, allow_state_change=False)
            phase = orchestrator.sessions[session_id].state_machine.phase
            await websocket.send_json({"type": "phase_changed", "phase": phase.value})
            await _speak_text(websocket, orchestrator, voice_registry, session_id, redirect, is_speaker_enabled)
            return

        if tail_piece:
            emitted_any = True
            await websocket.send_json({"type": "interviewer_message_chunk", "text_chunk": tail_piece})
            tts_sentence_buf += tail_piece

        final_sentences, tts_sentence_buf = pop_ready_sentences(tts_sentence_buf, flush=True)
        for sentence in final_sentences:
            await _enqueue_tts_sentence(sentence)

        draft_text = strip_all_tags(sanitizer.full_emitted)
        if not draft_text:
            redirect = get_safe_redirect()
            if emitted_any:
                await websocket.send_json({"type": "reply_replace", "text": redirect})
            else:
                await websocket.send_json({"type": "interviewer_message_chunk", "text_chunk": redirect})
            draft_text = redirect

        # Run Tier-2 AI verifier concurrently while sentence-pipelined TTS plays.
        verifier_task = asyncio.create_task(
            verify_interviewer_reply(
                draft_text=draft_text,
                provider=provider,
                phase=session.state_machine.phase,
                question_prompt=session.question_prompt,
                latest_user_message=latest_user_message,
                use_ai_verifier=True,
            )
        )

        # Wait for verifier first so unsafe/echoed replies cancel queued TTS immediately.
        verified = await verifier_task
        final_text = verified.display_text
        if verified.reason is not None:
            _cancel_tts_pipeline()
            if audio_started:
                await websocket.send_json({"type": "interviewer_audio_end"})
                audio_started = False
            await websocket.send_json({"type": "reply_replace", "text": final_text})
            orchestrator.commit_interviewer_reply(session_id, final_text, allow_state_change=False)
            phase = orchestrator.sessions[session_id].state_machine.phase
            await websocket.send_json({"type": "phase_changed", "phase": phase.value})
            await _speak_text(websocket, orchestrator, voice_registry, session_id, final_text, is_speaker_enabled)
            return

        # Advance only when the current phase's objective is satisfied:
        # either the interviewer emitted <advance_phase/>, the verifier confirmed
        # phase_satisfied, or Introduction has received the candidate's first
        # substantive turn.
        intro_satisfied = (
            session.state_machine.phase.value == "introduction"
            and bool(latest_user_message and latest_user_message.strip())
        )
        should_advance = advanced or verified.phase_satisfied or intro_satisfied

        orchestrator.commit_interviewer_reply(
            session_id,
            final_text,
            advanced=should_advance,
            code_challenge_raw=code_challenge_raw,
            allow_state_change=True,
            provider=provider,
        )

        phase = orchestrator.sessions[session_id].state_machine.phase
        await websocket.send_json({"type": "phase_changed", "phase": phase.value})

        challenge = orchestrator.consume_pending_code_challenge(session_id)
        if challenge is not None:
            current_session = orchestrator.sessions[session_id]
            challenge_index = len(current_session.code_challenges) - 1
            await websocket.send_json({
                "type": "code_challenge",
                "prompt": challenge.prompt,
                "language": challenge.language,
                "challenge_index": challenge_index,
                "starter_code": challenge.starter_code,
            })

        if audio_started and sender_task is not None:
            await tts_queue.put(None)
            await sender_task
            await websocket.send_json({"type": "interviewer_audio_end"})
    except asyncio.CancelledError:
        _cancel_tts_pipeline()
        raise
    except ApiRateLimitError as exc:
        _cancel_tts_pipeline()
        try:
            await websocket.send_json({"type": "error", "code": "rate_limit", "message": exc.message or API_LIMIT_MESSAGE})
            if audio_started:
                await websocket.send_json({"type": "interviewer_audio_end"})
        except Exception:
            pass
    except Exception:
        _cancel_tts_pipeline()
        # Background task failures otherwise disappear from the browser
        # and look exactly like an interviewer who stopped responding.
        logger.exception("Unable to generate interviewer reply for session %s", session_id)
        try:
            await websocket.send_json({"type": "error", "message": "The interviewer could not respond. Please try again."})
        except Exception:
            pass
