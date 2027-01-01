from __future__ import annotations

import time

from app.schemas.session import InterviewPhase

PHASE_ORDER: list[InterviewPhase] = [
    InterviewPhase.introduction,
    InterviewPhase.requirements_gathering,
    InterviewPhase.high_level_design,
    InterviewPhase.deep_dive,
    InterviewPhase.follow_up,
    InterviewPhase.wrap_up,
    InterviewPhase.completed,
]


class SessionStateMachine:
    def __init__(self, session_id: str):
        self.session_id = session_id
        self._index = 0
        self.phase_started_at = time.time()
        # Every phase transition, kept for the report timeline.
        self.history: list[tuple[InterviewPhase, float]] = [(self.phase, self.phase_started_at)]

    @property
    def phase(self) -> InterviewPhase:
        return PHASE_ORDER[self._index]

    @property
    def is_complete(self) -> bool:
        return self.phase == InterviewPhase.completed

    def advance(self) -> InterviewPhase:
        if self._index < len(PHASE_ORDER) - 1:
            self._index += 1
            self.phase_started_at = time.time()
            self.history.append((self.phase, self.phase_started_at))
        return self.phase

    def set_phase(self, phase: InterviewPhase) -> None:
        if phase in PHASE_ORDER:
            self._index = PHASE_ORDER.index(phase)
            self.phase_started_at = time.time()
            self.history = [(self.phase, self.phase_started_at)]

    def time_in_current_phase_seconds(self) -> float:
        return time.time() - self.phase_started_at
