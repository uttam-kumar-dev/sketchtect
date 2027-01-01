import { useEffect, useMemo, useState } from "react";
import ReactFlow, {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  type Edge,
  type Node,
  type NodeProps,
} from "reactflow";
import "reactflow/dist/style.css";
import { WireEdge } from "./WireEdge";
import { fetchHistorySession, type HistorySessionDetail } from "../api/client";
import { ReportView } from "./ReportView";

const NODE_COLORS: Record<string, string> = {
  client: "#4A4F4B",
  load_balancer: "#255E80",
  api_gateway: "#1B4D4B",
  service: "#5A4587",
  database: "#1E6B47",
  cache: "#9A6012",
  queue: "#9E3E26",
  cdn: "#8C3460",
  storage: "#4B5563",
  custom: "#6B706B",
};

const EDGE_COLOR = "#1B4D4B";

interface ReplayNodeData {
  label: string;
  type: string;
  notes?: string;
}

function ReplaySchemaNode({ data }: NodeProps<ReplayNodeData>) {
  const color = NODE_COLORS[data.type] ?? "#4A4F4B";
  const isCustom = data.type === "custom";
  return (
    <div className="schema-node replay-schema-node" style={{ borderColor: color }}>
      <Handle type="target" position={Position.Top} id="top" style={{ background: color, borderColor: color }} />
      <Handle type="target" position={Position.Left} id="left" style={{ background: color, borderColor: color }} />
      <div className="node-type" style={{ color }}>
        {isCustom ? "custom" : data.type.replace(/_/g, " ")}
      </div>
      <div className="node-label">{data.label}</div>
      {data.notes && data.notes !== data.label && (
        <div className="node-notes">{data.notes}</div>
      )}
      <Handle type="source" position={Position.Right} id="right" style={{ background: color, borderColor: color }} />
      <Handle type="source" position={Position.Bottom} id="bottom" style={{ background: color, borderColor: color }} />
    </div>
  );
}

const replayNodeTypes = { schema: ReplaySchemaNode };
const replayEdgeTypes = { wire: WireEdge };

interface SessionReplayProps {
  sessionId: string;
  onBack: () => void;
}

function formatPhase(phase: string): string {
  return phase.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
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
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const flowNodes: Node<ReplayNodeData>[] = useMemo(() => {
    if (!session?.diagram?.nodes) return [];
    return session.diagram.nodes.map((node, idx) => ({
      id: node.id,
      type: "schema",
      position:
        node.position && typeof node.position.x === "number" && typeof node.position.y === "number"
          ? node.position
          : { x: (idx % 3) * 210, y: Math.floor(idx / 3) * 110 },
      data: {
        label: node.label,
        type: node.type,
        notes: node.notes,
      },
      draggable: false,
      selectable: false,
      connectable: false,
    }));
  }, [session?.diagram]);

  const flowEdges: Edge[] = useMemo(() => {
    if (!session?.diagram?.edges) return [];
    const bySource = new Map<string, number>();
    const counts = new Map<string, number>();
    session.diagram.edges.forEach((edge) => {
      counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
    });
    return session.diagram.edges.map((edge) => {
      const isAsync = edge.kind === "async";
      const laneIndex = bySource.get(edge.source) ?? 0;
      bySource.set(edge.source, laneIndex + 1);
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: edge.label || undefined,
        type: "wire",
        data: {
          kind: edge.kind ?? "sync",
          route: "auto",
          laneIndex,
          laneCount: counts.get(edge.source) ?? 1,
        },
        animated: false,
        style: {
          stroke: EDGE_COLOR,
          strokeWidth: 1.6,
          strokeDasharray: isAsync ? "5 4" : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: EDGE_COLOR,
          width: 16,
          height: 16,
        },
      };
    });
  }, [session?.diagram]);

  if (error) {
    return (
      <main className="history-view">
        <div className="history-container">
          <div className="history-error">{error}</div>
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="history-view">
        <div className="history-container">
          <div className="history-loading">Loading interview replay...</div>
        </div>
      </main>
    );
  }

  const isCompleted = session.phase === "completed" || session.ended_at !== null;

  return (
    <main className="history-view">
      <div className="history-container replay-wide">
        <div className="history-header">
          <div className="history-title-group">
            <button type="button" className="icon-button" onClick={onBack} aria-label="Back to history">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M19 12H5M12 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <div>
              <h2>Session Replay</h2>
            </div>
          </div>
          <div className="replay-header-meta">
            <span className={`history-pill ${isCompleted ? "done" : "stage"}`}>
              {isCompleted ? "Completed" : formatPhase(session.phase)}
            </span>
            <span className="mono history-cell-date">
              {new Date(session.started_at * 1000).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </span>
          </div>
        </div>

        <section className="replay-prompt-card">
          <div className="field-label">Assigned problem brief</div>
          <p className="replay-prompt-text">{session.question_prompt}</p>
        </section>

        <div className="history-replay-grid">
          <section className="history-replay-section">
            <div className="replay-section-header">
              <h3>Transcript</h3>
              <span className="mono history-muted">{session.messages.length} messages</span>
            </div>
            <div className="chat-scroll replay-transcript">
              {session.messages.length === 0 ? (
                <div className="chat-empty-state">No transcript messages recorded.</div>
              ) : (
                session.messages.map((message, index) => (
                  <div
                    key={`${message.timestamp}-${index}`}
                    className={`message-row ${message.source === "interviewer" ? "interviewer" : "candidate"}`}
                  >
                    <span className="message-label">
                      {message.source === "interviewer" ? "Interviewer" : "You"}
                    </span>
                    <div className="message-bubble">{message.text}</div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="history-replay-section">
            <div className="replay-section-header">
              <h3>Architecture Snapshot</h3>
              {session.diagram && (
                <span className="mono history-muted">
                  {session.diagram.nodes.length} nodes · {session.diagram.edges.length} edges · v{session.diagram.version}
                </span>
              )}
            </div>
            {session.diagram && flowNodes.length > 0 ? (
              <div className="replay-diagram-canvas">
                <ReactFlow
                  nodes={flowNodes}
                  edges={flowEdges}
                  nodeTypes={replayNodeTypes}
                  edgeTypes={replayEdgeTypes}
                  fitView
                  fitViewOptions={{ padding: 0.2 }}
                  nodesDraggable={false}
                  nodesConnectable={false}
                  elementsSelectable={false}
                  zoomOnScroll
                  panOnDrag
                  proOptions={{ hideAttribution: true }}
                >
                  <Background variant={BackgroundVariant.Dots} gap={20} size={1.1} color="#ccc8bc" />
                  <Controls showInteractive={false} />
                </ReactFlow>
              </div>
            ) : (
              <div className="chat-empty-state">No diagram was saved for this interview.</div>
            )}

            {session.code_submissions.length > 0 && (
              <div className="replay-submissions">
                <h3 style={{ marginTop: 18 }}>LLD Code Submissions</h3>
                {session.code_submissions.map((submission) => (
                  <details key={submission.submitted_at} className="replay-code-details">
                    <summary>
                      <span className="inspector-badge">{submission.language}</span>
                      <span>{submission.prompt}</span>
                    </summary>
                    <pre>
                      <code>{submission.code}</code>
                    </pre>
                  </details>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="replay-report-wrap">
          {session.report ? (
            <ReportView sessionId={sessionId} embedded />
          ) : (
            <div className="history-empty">No evaluation report was generated for this session.</div>
          )}
        </div>
      </div>
    </main>
  );
}
