import type {
  ClientToServerMessage,
  ServerToClientMessage,
} from "../../../../packages/shared-types/src/index";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8000";
const WS_BASE = API_BASE.replace(/^http/, "ws");

// Purge any legacy client-stored secrets so authentication relies strictly on HttpOnly cookies.
try {
  localStorage.removeItem("sketchtect_auth_token");
  localStorage.removeItem("sketchtect_client_id");
} catch {
  // ignore storage access errors
}

function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
  });
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string | null;
  profile: CandidateProfilePayload | null;
}

export interface AuthResponse {
  user: AuthUser;
}

async function readErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.detail === "string" && body.detail.trim()) return body.detail;
  } catch {
    // ignore non-JSON body
  }
  return fallback;
}

export async function registerAccount(payload: {
  email: string;
  password: string;
  full_name?: string;
  candidate_profile?: CandidateProfilePayload | null;
}): Promise<AuthResponse> {
  const res = await apiFetch("/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Could not create account."));
  }
  return (await res.json()) as AuthResponse;
}

export async function loginAccount(email: string, password: string): Promise<AuthResponse> {
  const res = await apiFetch("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Invalid email or password."));
  }
  return (await res.json()) as AuthResponse;
}

export async function logoutAccount(): Promise<void> {
  try {
    await apiFetch("/auth/logout", { method: "POST" });
  } catch {
    // ignore network error on logout
  }
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const res = await apiFetch("/auth/me");
  if (res.status === 401 || !res.ok) return null;
  const data = (await res.json()) as { user: AuthUser };
  return data.user;
}

export async function saveAccountProfile(
  profile: CandidateProfilePayload,
  fullName?: string,
): Promise<AuthUser> {
  const res = await apiFetch("/profile", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      candidate_profile: profile,
      full_name: fullName ?? null,
    }),
  });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Could not save profile."));
  }
  const data = (await res.json()) as { user: AuthUser };
  return data.user;
}

export interface ApiKeyStatus {
  has_user_key: boolean;
  key_hint: string | null;
  updated_at: number | null;
  system_key_configured: boolean;
  active_source: "user" | "system" | "none";
}

export async function fetchApiKeyStatus(): Promise<ApiKeyStatus | null> {
  const res = await apiFetch("/settings/api-key");
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Failed to load API key status: ${res.status}`);
  return res.json();
}

export async function saveUserApiKey(apiKey: string): Promise<ApiKeyStatus> {
  const res = await apiFetch("/settings/api-key", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: apiKey }),
  });
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, "Could not save API key."));
  }
  return res.json();
}

export async function deleteUserApiKey(): Promise<ApiKeyStatus> {
  const res = await apiFetch("/settings/api-key", { method: "DELETE" });
  if (!res.ok) throw new Error(await readErrorDetail(res, "Failed to delete API key."));
  return res.json();
}

export interface ProviderInfo {
  id: string;
  display_name: string;
  is_local: boolean;
  is_available: boolean;
}

export async function fetchProviders(): Promise<ProviderInfo[]> {
  const res = await apiFetch("/providers");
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

export interface ResumedSessionResponse {
  session_id: string;
  phase: string;
  provider_id: string | null;
  question_prompt: string;
  candidate_profile: CandidateProfilePayload | null;
  started_at: number;
  messages: HistoryMessage[];
  diagram: {
    version: number;
    timestamp?: number;
    nodes: {
      id: string;
      type: string;
      label: string;
      notes?: string;
      position: { x: number; y: number };
    }[];
    edges: {
      id: string;
      source: string;
      target: string;
      label?: string;
      kind?: string;
    }[];
  } | null;
}

export async function resumeSessionApi(sessionId: string): Promise<ResumedSessionResponse> {
  const res = await apiFetch(`/sessions/${sessionId}/resume`, {
    method: "POST",
  });
  if (!res.ok) {
    let detail = `Failed to resume session: ${res.status}`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === "string" && errBody.detail.trim()) {
        detail = errBody.detail;
      }
    } catch {
      // ignore non-JSON body
    }
    throw new ApiRequestError(detail, res.status);
  }
  return res.json();
}

export async function startSession(
  questionPrompt: string,
  providerId?: string,
  candidateProfile?: CandidateProfilePayload,
): Promise<StartSessionResponse> {
  const res = await apiFetch("/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question_prompt: questionPrompt,
      provider_id: providerId ?? null,
      candidate_profile: candidateProfile ?? null,
    }),
  });
  if (!res.ok) {
    let detail = res.status === 429
      ? "API limit reached. Retry after 24 hours."
      : `Failed to start session: ${res.status}`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === "string" && errBody.detail.trim()) {
        detail = errBody.detail;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(detail);
  }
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
    const res = await apiFetch(`/sessions/${sessionId}/report`);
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
  diagram: {
    version: number;
    nodes: {
      id: string;
      type: string;
      label: string;
      notes?: string;
      position?: { x: number; y: number };
    }[];
    edges: {
      id: string;
      source: string;
      target: string;
      label?: string;
      kind?: string;
    }[];
  } | null;
  report: InterviewReport | null;
  code_submissions: { challenge_index: number; prompt: string; language: string; code: string; submitted_at: number }[];
}

export async function fetchHistory(limit = 20, offset = 0): Promise<{ sessions: HistorySession[]; total: number }> {
  const res = await apiFetch(`/history/sessions?limit=${limit}&offset=${offset}`);
  if (!res.ok) throw new Error(await readErrorDetail(res, "Failed to load history"));
  return res.json();
}

export async function deleteHistorySession(sessionId: string): Promise<void> {
  const res = await apiFetch(`/history/sessions/${sessionId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await readErrorDetail(res, "Failed to delete session"));
}

