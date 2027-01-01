from __future__ import annotations

import logging
import time

from app.models.registry import ProviderRegistry
from app.orchestrator.orchestrator import InterviewSessionState
from app.report.metrics import compute_metrics
from app.report.scoring import score_session
from app.report.schemas import CodeSubmissionEntry, InterviewReport
from app.repositories import session_repository as repo

logger = logging.getLogger("sketchtect.report")


class ReportStore:
    """
    Reports are somewhat expensive to generate (one model call) and a
    session's transcript does not change after it ends, so generate
    once and cache. Reports are also persisted to PostgreSQL so they
    survive server restarts.
    """

    def __init__(self):
        self._reports: dict[str, InterviewReport] = {}

    def get(self, session_id: str) -> InterviewReport | None:
        return self._reports.get(session_id)

    async def get_or_generate(
        self,
        session: InterviewSessionState,
        registry: ProviderRegistry,
        groq_api_key: str | None = None,
    ) -> InterviewReport:
        # Check in-memory cache first
        cached = self._reports.get(session.session_id)
        if cached is not None:
            return cached

        # Check database
        db_report = await repo.get_report(session.session_id)
        if db_report is not None:
            report = InterviewReport.model_validate(db_report)
            self._reports[session.session_id] = report
            return report

        # Generate fresh report
        metrics = compute_metrics(session)
        overall_score, categories, summary, improvement_notes, degraded = await score_session(
            session, registry, groq_api_key=groq_api_key
        )

        submissions = await repo.get_code_submissions(session.session_id)
        report = InterviewReport(
            session_id=session.session_id,
            generated_at=time.time(),
            overall_score=overall_score,
            category_scores=categories,
            summary=summary,
            improvement_notes=improvement_notes,
            metrics=metrics,
            scoring_degraded=degraded,
            code_submissions=[CodeSubmissionEntry.model_validate(item) for item in submissions],
        )
        self._reports[session.session_id] = report

        # Persist to database
        try:
            await repo.save_report(
                session.session_id,
                report.model_dump(),
                report.generated_at,
            )
        except Exception:
            logger.exception("Failed to persist report for session %s", session.session_id)

        return report
