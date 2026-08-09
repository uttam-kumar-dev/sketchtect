from __future__ import annotations

import datetime

from app.report.schemas import InterviewReport


def report_to_markdown(report: InterviewReport, question_prompt: str) -> str:
    generated = datetime.datetime.fromtimestamp(report.generated_at).strftime("%Y-%m-%d %H:%M")
    lines = [
        "# System design interview report",
        "",
        f"**Question:** {question_prompt}",
        f"**Generated:** {generated}",
        f"**Overall score:** {report.overall_score} / 100",
        "",
    ]

    if report.scoring_degraded:
        lines.append(
            "> Automated scoring was not available for this session, "
            "the metrics below are still accurate."
        )
        lines.append("")

    lines.append("## Summary")
    lines.append("")
    lines.append(report.summary)
    lines.append("")

    lines.append("## Category scores")
    lines.append("")
    for cat in report.category_scores:
        lines.append(f"### {cat.label}: {cat.score} / 10")
        lines.append(cat.explanation)
        lines.append("")

    if report.improvement_notes:
        lines.append("## Improvement notes")
        lines.append("")
        for note in report.improvement_notes:
            lines.append(f"- {note}")
        lines.append("")

    m = report.metrics
    lines.append("## Metrics")
    lines.append("")
    lines.append(f"- Total duration: {m.total_duration_seconds:.0f}s")
    if m.average_thinking_time_seconds is not None:
        lines.append(f"- Average thinking time: {m.average_thinking_time_seconds:.1f}s")
    lines.append(f"- Diagram edits: {m.diagram_edit_count}")
    lines.append(f"- Candidate messages: {m.candidate_message_count}")
    lines.append(f"- Messages per diagram edit: {m.message_to_diagram_edit_ratio}")
    lines.append("")

    lines.append("### Time per phase")
    lines.append("")
    for pd in m.phase_durations:
        lines.append(f"- {pd.phase.replace('_', ' ')}: {pd.seconds:.0f}s")
    lines.append("")

    lines.append("### Thinking time per question")
    lines.append("")
    for tt in m.thinking_times:
        value = f"{tt.seconds:.1f}s" if tt.seconds is not None else "no response recorded"
        lines.append(f"- Question {tt.question_index + 1} ({tt.phase.replace('_', ' ')}): {value}")
    lines.append("")

    return "\n".join(lines)
