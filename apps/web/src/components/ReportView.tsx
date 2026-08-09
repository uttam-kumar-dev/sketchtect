import { useEffect, useState } from "react";
import { fetchReport, reportExportUrl, type InterviewReport } from "../api/client";

interface ReportViewProps {
  sessionId: string;
}

export function ReportView({ sessionId }: ReportViewProps) {
  const [report, setReport] = useState<InterviewReport | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      <div className="report-panel">
        <div className="report-error">Could not load the report: {error}</div>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="report-panel">
        <div className="report-loading">Scoring the interview...</div>
      </div>
    );
  }

  const maxThinking = Math.max(1, ...report.metrics.thinking_times.map((t) => t.seconds ?? 0));
  const totalPhaseTime = report.metrics.phase_durations.reduce((sum, p) => sum + p.seconds, 0) || 1;

  return (
    <div className="report-panel">
      <div className="report-scroll">
        <div className="report-header">
          <div>
            <div className="report-eyebrow">Interview report</div>
            <div className="report-score">{report.overall_score}<span className="report-score-max">/100</span></div>
          </div>
          <a className="primary-button report-export" href={reportExportUrl(sessionId)} download>
            Export markdown
          </a>
        </div>

        {report.scoring_degraded && (
          <div className="report-notice">
            Automated scoring was not available for this session (the model did not return a
            usable response). The metrics below are still accurate.
          </div>
        )}

        <p className="report-summary">{report.summary}</p>

        <div className="field-label">Category scores</div>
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

        {report.improvement_notes.length > 0 && (
          <>
            <div className="field-label">Improvement notes</div>
            <ul className="improvement-list">
              {report.improvement_notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          </>
        )}

        <div className="field-label">Metrics</div>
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

        <div className="field-label">Thinking time per question</div>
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

        <div className="field-label">Time per phase</div>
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
      </div>
    </div>
  );
}
