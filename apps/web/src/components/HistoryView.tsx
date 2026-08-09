import { useEffect, useState } from "react";
import { fetchHistory, deleteHistorySession, type HistorySession } from "../api/client";

interface HistoryViewProps {
  onSelectSession: (sessionId: string) => void;
  onBack: () => void;
}

export function HistoryView({ onSelectSession, onBack }: HistoryViewProps) {
  const [sessions, setSessions] = useState<HistorySession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
    if (!confirm("Delete this interview record?")) return;
    try {
      await deleteHistorySession(id);
      await loadHistory();
    } catch (err) {
      alert("Failed to delete: " + err);
    }
  };

  return (
    <div className="history-view">
      <div className="history-header">
        <button className="icon-button" onClick={onBack}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M19 12H5M12 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <h2>Interview History</h2>
      </div>

      {loading ? (
        <div className="history-loading">Loading history...</div>
      ) : error ? (
        <div className="history-error">{error}</div>
      ) : sessions.length === 0 ? (
        <div className="history-empty">
          <p>No past interviews found.</p>
          <button className="primary-button" onClick={onBack}>Start an interview</button>
        </div>
      ) : (
        <div className="history-list">
          {sessions.map((s) => (
            <div key={s.id} className="history-card" onClick={() => onSelectSession(s.id)}>
              <div className="history-card-header">
                <span className="history-date">
                  {new Date(s.started_at * 1000).toLocaleString(undefined, {
                    month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
                  })}
                </span>
                <button className="history-delete" onClick={(e) => handleDelete(s.id, e)}>
                  &times;
                </button>
              </div>
              <div className="history-prompt">
                {s.question_prompt.length > 120
                  ? s.question_prompt.substring(0, 120) + "..."
                  : s.question_prompt}
              </div>
              <div className="history-meta">
                <span className="history-tag provider">{s.provider_id}</span>
                {s.overall_score !== undefined ? (
                  <span className={`history-tag score ${s.overall_score >= 70 ? 'good' : s.overall_score >= 40 ? 'warn' : 'poor'}`}>
                    Score: {s.overall_score}/100
                  </span>
                ) : (
                  <span className="history-tag status">
                    {s.phase === "completed" ? "Completed (No Report)" : `In Progress: ${s.phase}`}
                  </span>
                )}
                {s.candidate_profile?.target_role && (
                  <span className="history-tag role">
                    {s.candidate_profile.target_role.replace(/_/g, " ")}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
