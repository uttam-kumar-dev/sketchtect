"""
The report is what a candidate actually reads after the interview
ends, so its shape matters. Two things feed it, kept deliberately
separate:

- Metrics: computed purely from logged timestamps and counts, no model
  call, always available, always the same for the same session.
- Scoring: an LLM's read on the transcript and diagram, which can fail
  or come back malformed, especially with small local models, so it is
  allowed to degrade gracefully without taking the metrics down with it.
"""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel


class ThinkingTimeEntry(BaseModel):
    phase: str
    question_index: int
    seconds: Optional[float] = None  # None if the candidate never responded


class PhaseDuration(BaseModel):
    phase: str
    seconds: float


class MetricsSummary(BaseModel):
    total_duration_seconds: float
    phase_durations: list[PhaseDuration]
    thinking_times: list[ThinkingTimeEntry]
    average_thinking_time_seconds: Optional[float]
    diagram_edit_count: int
    candidate_message_count: int
    # Candidate messages per diagram edit. High means a lot of talking
    # relative to drawing, low means the opposite. Not a judgment on its
    # own, just a signal for the report to comment on.
    message_to_diagram_edit_ratio: float


class CategoryScore(BaseModel):
    name: str
    label: str
    score: int  # 0 to 10
    explanation: str


class CodeSubmissionEntry(BaseModel):
    challenge_index: int
    prompt: str
    language: str
    code: str
    submitted_at: float


class InterviewReport(BaseModel):
    session_id: str
    generated_at: float
    overall_score: int  # 0 to 100
    category_scores: list[CategoryScore]
    summary: str
    improvement_notes: list[str]
    metrics: MetricsSummary
    scoring_degraded: bool = False
    code_submissions: list[CodeSubmissionEntry] = []
