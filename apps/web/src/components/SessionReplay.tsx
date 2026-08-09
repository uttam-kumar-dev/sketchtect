import { useEffect, useState } from "react";
import { fetchHistorySession, type HistorySessionDetail } from "../api/client";
import { ReportView } from "./ReportView";

interface SessionReplayProps {
  sessionId: string;
  onBack: () => void;
}

export function SessionReplay({ sessionId, onBack }: SessionReplayProps) {
  const [session, setSession] = useState<HistorySessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchHistorySession(sessionId).then(
      (value) => !cancelled && setSession(value),
      (reason) => !cancelled && setError(String(reason)),
    );
    return () => { cancelled = true; };
  }, [sessionId]);

  if (error) return <div className="history-error">{error}</div>;
  if (!session) return <div className="history-loading">Loading interview replay...</div>;

  return <div className="history-view">
    <div className="history-header">
      <button className="icon-button" onClick={onBack}>←</button>
      <h2>Interview replay</h2>
    </div>
    <div className="history-replay-grid">
      <section className="history-replay-section">
        <h3>{session.question_prompt}</h3>
        <div className="chat-scroll replay-transcript">
          {session.messages.map((message, index) => (
            <div key={`${message.timestamp}-${index}`} className={`message-row ${message.source === "interviewer" ? "interviewer" : "candidate"}`}>
              <span className="message-label">{message.source === "interviewer" ? "Interviewer" : "You"}</span>
              <div className="message-bubble">{message.text}</div>
            </div>
          ))}
        </div>
      </section>
      <aside className="history-replay-section">
        <h3>Final diagram</h3>
        {session.diagram ? <>
          <p>{session.diagram.nodes.length} components, {session.diagram.edges.length} connections</p>
          <ul>{session.diagram.nodes.map((node) => <li key={node.id}>{node.label} <small>({node.type})</small></li>)}</ul>
        </> : <p>No diagram was saved for this interview.</p>}
        {session.code_submissions.length > 0 && <>
          <h3>LLD submissions</h3>
          {session.code_submissions.map((submission) => <details key={submission.submitted_at}>
            <summary>{submission.language}: {submission.prompt}</summary>
            <pre><code>{submission.code}</code></pre>
          </details>)}
        </>}
      </aside>
    </div>
    {session.report ? <ReportView sessionId={sessionId} /> : <p className="history-empty">No report was generated for this session.</p>}
  </div>;
}
