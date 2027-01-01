import { useEffect, useState } from "react";
import {
  deleteUserApiKey,
  downloadReportMarkdown,
  fetchReport,
  type ApiKeyStatus,
  type InterviewReport,
} from "../api/client";

interface ReportViewProps {
  sessionId: string;
  onNewSession?: () => void;
  embedded?: boolean;
  apiKeyStatus?: ApiKeyStatus | null;
  onApiKeyChange?: (next: ApiKeyStatus) => void;
}

export function ReportView({
  sessionId,
  onNewSession,
  embedded = false,
  apiKeyStatus,
  onApiKeyChange,
}: ReportViewProps) {
  const [report, setReport] = useState<InterviewReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState(false);

  const handleRemoveUserKey = async () => {
    setRemovingKey(true);
    try {
      const next = await deleteUserApiKey();
      onApiKeyChange?.(next);
    } finally {
      setRemovingKey(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetchReport(sessionId)
      .then((r) => !cancelled && setReport(r))
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (error) {
    return (
      <div className="report-panel" style={embedded ? { padding: 0, overflow: "visible" } : undefined}>
        <div className="report-error">Could not load the report: {error}</div>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="report-panel" style={embedded ? { padding: 0, overflow: "visible" } : undefined}>
        <div className="report-loading">Scoring the interview...</div>
      </div>
    );
  }

  const maxThinking = Math.max(1, ...report.metrics.thinking_times.map((t) => t.seconds ?? 0));
  const totalPhaseTime = report.metrics.phase_durations.reduce((sum, p) => sum + p.seconds, 0) || 1;
  const grade =
    report.overall_score >= 75
      ? { label: "Strong", cls: "good" }
      : report.overall_score >= 50
        ? { label: "Solid", cls: "warn" }
        : { label: "Needs work", cls: "poor" };

  return (
    <div className="report-panel" style={embedded ? { padding: 0, overflow: "visible" } : undefined}>
      <div className="report-scroll" style={embedded ? { maxWidth: "100%" } : undefined}>
        <div className="report-hero-card">
          <div>
            <div className="report-eyebrow">Evaluation Scorecard</div>
            <div className="report-score-block">
              <div className="report-score">
                {report.overall_score}
                <span className="report-score-max">/100</span>
              </div>
              <span className={`score-grade-pill ${grade.cls}`}>{grade.label}</span>
            </div>
          </div>

          <div className="report-actions-group">
            <button
              type="button"
              className="secondary-button report-export"
              onClick={() => void downloadReportMarkdown(sessionId)}
            >
              Export markdown
            </button>
            {onNewSession && (
              <button type="button" className="primary-button" onClick={onNewSession}>
                New interview
              </button>
            )}
          </div>
        </div>

        {!embedded && apiKeyStatus?.has_user_key && (
          <div className="report-key-reminder" role="alert">
            <div>
              <strong>Interview complete — rotate your API key:</strong>{" "}
              You used your personal Groq key ({apiKeyStatus.key_hint}). For security, remove it here
              and delete or rotate it from your Groq dashboard.
            </div>
            <button
              type="button"
              className="btn-secondary-sm"
              disabled={removingKey}
              onClick={() => void handleRemoveUserKey()}
            >
              {removingKey ? "Removing..." : "Delete saved key"}
            </button>
          </div>
        )}

        {report.scoring_degraded && (
          <div className="report-notice">
            Automated scoring was not available for this session (the model did not return a
            usable response). The metrics below are still accurate.
          </div>
        )}

        <section className="report-section-card">
          <div className="field-label">Executive summary</div>
          <p className="report-summary">{report.summary}</p>
        </section>

        <section className="report-section-card">
          <div className="field-label">Category breakdown</div>
          <div className="category-list">
            {report.category_scores.map((cat) => (
              <div key={cat.name} className="category-row">
                <div className="category-row-header">
                  <span>{cat.label}</span>
                  <span className="category-score">{cat.score}/10</span>
                </div>
                <div className="category-bar-track">
                  <div className="category-bar-fill" style={{ width: `${cat.score * 10}%` }} />
                </div>
                <p className="category-explanation">{cat.explanation}</p>
              </div>
            ))}
          </div>
        </section>

        {report.improvement_notes.length > 0 && (
          <section className="report-section-card">
            <div className="field-label">Improvement notes</div>
            <ul className="improvement-list">
              {report.improvement_notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          </section>
        )}

        <section className="report-section-card">
          <div className="field-label">Session telemetry</div>
          <div className="metrics-grid">
            <div className="metric-tile">
              <div className="metric-value">{Math.round(report.metrics.total_duration_seconds)}s</div>
              <div className="metric-label">Total duration</div>
            </div>
            <div className="metric-tile">
              <div className="metric-value">
                {report.metrics.average_thinking_time_seconds !== null
                  ? `${report.metrics.average_thinking_time_seconds.toFixed(1)}s`
                  : "n/a"}
              </div>
              <div className="metric-label">Avg thinking time</div>
            </div>
            <div className="metric-tile">
              <div className="metric-value">{report.metrics.diagram_edit_count}</div>
              <div className="metric-label">Diagram edits</div>
            </div>
            <div className="metric-tile">
              <div className="metric-value">{report.metrics.message_to_diagram_edit_ratio}</div>
              <div className="metric-label">Messages per edit</div>
            </div>
          </div>

          {report.metrics.thinking_times.length > 0 && (
            <>
              <div className="field-label" style={{ marginTop: 22 }}>Thinking time per question</div>
              <div className="thinking-chart">
                {report.metrics.thinking_times.map((t) => (
                  <div key={t.question_index} className="thinking-bar-row">
                    <span className="thinking-bar-label">Q{t.question_index + 1}</span>
                    <div className="thinking-bar-track">
                      <div
                        className="thinking-bar-fill"
                        style={{ width: `${((t.seconds ?? 0) / maxThinking) * 100}%` }}
                      />
                    </div>
                    <span className="thinking-bar-value">
                      {t.seconds !== null ? `${t.seconds.toFixed(1)}s` : "no reply"}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {report.metrics.phase_durations.some((p) => p.seconds > 0) && (
            <>
              <div className="field-label" style={{ marginTop: 22 }}>Time per phase</div>
              <div className="phase-time-bar">
                {report.metrics.phase_durations
                  .filter((p) => p.seconds > 0)
                  .map((p) => (
                    <div
                      key={p.phase}
                      className="phase-time-segment"
                      style={{ width: `${(p.seconds / totalPhaseTime) * 100}%` }}
                      title={`${p.phase.replace(/_/g, " ")}: ${p.seconds.toFixed(0)}s`}
                    >
                      <span>{p.phase.replace(/_/g, " ")}</span>
                    </div>
                  ))}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
