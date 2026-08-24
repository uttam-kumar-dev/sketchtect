from __future__ import annotations

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import AsyncIterator, Optional

from app.models.base_provider import GenerateOptions, ModelMessage
from app.models.registry import ProviderRegistry
from app.orchestrator.prompts import build_system_prompt
from app.orchestrator.state_machine import SessionStateMachine
from app.repositories import session_repository as repo
from app.schemas.candidate_profile import CandidateProfile
from app.schemas.diagram import DiagramSnapshot, snapshot_to_prompt
from app.schemas.session import InterviewPhase, MessageSource

logger = logging.getLogger("sketchtect.orchestrator")


def _fire_and_forget(coro):
    """Schedule an async task without awaiting it. Logs failures."""
    async def _wrapper():
        try:
            await coro
        except Exception:
            logger.exception("Background persist failed")
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_wrapper())
    except RuntimeError:
        pass


@dataclass
class TranscriptEntry:
    source: MessageSource
    text: str
    timestamp: float


@dataclass
class ThinkingTimeSample:
    phase: InterviewPhase
    question_asked_at: float
    first_response_at: Optional[float] = None

    @property
    def seconds(self) -> Optional[float]:
        if self.first_response_at is None:
            return None
        return self.first_response_at - self.question_asked_at


@dataclass
class CodeChallenge:
    """Parsed from the AI's <code_challenge/> tag output."""
    prompt: str
    language: str
    phase: InterviewPhase
    starter_code: str = ""
    emitted: bool = False
    submitted: bool = False


@dataclass
class InterviewSessionState:
    session_id: str
    question_prompt: str
    provider_id: Optional[str] = None
    candidate_profile: Optional[CandidateProfile] = None
    state_machine: SessionStateMachine = None
    transcript: list[TranscriptEntry] = field(default_factory=list)
    diagram_history: list[DiagramSnapshot] = field(default_factory=list)
    thinking_times: list[ThinkingTimeSample] = field(default_factory=list)
    code_challenges: list[CodeChallenge] = field(default_factory=list)
    started_at: float = field(default_factory=time.time)
    ended_at: Optional[float] = None

    def __post_init__(self):
        if self.state_machine is None:
            self.state_machine = SessionStateMachine(self.session_id)

    @property
    def current_diagram(self) -> Optional[DiagramSnapshot]:
        return self.diagram_history[-1] if self.diagram_history else None