export async function fetchHistorySession(sessionId: string): Promise<HistorySessionDetail> {
  const res = await apiFetch(`/history/sessions/${sessionId}`);
  if (!res.ok) throw new Error(await readErrorDetail(res, "Failed to load interview replay"));
  return res.json();
}

export async function downloadReportMarkdown(sessionId: string): Promise<void> {
  const res = await apiFetch(`/sessions/${sessionId}/report/export`);
  if (!res.ok) throw new Error(await readErrorDetail(res, "Failed to export report"));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `sketchtect-report-${sessionId.slice(0, 8)}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export interface GeneratedQuestionResult {
  question: string;
  saved_id: number | null;
  domain_focus: string | null;
}

export async function generateQuestion(
  profile: CandidateProfilePayload,
  excludeQuestions: string[] = [],
): Promise<GeneratedQuestionResult> {
  const res = await apiFetch("/questions/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      target_role: profile.target_role,
      years_of_experience: profile.years_of_experience,
      current_tech_stack: profile.current_tech_stack,
      difficulty_hint: profile.experience_level,
      target_company_tier: profile.target_company_tier ?? null,
      areas_of_strength: profile.areas_of_strength ?? [],
      areas_to_improve: profile.areas_to_improve ?? [],
      exclude_questions: excludeQuestions,
    }),
  });
  if (!res.ok) {
    let detail = res.status === 429
      ? "API limit reached. Retry after 24 hours."
      : "Failed to fetch an interview question";
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === "string" && errBody.detail.trim()) {
        detail = errBody.detail;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(detail);
  }
  return res.json();
}

export interface ParsedResumeResponse {
  profile: CandidateProfilePayload;
  filename: string;
  word_count: number;
  summary: string;
}

export class ApiRequestError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function uploadResume(file: File): Promise<ParsedResumeResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await apiFetch("/resume/parse", {
    method: "POST",
    body: formData,
  });
  if (!res.ok) {
    let detail = res.status === 429
      ? "API limit reached. Retry after 24 hours."
      : "Could not parse the uploaded resume.";
    let code: string | undefined;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === "string" && errBody.detail.trim()) {
        detail = errBody.detail;
      }
      if (typeof errBody?.code === "string") {
        code = errBody.code;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiRequestError(detail, res.status, code);
  }
  return res.json();
}

export function reportExportUrl(sessionId: string): string {
  return `${API_BASE}/sessions/${sessionId}/report/export`;
}
