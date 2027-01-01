"""
Types shared conceptually with the web client. Anything that crosses
the WebSocket boundary is defined here, and mirrors
packages/shared-types on the TypeScript side.
"""

from __future__ import annotations

from enum import Enum
from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, Field
from app.schemas.candidate_profile import CandidateProfile


class InterviewPhase(str, Enum):
    introduction = "introduction"
    requirements_gathering = "requirements_gathering"
    high_level_design = "high_level_design"
    deep_dive = "deep_dive"
    follow_up = "follow_up"
    wrap_up = "wrap_up"
    completed = "completed"


class MessageSource(str, Enum):
    candidate_typed = "candidate_typed"
    candidate_voice = "candidate_voice"
    interviewer = "interviewer"


class ChatMessage(BaseModel):
    id: str
    session_id: str
    source: MessageSource
    text: str
    timestamp: int


class SessionEventType(str, Enum):
    session_started = "session_started"
    question_asked = "question_asked"
    candidate_started_responding = "candidate_started_responding"
    candidate_message = "candidate_message"
    diagram_changed = "diagram_changed"
    phase_changed = "phase_changed"
    session_ended = "session_ended"


class SessionEvent(BaseModel):
    type: SessionEventType
    session_id: str
    timestamp: int
    payload: Optional[dict[str, Any]] = None


class InterviewSession(BaseModel):
    id: str
    phase: InterviewPhase
    started_at: int
    ended_at: Optional[int] = None
    question_prompt: str
    model_provider: str


# --- WebSocket message contract -------------------------------------------

class ChatMessageIn(BaseModel):
    type: Literal["chat_message"] = "chat_message"
    text: str


class DiagramSnapshotIn(BaseModel):
    type: Literal["diagram_snapshot"] = "diagram_snapshot"
    snapshot_json: str


class VoiceTurnStartIn(BaseModel):
    type: Literal["voice_turn_start"] = "voice_turn_start"
    sample_rate: int = 16000


class VoiceTurnEndIn(BaseModel):
    type: Literal["voice_turn_end"] = "voice_turn_end"


class InterruptIn(BaseModel):
    """
    Sent when the candidate starts talking while the interviewer is
    still speaking (barge-in). Cancels whatever reply/synthesis is
    currently in flight for this session, cleanly, so the candidate's
    new turn is not fighting an old one.
    """
    type: Literal["interrupt"] = "interrupt"


class EndSessionIn(BaseModel):
    type: Literal["end_session"] = "end_session"


class CodeSubmissionIn(BaseModel):
    type: Literal["code_submission"] = "code_submission"
    language: str = "python"
    code: str


class CandidateProfileIn(BaseModel):
    type: Literal["candidate_profile"] = "candidate_profile"
    profile: CandidateProfile


class SessionReadyIn(BaseModel):
    """Sent by the client immediately after the socket opens to declare voice preference."""
    type: Literal["session_ready"] = "session_ready"
    voice: bool = False
    resume: bool = False


class SetSpeakerIn(BaseModel):
    """Independently enables or mutes interviewer TTS playback without affecting mic state."""
    type: Literal["set_speaker"] = "set_speaker"
    enabled: bool


ClientToServerMessage = Union[
    ChatMessageIn, DiagramSnapshotIn, VoiceTurnStartIn, VoiceTurnEndIn, InterruptIn, EndSessionIn, CodeSubmissionIn, CandidateProfileIn, SessionReadyIn, SetSpeakerIn
]


class InterviewerMessageOut(BaseModel):
    type: Literal["interviewer_message"] = "interviewer_message"
    text: str
    phase: InterviewPhase


class InterviewerMessageChunkOut(BaseModel):
    type: Literal["interviewer_message_chunk"] = "interviewer_message_chunk"
    text_chunk: str


class PhaseChangedOut(BaseModel):
    type: Literal["phase_changed"] = "phase_changed"
    phase: InterviewPhase


class ReportReadyOut(BaseModel):
    type: Literal["report_ready"] = "report_ready"
    report_id: str


class CodeChallengeOut(BaseModel):
    type: Literal["code_challenge"] = "code_challenge"
    prompt: str
    language: str = "python"
    challenge_index: int = 0
    starter_code: str = ""


class ErrorOut(BaseModel):
    type: Literal["error"] = "error"
    message: str
    code: Optional[str] = None


class VoiceCaptionOut(BaseModel):
    """Live caption of what the candidate is saying, or the final confirmed transcript."""
    type: Literal["voice_transcript_partial", "voice_transcript_final"]
    text: str
    language: Optional[str] = None
    language_probability: Optional[float] = None


class InterviewerAudioStartOut(BaseModel):
    """Marks the start of a synthesized reply. Raw audio bytes follow as binary frames."""
    type: Literal["interviewer_audio_start"] = "interviewer_audio_start"
    mime_type: str = "audio/wav"
    # Lets the browser use its built-in speech engine if the selected
    # server-side TTS engine is unavailable or produces no audio.
    text: str


class InterviewerAudioEndOut(BaseModel):
    type: Literal["interviewer_audio_end"] = "interviewer_audio_end"


class ReplyInterruptedOut(BaseModel):
    """Acknowledges that an in-flight reply/synthesis was cancelled due to barge-in."""
    type: Literal["reply_interrupted"] = "reply_interrupted"


class ReplyReplaceOut(BaseModel):
    """Replaces the most recent streamed interviewer message when async verification rewrites it."""
    type: Literal["reply_replace"] = "reply_replace"
    text: str


ServerToClientMessage = Union[
    InterviewerMessageOut,
    InterviewerMessageChunkOut,
    PhaseChangedOut,
    ReportReadyOut,
    CodeChallengeOut,
    ErrorOut,
    VoiceCaptionOut,
    InterviewerAudioStartOut,
    InterviewerAudioEndOut,
    ReplyInterruptedOut,
    ReplyReplaceOut,
]


def parse_client_message(raw: dict) -> ClientToServerMessage:
    """Dispatches a raw dict from the websocket to the right pydantic model."""
    msg_type = raw.get("type")
    mapping = {
        "chat_message": ChatMessageIn,
        "diagram_snapshot": DiagramSnapshotIn,
        "voice_turn_start": VoiceTurnStartIn,
        "voice_turn_end": VoiceTurnEndIn,
        "interrupt": InterruptIn,
        "end_session": EndSessionIn,
        "code_submission": CodeSubmissionIn,
        "candidate_profile": CandidateProfileIn,
        "session_ready": SessionReadyIn,
        "set_speaker": SetSpeakerIn,
    }
    model = mapping.get(msg_type)
    if model is None:
        raise ValueError(f"Unknown client message type: {msg_type}")
    return model.model_validate(raw)
