import { useEffect, useMemo, useState } from "react";
import { fetchHistory, deleteHistorySession, type HistorySession } from "../api/client";

interface HistoryViewProps {
  onSelectSession: (sessionId: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onBack: () => void;
}

function formatRole(role: string): string {
  return role.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatPhase(phase: string): string {
  return phase.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function HistoryView({ onSelectSession, onResumeSession, onBack }: HistoryViewProps) {
  const [sessions, setSessions] = useState<HistorySession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadHistory = async () => {
    setLoading(true);
    try {
      const { sessions } = await fetchHistory();
      setSessions(sessions);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    try {
      await deleteHistorySession(id);
      setConfirmDeleteId(null);
      await loadHistory();
    } catch (err) {
      setError("Failed to delete session: " + String(err));
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.question_prompt.toLowerCase().includes(q) ||
        s.phase.toLowerCase().includes(q) ||
        (s.candidate_profile?.target_role ?? "").toLowerCase().includes(q)
    );
  }, [sessions, query]);

  const stats = useMemo(() => {
    const scored = sessions.filter((s) => typeof s.overall_score === "number");
    const avg =
      scored.length > 0
        ? Math.round(scored.reduce((acc, s) => acc + (s.overall_score ?? 0), 0) / scored.length)
        : null;
    const completedCount = sessions.filter((s) => s.phase === "completed" || s.ended_at !== null).length;
    return { total: sessions.length, avg, completedCount };
  }, [sessions]);

  return (
    <main className="history-view">
      <div className="history-container">
        <div className="history-header">
          <div className="history-title-group">
            <button type="button" className="icon-button" onClick={onBack} aria-label="Back to briefing">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M19 12H5M12 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <div>
              <h2>Session History</h2>
            </div>
          </div>

          {sessions.length > 0 && (
            <input
              type="search"
              className="history-search-input"
              placeholder="Filter by prompt, role, or stage..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter interview sessions"
            />
          )}
        </div>

        {!loading && !error && sessions.length > 0 && (
          <div className="history-stats-strip">
            <div className="history-stat-card">
              <div className="history-stat-value">{stats.total}</div>
              <div className="history-stat-label">Total sessions</div>
            </div>
            <div className="history-stat-card">
              <div className="history-stat-value">{stats.completedCount}</div>
              <div className="history-stat-label">Completed interviews</div>
            </div>
            <div className="history-stat-card">
              <div className="history-stat-value">{stats.avg !== null ? `${stats.avg}/100` : "n/a"}</div>
              <div className="history-stat-label">Average evaluation score</div>
            </div>
          </div>
        )}

        {loading ? (
          <div className="history-loading">Loading session history...</div>
        ) : error ? (
          <div className="history-error">{error}</div>
        ) : sessions.length === 0 ? (
          <div className="history-empty">
            <p>No past interviews recorded yet.</p>
            <button type="button" className="primary-button" onClick={onBack}>
              Start your first interview
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="history-empty">
            <p>No sessions match "{query}".</p>
          </div>
        ) : (
          <div className="history-table-wrap">
            <table className="history-table">
              <thead>
                <tr>
                  <th>Assessment</th>
                  <th>Role</th>
                  <th>Stage</th>
                  <th>Started</th>
                  <th className="align-right">Score</th>
                  <th className="align-right" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const scoreCls =
                    typeof s.overall_score === "number"
                      ? s.overall_score >= 75
                        ? "good"
                        : s.overall_score >= 50
                          ? "warn"
                          : "poor"
                      : "";
                  const isCompleted = s.phase === "completed" || s.ended_at !== null;
                  return (
                    <tr
                      key={s.id}
                      className="history-row"
                      onClick={() => onSelectSession(s.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelectSession(s.id);
                        }
                      }}
                      tabIndex={0}
                    >
                      <td className="history-cell-prompt">
                        <div className="history-prompt-text">
                          {s.question_prompt.length > 120
                            ? `${s.question_prompt.slice(0, 120)}...`
                            : s.question_prompt}
                        </div>
                      </td>
                      <td className="history-cell-nowrap">
                        {s.candidate_profile?.target_role ? (
                          <span className="history-pill role">
                            {formatRole(s.candidate_profile.target_role)}
                          </span>
                        ) : (
                          <span className="history-muted">—</span>
                        )}
                      </td>
                      <td className="history-cell-nowrap">
                        <span className={`history-pill ${isCompleted ? "done" : "stage"}`}>
                          {isCompleted ? "Completed" : formatPhase(s.phase)}
                        </span>
                      </td>
                      <td className="history-cell-nowrap mono history-cell-date">
                        {new Date(s.started_at * 1000).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="history-cell-nowrap align-right">
                        {typeof s.overall_score === "number" ? (
                          <span className={`score-grade-pill ${scoreCls} mono`}>
                            {s.overall_score}/100
                          </span>
                        ) : (
                          <span className="history-muted mono">—</span>
                        )}
                      </td>
                      <td className="history-cell-nowrap align-right">
                        <div className="history-row-actions">
                          {!isCompleted && onResumeSession && (
                            <button
                              type="button"
                              className="btn-resume-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                onResumeSession(s.id);
                              }}
                              title="Resume this interview"
                            >
                              Resume
                            </button>
                          )}
                          <button
                            type="button"
                            className={`history-delete-btn ${confirmDeleteId === s.id ? "confirm" : ""}`}
                            onClick={(e) => handleDelete(s.id, e)}
                            onBlur={() => setConfirmDeleteId((prev) => (prev === s.id ? null : prev))}
                            title={confirmDeleteId === s.id ? "Click again to confirm deletion" : "Delete session"}
                            aria-label={confirmDeleteId === s.id ? "Confirm delete session" : "Delete session"}
                          >
                            {confirmDeleteId === s.id ? "Confirm?" : "Delete"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
