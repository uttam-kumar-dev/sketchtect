"""
Everything here is computed from timestamps and counts already logged
by the orchestrator during the session. No model calls, so this always
succeeds and is cheap to compute, unlike the scoring half of the
report.
"""

from __future__ import annotations

import time

from app.orchestrator.orchestrator import InterviewSessionState
from app.report.schemas import MetricsSummary, PhaseDuration, ThinkingTimeEntry


def compute_metrics(session: InterviewSessionState) -> MetricsSummary:
    end_time = session.ended_at or time.time()
    total_duration = end_time - session.started_at

    phase_durations = _compute_phase_durations(session, end_time)

    thinking_times = [
        ThinkingTimeEntry(phase=sample.phase.value, question_index=i, seconds=sample.seconds)
        for i, sample in enumerate(session.thinking_times)
    ]
    answered = [t.seconds for t in thinking_times if t.seconds is not None]
    average_thinking_time = sum(answered) / len(answered) if answered else None

    diagram_edit_count = len(session.diagram_history)
    candidate_message_count = sum(1 for entry in session.transcript if entry.source.value != "interviewer")

    ratio = candidate_message_count / diagram_edit_count if diagram_edit_count > 0 else float(candidate_message_count)

    return MetricsSummary(
        total_duration_seconds=round(total_duration, 1),
        phase_durations=phase_durations,
        thinking_times=thinking_times,
        average_thinking_time_seconds=round(average_thinking_time, 1) if average_thinking_time is not None else None,
        diagram_edit_count=diagram_edit_count,
        candidate_message_count=candidate_message_count,
        message_to_diagram_edit_ratio=round(ratio, 2),
    )


def _compute_phase_durations(session: InterviewSessionState, end_time: float) -> list[PhaseDuration]:
    history = session.state_machine.history
    durations: list[PhaseDuration] = []
    for i, (phase, started_at) in enumerate(history):
        next_started_at = history[i + 1][1] if i + 1 < len(history) else end_time
        seconds = max(0.0, next_started_at - started_at)
        durations.append(PhaseDuration(phase=phase.value, seconds=round(seconds, 1)))
    return durations
