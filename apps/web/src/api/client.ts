import type {
  ClientToServerMessage,
  ServerToClientMessage,
} from "../../../../packages/shared-types/src/index";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8000";
const WS_BASE = API_BASE.replace(/^http/, "ws");

export interface ProviderInfo {
  id: string;
  display_name: string;
  is_local: boolean;
  is_available: boolean;
}

export async function fetchProviders(): Promise<ProviderInfo[]> {
  const res = await fetch(`${API_BASE}/providers`);
  if (!res.ok) throw new Error(`Failed to load providers: ${res.status}`);
  return res.json();
}

export interface StartSessionResponse {
  session_id: string;
  phase: string;
  provider_id: string;
}

export interface CandidateProfilePayload {
  years_of_experience: number;
  experience_level: string;
  target_role: string;
  target_company_tier?: string;
  target_package?: string;
  current_tech_stack: string[];
  current_role_title?: string;
  areas_of_strength?: string[];
  areas_to_improve?: string[];
}

export async function startSession(
  questionPrompt: string,
  providerId?: string,
  candidateProfile?: CandidateProfilePayload,
): Promise<StartSessionResponse> {
  const res = await fetch(`${API_BASE}/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question_prompt: questionPrompt,
      provider_id: providerId ?? null,
      candidate_profile: candidateProfile ?? null,
    }),
  });
  if (!res.ok) throw new Error(`Failed to start session: ${res.status}`);
  return res.json();
}

export interface SessionSocketHandlers {
  onMessage: (msg: ServerToClientMessage) => void;
  onAudioChunk?: (data: ArrayBuffer) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onError?: () => void;
}

export interface SessionSocket {
  send: (msg: ClientToServerMessage) => void;
  sendBytes: (data: ArrayBuffer) => void;
  close: () => void;
}

/**
 * Opens the session WebSocket and returns a small typed wrapper. Server
 * message fields arrive as snake_case JSON from FastAPI. Audio replies
 * arrive as raw binary frames between interviewer_audio_start and
 * interviewer_audio_end JSON markers, routed to onAudioChunk instead of
 * onMessage.
 */
export function connectSessionSocket(
  sessionId: string,
  handlers: SessionSocketHandlers
): SessionSocket {
  const ws = new WebSocket(`${WS_BASE}/ws/sessions/${sessionId}`);
  ws.binaryType = "arraybuffer";

  ws.onopen = () => handlers.onOpen?.();
  ws.onclose = () => handlers.onClose?.();
  ws.onerror = () => handlers.onError?.();
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      handlers.onAudioChunk?.(event.data);
      return;
    }
    try {
      const parsed = JSON.parse(event.data) as ServerToClientMessage;
      handlers.onMessage(parsed);
    } catch {
      // ignore malformed frames rather than crashing the session
    }
  };

  return {
    send: (msg: ClientToServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    },
    sendBytes: (data: ArrayBuffer) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    },
    close: () => ws.close(),
  };
}

export interface CategoryScore {
  name: string;
  label: string;
  score: number;
  explanation: string;
}

export interface ThinkingTimeEntry {
  phase: string;
  question_index: number;
  seconds: number | null;
}

export interface PhaseDuration {
  phase: string;
  seconds: number;
}

export interface MetricsSummary {
  total_duration_seconds: number;
  phase_durations: PhaseDuration[];
  thinking_times: ThinkingTimeEntry[];
  average_thinking_time_seconds: number | null;
  diagram_edit_count: number;
  candidate_message_count: number;
  message_to_diagram_edit_ratio: number;
}

export interface InterviewReport {
  session_id: string;
  generated_at: number;
  overall_score: number;
  category_scores: CategoryScore[];
  summary: string;
  improvement_notes: string[];
  metrics: MetricsSummary;
  scoring_degraded: boolean;
}

/**
 * The report is generated in the background as soon as the session
 * ends, but it is not instant, so this retries briefly (the server
 * returns 409 while the session has not ended yet, which should not
 * happen given the calling order, but is handled the same way as
 * "not ready" for safety).
 */
export async function fetchReport(sessionId: string, maxAttempts = 20): Promise<InterviewReport> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await fetch(`${API_BASE}/sessions/${sessionId}/report`);
    if (res.ok) return res.json();
    if (res.status !== 409) throw new Error(`Failed to load report: ${res.status}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Report was not ready in time");
}

// --- History API --------------------------------------------------------

export interface HistorySession {
  id: string;
  question_prompt: string;
  provider_id: string;
  phase: string;
  started_at: number;
  ended_at: number | null;
  candidate_profile?: CandidateProfilePayload;
  overall_score?: number;
  summary?: string;
}

export interface HistoryMessage {
  source: "interviewer" | "candidate_typed" | "candidate_voice";
  text: string;
  timestamp: number;
}

export interface HistorySessionDetail extends HistorySession {
  messages: HistoryMessage[];
  diagram: { version: number; nodes: { id: string; type: string; label: string }[]; edges: { id: string; source: string; target: string; label?: string }[] } | null;
  report: InterviewReport | null;
  code_submissions: { challenge_index: number; prompt: string; language: string; code: string; submitted_at: number }[];
}

export async function fetchHistory(limit = 20, offset = 0): Promise<{ sessions: HistorySession[]; total: number }> {
  const res = await fetch(`${API_BASE}/history/sessions?limit=${limit}&offset=${offset}`);
  if (!res.ok) throw new Error("Failed to load history");
  return res.json();
}

export async function deleteHistorySession(sessionId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/history/sessions/${sessionId}`, { method: "DELETE" });
  if (!res.ok) throw new Error("Failed to delete session");
}

export async function fetchHistorySession(sessionId: string): Promise<HistorySessionDetail> {
  const res = await fetch(`${API_BASE}/history/sessions/${sessionId}`);
  if (!res.ok) throw new Error("Failed to load interview replay");
  return res.json();
}

export async function generateQuestion(profile: CandidateProfilePayload): Promise<string> {
  const res = await fetch(`${API_BASE}/questions/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      target_role: profile.target_role,
      years_of_experience: profile.years_of_experience,
      current_tech_stack: profile.current_tech_stack,
      difficulty_hint: profile.experience_level,
    }),
  });
  if (!res.ok) throw new Error("Failed to generate a question");
  const data = await res.json();
  return data.question;
}

export function reportExportUrl(sessionId: string): string {
  return `${API_BASE}/sessions/${sessionId}/report/export`;
}