class Orchestrator:
    def __init__(self, registry: ProviderRegistry):
        self.registry = registry
        self.sessions: dict[str, InterviewSessionState] = {}

    async def start_session(
        self,
        question_prompt: str,
        provider_id: Optional[str] = None,
        candidate_profile: Optional[CandidateProfile] = None,
    ) -> InterviewSessionState:
        session_id = str(uuid.uuid4())
        session = InterviewSessionState(
            session_id=session_id,
            question_prompt=question_prompt,
            provider_id=provider_id,
            candidate_profile=candidate_profile,
        )
        self.sessions[session_id] = session

        profile_dict = candidate_profile.model_dump() if candidate_profile else None
        # Persist the parent row before accepting any dependent messages.  The
        # previous fire-and-forget calls could race and violate the FK on the
        # first transcript entry.
        await repo.create_session(
            session_id=session_id,
            question_prompt=question_prompt,
            provider_id=provider_id,
            started_at=session.started_at,
            candidate_profile_json=profile_dict,
        )
        return session

    def record_candidate_message(self, session_id: str, text: str, source: MessageSource) -> None:
        session = self.sessions[session_id]
        now = time.time()
        session.transcript.append(TranscriptEntry(source=source, text=text, timestamp=now))

        open_sample = session.thinking_times[-1] if session.thinking_times else None
        if open_sample is not None and open_sample.first_response_at is None:
            open_sample.first_response_at = now

        _fire_and_forget(repo.insert_message(session_id, source.value, text, now))

    def record_diagram_snapshot(self, session_id: str, snapshot: DiagramSnapshot) -> None:
        self.sessions[session_id].diagram_history.append(snapshot)
        _fire_and_forget(
            repo.insert_diagram_snapshot(
                session_id, snapshot.version, snapshot.model_dump(), snapshot.timestamp
            )
        )

    async def update_candidate_profile(self, session_id: str, profile: CandidateProfile) -> None:
        session = self.sessions[session_id]
        session.candidate_profile = profile
        await repo.update_session_profile(session_id, profile.model_dump())

    async def record_code_submission(self, session_id: str, language: str, code: str) -> None:
        session = self.sessions[session_id]
        pending = next((challenge for challenge in reversed(session.code_challenges) if not challenge.submitted), None)
        if pending is None:
            raise ValueError("No active code challenge to submit")
        pending.submitted = True
        now = time.time()
        code_text = f"[Code submission ({language})]\n```{language}\n{code}\n```"
        self.record_candidate_message(session_id, code_text, MessageSource.candidate_typed)
        await repo.insert_code_submission(
            session_id=session_id,
            challenge_index=session.code_challenges.index(pending),
            prompt=pending.prompt,
            language=language,
            code=code,
            submitted_at=now,
        )

    def _build_messages(self, session: InterviewSessionState, voice_mode: bool = False) -> list[ModelMessage]:
        sys_prompt = build_system_prompt(
            phase=session.state_machine.phase,
            candidate_profile=session.candidate_profile,
            interview_question=session.question_prompt,
            voice_mode=voice_mode,
        )
        messages = [ModelMessage(role="system", content=sys_prompt)]

        if session.current_diagram is not None:
            messages.append(
                ModelMessage(
                    role="system",
                    content=f"Current diagram state:\n{snapshot_to_prompt(session.current_diagram)}",
                )
            )

        for entry in session.transcript:
            role = "interviewer" if entry.source == MessageSource.interviewer else "candidate"
            messages.append(ModelMessage(role=role, content=entry.text))

        return messages

    async def generate_interviewer_reply(self, session_id: str, voice_mode: bool = False) -> AsyncIterator[str]:
        """
        Streams the interviewer's next message. Call this after recording
        a candidate message and/or a diagram snapshot. Advances the phase
        first if the current phase has run long enough, so the reply
        reflects the new phase.
        """
        session = self.sessions[session_id]
        provider = self.registry.get(session.provider_id)

        options = GenerateOptions(messages=self._build_messages(session, voice_mode=voice_mode))

        phase_marker = "<advance_phase/>"
        # Code challenge tag pattern: <code_challenge prompt="..." language="..." />
        code_marker_start = "<code_challenge"
        code_marker_end = "/>"

        buffer = ""
        full_text = ""
        advanced = False
        code_challenge_raw: Optional[str] = None

        async for chunk in provider.generate_stream(options):
            buffer += chunk

            # Detect phase advance marker
            if phase_marker in buffer:
                advanced = True
                buffer = buffer.replace(phase_marker, "")

            # Detect code challenge tag
            if code_marker_start in buffer and code_marker_end in buffer:
                start_idx = buffer.index(code_marker_start)
                end_idx = buffer.index(code_marker_end, start_idx) + len(code_marker_end)
                code_challenge_raw = buffer[start_idx:end_idx]
                buffer = buffer[:start_idx] + buffer[end_idx:]

            # Hold back partial markers to avoid emitting them prematurely.
            # Check for both phase and code challenge partial prefixes.
            hold_len = 0
            for marker in [phase_marker, code_marker_start]:
                for i in range(1, len(marker)):
                    if buffer.endswith(marker[:i]):
                        hold_len = max(hold_len, i)
                        break

            if len(buffer) > hold_len:
                yield_chunk = buffer[:-hold_len] if hold_len > 0 else buffer
                yield yield_chunk
                full_text += yield_chunk
                buffer = buffer[-hold_len:] if hold_len > 0 else ""

        # Flush remaining buffer
        if phase_marker in buffer:
            advanced = True
            buffer = buffer.replace(phase_marker, "")

        if code_marker_start in buffer and code_marker_end in buffer:
            start_idx = buffer.index(code_marker_start)
            end_idx = buffer.index(code_marker_end, start_idx) + len(code_marker_end)
            code_challenge_raw = buffer[start_idx:end_idx]
            buffer = buffer[:start_idx] + buffer[end_idx:]

        if buffer:
            yield buffer
            full_text += buffer

        now = time.time()
        session.transcript.append(
            TranscriptEntry(source=MessageSource.interviewer, text=full_text, timestamp=now)
        )
        _fire_and_forget(repo.insert_message(session_id, MessageSource.interviewer.value, full_text, now))

        session.thinking_times.append(
            ThinkingTimeSample(phase=session.state_machine.phase, question_asked_at=now)
        )

        if advanced:
            self.advance_phase(session_id)

        # Parse code challenge if detected
        if code_challenge_raw is not None:
            challenge = _parse_code_challenge(code_challenge_raw, session.state_machine.phase)
            if challenge is not None:
                session.code_challenges.append(challenge)

    @property
    def pending_code_challenge(self) -> None:
        """Used by the gateway to check if the last reply triggered a code challenge."""
        return None

    def consume_pending_code_challenge(self, session_id: str) -> Optional[CodeChallenge]:
        session = self.sessions[session_id]
        challenge = next((item for item in reversed(session.code_challenges) if not item.emitted), None)
        if challenge is not None:
            challenge.emitted = True
        return challenge

    def advance_phase(self, session_id: str) -> InterviewPhase:
        phase = self.sessions[session_id].state_machine.advance()
        _fire_and_forget(repo.update_session_phase(session_id, phase.value))
        return phase

    def end_session(self, session_id: str) -> InterviewSessionState:
        session = self.sessions[session_id]
        session.ended_at = time.time()
        while not session.state_machine.is_complete:
            session.state_machine.advance()
        _fire_and_forget(repo.end_session(session_id, session.ended_at))
        return session


def _parse_code_challenge(raw_tag: str, phase: InterviewPhase) -> Optional[CodeChallenge]:
    """Extract prompt and language from a <code_challenge .../> tag."""
    import re
    prompt_match = re.search(r'prompt="([^"]*)"', raw_tag)
    lang_match = re.search(r'language="([^"]*)"', raw_tag)
    if prompt_match is None:
        return None
    return CodeChallenge(
        prompt=prompt_match.group(1),
        language=lang_match.group(1) if lang_match else "python",
        phase=phase,
        starter_code=(re.search(r'starter="([^\"]*)"', raw_tag).group(1) if re.search(r'starter="([^\"]*)"', raw_tag) else ""),
    )
