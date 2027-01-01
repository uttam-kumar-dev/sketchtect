/**
 * Types shared between the server and the web client.
 * Anything that crosses the WebSocket boundary should be typed here.
 */

export type InterviewPhase =
  | "introduction"
  | "requirements_gathering"
  | "high_level_design"
  | "deep_dive"
  | "follow_up"
  | "wrap_up"
  | "completed";

export type MessageSource = "candidate_typed" | "candidate_voice" | "interviewer";

export interface ChatMessage {
  id: string;
  sessionId: string;
  source: MessageSource;
  text: string;
  timestamp: number;
}

/**
 * Every event that can move the interview forward. The orchestrator
 * consumes these and the report engine replays them for the timeline.
 */
export type SessionEventType =
  | "session_started"
  | "question_asked"
  | "candidate_started_responding"
  | "candidate_message"
  | "diagram_changed"
  | "phase_changed"
  | "session_ended";

export interface SessionEvent {
  type: SessionEventType;
  sessionId: string;
  timestamp: number;
  payload?: Record<string, unknown>;
}

export interface InterviewSession {
  id: string;
  phase: InterviewPhase;
  startedAt: number;
  endedAt?: number;
  questionPrompt: string;
  modelProvider: string;
}

/**
 * Client to server messages over the gateway WebSocket.
 * Field names are snake_case on purpose, this is the literal JSON shape
 * the Python FastAPI backend expects (see apps/server/app/schemas/session.py).
 * Raw microphone audio itself is NOT sent as one of these, it goes as
 * raw binary WebSocket frames between voice_turn_start and voice_turn_end.
 */
export type ClientToServerMessage =
  | { type: "session_ready"; voice: boolean; resume?: boolean }
  | { type: "set_speaker"; enabled: boolean }
  | { type: "chat_message"; text: string }
  | { type: "diagram_snapshot"; snapshot_json: string }
  | { type: "voice_turn_start"; sample_rate: number }
  | { type: "voice_turn_end" }
  | { type: "interrupt" }
  | { type: "end_session" }
  | { type: "code_submission"; language: string; code: string }
  | { type: "candidate_profile"; profile: CandidateProfilePayload };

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

/**
 * Server to client messages over the gateway WebSocket.
 * Field names are snake_case to match what FastAPI/Pydantic serializes.
 * Synthesized reply audio itself is NOT one of these, it arrives as raw
 * binary frames between interviewer_audio_start and interviewer_audio_end.
 */
export type ServerToClientMessage =
  | { type: "interviewer_message"; text: string; phase: InterviewPhase }
  | { type: "interviewer_message_chunk"; text_chunk: string }
  | { type: "phase_changed"; phase: InterviewPhase }
  | { type: "report_ready"; report_id: string }
  | { type: "code_challenge"; prompt: string; language: string; challenge_index: number; starter_code: string }
  | { type: "error"; message: string; code?: string | null }
  | { type: "voice_transcript_partial"; text: string; language?: string | null; language_probability?: number | null }
  | { type: "voice_transcript_final"; text: string; language?: string | null; language_probability?: number | null }
  | { type: "interviewer_audio_start"; mime_type: string; text: string }
  | { type: "interviewer_audio_end" }
  | { type: "reply_interrupted" }
  | { type: "reply_replace"; text: string };
