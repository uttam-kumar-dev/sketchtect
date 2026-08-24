from __future__ import annotations

import asyncio
import json
import logging
import re

from fastapi import WebSocket, WebSocketDisconnect

from app.orchestrator.orchestrator import Orchestrator
from app.report.generator import ReportStore
from app.schemas.diagram import DiagramSnapshot
from app.schemas.session import MessageSource, parse_client_message
from app.voice.registry import VoiceRegistry

logger = logging.getLogger("sketchtect.gateway")

_EMOTION_TAG_RE = re.compile(r"<(?:sigh|chuckle|laugh|gasp|groan|sniff)>", re.IGNORECASE)


def _strip_emotion_tags(text: str) -> str:
    return _EMOTION_TAG_RE.sub("", text).strip()


class _VoiceTurnBuffer:
    """Accumulates raw PCM16 audio bytes for one candidate turn."""

    def __init__(self):
        self.active = False
        self.sample_rate = 16000
        self.chunks: list[bytes] = []

    def start(self, sample_rate: int) -> None:
        self.active = True
        self.sample_rate = sample_rate
        self.chunks = []

    def append(self, data: bytes) -> None:
        if self.active:
            self.chunks.append(data)

    def finish(self) -> bytes:
        self.active = False
        audio = b"".join(self.chunks)
        self.chunks = []
        return audio


async def handle_session_socket(
    websocket: WebSocket,
    session_id: str,
    orchestrator: Orchestrator,
    voice_registry: VoiceRegistry,
    report_store: ReportStore,
) -> None:
    await websocket.accept()

    if session_id not in orchestrator.sessions:
        await websocket.send_json({"type": "error", "message": "Unknown session id"})
        await websocket.close()
        return

    voice_buffer = _VoiceTurnBuffer()
    # The currently running reply/synthesis task, if any. Kept so a
    # barge-in "interrupt" message can cancel it cleanly rather than
    # letting two replies race each other.
    active_reply_task: asyncio.Task | None = None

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

    # The interviewer, rather than the UI, starts the interview. This makes
    # the persona's introduction and the question part of the durable
    # transcript and gives every session the same opening flow.
    active_reply_task = asyncio.create_task(
        _stream_interviewer_reply(websocket, orchestrator, session_id, voice_registry, speak=False)
    )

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
                voice_buffer.append(raw_frame["bytes"])
                continue

            if "text" not in raw_frame or raw_frame["text"] is None:
                continue

            raw = json.loads(raw_frame["text"])
            try:
                message = parse_client_message(raw)
            except ValueError as exc:
                await websocket.send_json({"type": "error", "message": str(exc)})
                continue

            if message.type == "interrupt":
                await cancel_active_reply()

            elif message.type == "chat_message":
                await cancel_active_reply()
                orchestrator.record_candidate_message(session_id, message.text, MessageSource.candidate_typed)
                active_reply_task = asyncio.create_task(
                    _stream_interviewer_reply(websocket, orchestrator, session_id, voice_registry, speak=False)
                )

            elif message.type == "diagram_snapshot":
                snapshot = DiagramSnapshot.model_validate(json.loads(message.snapshot_json))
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
                stt = voice_registry.get_stt()
                logger.info("Transcribing voice turn: %d bytes at %d Hz", len(audio_bytes), voice_buffer.sample_rate)
                result = await stt.transcribe_final(audio_bytes, voice_buffer.sample_rate)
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
                orchestrator.record_candidate_message(session_id, result.text, MessageSource.candidate_voice)
                active_reply_task = asyncio.create_task(
                    _stream_interviewer_reply(websocket, orchestrator, session_id, voice_registry, speak=True)
                )

            elif message.type == "code_submission":
                await cancel_active_reply()
                try:
                    await orchestrator.record_code_submission(session_id, message.language, message.code)
                except ValueError as exc:
                    await websocket.send_json({"type": "error", "message": str(exc)})
                    continue
                active_reply_task = asyncio.create_task(
                    _stream_interviewer_reply(websocket, orchestrator, session_id, voice_registry, speak=False)
                )

            elif message.type == "candidate_profile":
                await orchestrator.update_candidate_profile(session_id, message.profile)

            elif message.type == "end_session":
                await cancel_active_reply()
                session = orchestrator.end_session(session_id)
                asyncio.create_task(report_store.get_or_generate(session, orchestrator.registry))
                await websocket.send_json({"type": "report_ready", "report_id": session_id})
                # We intentionally do not break here. If the server closes the socket immediately 
                # after sending, the browser's TCP stack may drop the final frame before 
                # JavaScript can read it. Let the client close the connection instead.

    except WebSocketDisconnect:
        logger.info("Client disconnected from session %s", session_id)
    finally:
        if active_reply_task is not None and not active_reply_task.done():
            active_reply_task.cancel()


async def _stream_interviewer_reply(
    websocket: WebSocket,
    orchestrator: Orchestrator,
    session_id: str,
    voice_registry: VoiceRegistry,
    speak: bool,
) -> None:
    try:
        full_text = ""
        async for chunk in orchestrator.generate_interviewer_reply(session_id, voice_mode=speak):
            full_text += chunk
            display_chunk = _strip_emotion_tags(chunk)
            if display_chunk:
                await websocket.send_json({"type": "interviewer_message_chunk", "text_chunk": display_chunk})

        phase = orchestrator.sessions[session_id].state_machine.phase
        await websocket.send_json({"type": "phase_changed", "phase": phase.value})

        # Check if the reply triggered a code challenge
        challenge = orchestrator.consume_pending_code_challenge(session_id)
        if challenge is not None:
            session = orchestrator.sessions[session_id]
            challenge_index = len(session.code_challenges) - 1
            await websocket.send_json({
                "type": "code_challenge",
                "prompt": challenge.prompt,
                "language": challenge.language,
                "challenge_index": challenge_index,
                "starter_code": challenge.starter_code,
            })

        if not speak or not full_text.strip():
            return

        tts = voice_registry.get_tts()
        logger.info("TTS started with provider %s for session %s", tts.id, session_id)
        await websocket.send_json({
            "type": "interviewer_audio_start",
            "mime_type": "audio/wav",
            "text": full_text,
        })
        audio_chunk_count = 0
        audio_byte_count = 0
        async for audio_chunk in tts.synthesize_stream(full_text):
            audio_chunk_count += 1
            audio_byte_count += len(audio_chunk)
            await websocket.send_bytes(audio_chunk)
        await websocket.send_json({"type": "interviewer_audio_end"})
        logger.info(
            "TTS completed with provider %s: %d chunks, %d bytes for session %s",
            tts.id,
            audio_chunk_count,
            audio_byte_count,
            session_id,
        )
    except asyncio.CancelledError:
        raise
    except Exception:
        # Background task failures otherwise disappear from the browser
        # and look exactly like an interviewer who stopped responding.
        logger.exception("Unable to generate interviewer reply for session %s", session_id)
        try:
            await websocket.send_json({"type": "error", "message": "The interviewer could not respond. Please try again."})
        except Exception:
            pass
