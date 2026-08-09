"""
Turns a finished session's transcript and diagram into a scored
rubric. Unlike metrics.py, this needs a model call and can fail: small
local models in particular do not always follow a JSON instruction
perfectly. The parsing here is deliberately forgiving, and there is
always a safe fallback so a malformed model response degrades the
report rather than breaking it.
"""

from __future__ import annotations

import json
import re

from app.models.base_provider import GenerateOptions, ModelMessage
from app.models.registry import ProviderRegistry
from app.orchestrator.orchestrator import InterviewSessionState
from app.report.schemas import CategoryScore
from app.schemas.diagram import snapshot_to_prompt

RUBRIC = [
    ("requirements_gathering", "Requirements gathering"),
    ("high_level_design", "High level design"),
    ("deep_dive_quality", "Deep dive quality"),
    ("tradeoff_reasoning", "Tradeoff reasoning"),
    ("communication_clarity", "Communication clarity"),
]
CODE_RUBRIC = [("code_quality", "Code quality")]

SCORING_SYSTEM_PROMPT = """You are grading a system design interview transcript. Score the \
candidate honestly and specifically, referencing what they actually said or drew rather than \
generic advice. Respond with ONLY a JSON object, no markdown fences, no commentary before or \
after it, matching exactly this shape:

{
  "overall_score": <integer 0 to 100>,
  "categories": [
    {"name": "requirements_gathering", "score": <integer 0 to 10>, "explanation": "<1-2 sentences>"},
    {"name": "high_level_design", "score": <integer 0 to 10>, "explanation": "<1-2 sentences>"},
    {"name": "deep_dive_quality", "score": <integer 0 to 10>, "explanation": "<1-2 sentences>"},
    {"name": "tradeoff_reasoning", "score": <integer 0 to 10>, "explanation": "<1-2 sentences>"},
    {"name": "communication_clarity", "score": <integer 0 to 10>, "explanation": "<1-2 sentences>"}
  ],
  "summary": "<2-4 sentence overall summary>",
  "improvement_notes": ["<specific actionable note>", "<specific actionable note>"]
}"""

FALLBACK_LABELS = dict(RUBRIC)


def _build_transcript_prompt(session: InterviewSessionState) -> str:
    lines = [f"Question: {session.question_prompt}", "", "Transcript:"]
    for entry in session.transcript:
        speaker = "Interviewer" if entry.source.value == "interviewer" else "Candidate"
        lines.append(f"{speaker}: {entry.text}")

    if session.current_diagram is not None:
        lines.append("")
        lines.append("Final diagram:")
        lines.append(snapshot_to_prompt(session.current_diagram))

    return "\n".join(lines)


def _extract_json_object(text: str) -> dict:
    """
    Strips markdown fences if present, then finds the first balanced
    {...} block in the text. Models frequently wrap JSON in ```json
    fences or add a stray sentence before/after despite instructions
    not to, this handles both without being brittle about it.
    """
    cleaned = re.sub(r"```(?:json)?", "", text).strip()
    start = cleaned.find("{")
    if start == -1:
        raise ValueError("No JSON object found in model output")

    depth = 0
    for i in range(start, len(cleaned)):
        if cleaned[i] == "{":
            depth += 1
        elif cleaned[i] == "}":
            depth -= 1
            if depth == 0:
                return json.loads(cleaned[start : i + 1])
    raise ValueError("Unbalanced JSON object in model output")


def _fallback_report(rubric: list[tuple[str, str]]) -> tuple[int, list[CategoryScore], str, list[str], bool]:
    categories = [
        CategoryScore(name=name, label=label, score=0, explanation="Not available, scoring model did not return a usable response.")
        for name, label in rubric
    ]
    summary = (
        "Automated scoring was not available for this session. The metrics below are still "
        "accurate, but the category scores and notes could not be generated."
    )
    return 0, categories, summary, [], True


async def score_session(
    session: InterviewSessionState, registry: ProviderRegistry
) -> tuple[int, list[CategoryScore], str, list[str], bool]:
    """
    Returns (overall_score, category_scores, summary, improvement_notes, degraded).
    Uses the same provider the interview itself ran on by default, so a
    fully local session gets a fully local report too.
    """
    provider = registry.get(session.provider_id)
    has_code_submission = any(challenge.submitted for challenge in session.code_challenges)
    rubric = RUBRIC + CODE_RUBRIC if has_code_submission else RUBRIC
    scoring_prompt = SCORING_SYSTEM_PROMPT
    if has_code_submission:
        scoring_prompt += "\n\nThe transcript includes an LLD code submission. Add exactly one category named code_quality, scoring correctness, API/design clarity, edge cases, and maintainability."
    options = GenerateOptions(
        messages=[
            ModelMessage(role="system", content=scoring_prompt),
            ModelMessage(role="candidate", content=_build_transcript_prompt(session)),
        ],
        temperature=0.2,
        max_tokens=900,
    )

    try:
        result = await provider.generate(options)
        if result.degraded:
            return _fallback_report(rubric)

        data = _extract_json_object(result.text)

        overall_score = int(data["overall_score"])
        overall_score = max(0, min(100, overall_score))

        categories = []
        by_name = {c["name"]: c for c in data.get("categories", [])}
        for name, label in rubric:
            raw = by_name.get(name)
            if raw is None:
                categories.append(CategoryScore(name=name, label=label, score=0, explanation="Not scored."))
                continue
            score = max(0, min(10, int(raw.get("score", 0))))
            explanation = str(raw.get("explanation", "")).strip() or "No explanation provided."
            categories.append(CategoryScore(name=name, label=label, score=score, explanation=explanation))

        summary = str(data.get("summary", "")).strip() or "No summary provided."
        improvement_notes = [str(n).strip() for n in data.get("improvement_notes", []) if str(n).strip()]

        return overall_score, categories, summary, improvement_notes, False

    except Exception:
        return _fallback_report(rubric)
