import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectSessionSocket,
  startSession,
  type SessionSocket,
  type CandidateProfilePayload,
} from "../api/client";
import type { DiagramSnapshot } from "../../../../packages/diagram-schema/src/index";

export type ConnectionStatus = "idle" | "connecting" | "connected" | "closed" | "error";

export interface TranscriptMessage {
  id: string;
  source: "interviewer" | "candidate";
  text: string;
  streaming?: boolean;
}

export interface VoiceReplyHandlers {
  onAudioStart: (text: string) => void;
  onAudioChunk: (data: ArrayBuffer) => void;
  onAudioEnd: () => void;
}

const DIAGRAM_DEBOUNCE_MS = 1500;
const MAX_SOCKET_RECONNECT_ATTEMPTS = 5;
const SOCKET_RECONNECT_BASE_MS = 750;

export interface ActiveCodeChallenge {
  prompt: string;
  language: string;
  challenge_index: number;
  starter_code: string;
}

export function useInterviewSession() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [phase, setPhase] = useState<string>("introduction");
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [reportId, setReportId] = useState<string | null>(null);
  const [livePartialCaption, setLivePartialCaption] = useState("");
  const [activeChallenge, setActiveChallenge] = useState<ActiveCodeChallenge | null>(null);

  const socketRef = useRef<SessionSocket | null>(null);
  const socketOpenRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const pendingChatRef = useRef<string[]>([]);
  const diagramDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const diagramVersionRef = useRef(0);

  const begin = useCallback(
    async (
      questionPrompt: string,
      providerId?: string,
      voiceHandlers?: VoiceReplyHandlers,
      candidateProfile?: CandidateProfilePayload,
    ) => {
      setStatus("connecting");
      try {
        const res = await startSession(questionPrompt, providerId, candidateProfile);
        setSessionId(res.session_id);
        setPhase(res.phase);
        setMessages([]);
        intentionalCloseRef.current = false;
        reconnectAttemptRef.current = 0;

        const openSocket = () => {
          let socket: SessionSocket;
          socket = connectSessionSocket(res.session_id, {
            onOpen: () => {
              if (socketRef.current !== socket) return;
              socketOpenRef.current = true;
              reconnectAttemptRef.current = 0;
              setStatus("connected");
              const queuedMessages = pendingChatRef.current.splice(0);
              queuedMessages.forEach((text) => socket.send({ type: "chat_message", text }));
            },
            onClose: () => {
              if (socketRef.current !== socket) return;
              socketOpenRef.current = false;
              if (intentionalCloseRef.current) {
                setStatus("closed");
                return;
              }
              if (reconnectAttemptRef.current >= MAX_SOCKET_RECONNECT_ATTEMPTS) {
                setStatus("error");
                return;
              }
              const attempt = reconnectAttemptRef.current++;
              const backoff = Math.min(SOCKET_RECONNECT_BASE_MS * 2 ** attempt, 10_000);
              const jitter = Math.floor(Math.random() * 250);
              setStatus("connecting");
              reconnectTimerRef.current = setTimeout(openSocket, backoff + jitter);
            },
            // A close event follows a WebSocket error in browsers. Keep the
            // visible state as "connecting" so the retry path is not hidden.
            onError: () => undefined,
            onAudioChunk: (data) => voiceHandlers?.onAudioChunk(data),
            onMessage: (msg) => {
            if (msg.type === "interviewer_message_chunk") {
              setMessages((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.source === "interviewer" && last.streaming) {
                  return [
                    ...prev.slice(0, -1),
                    { ...last, text: last.text + msg.text_chunk },
                  ];
                }
                return [
                  ...prev,
                  { id: crypto.randomUUID(), source: "interviewer", text: msg.text_chunk, streaming: true },
                ];
              });
            } else if (msg.type === "code_challenge") {
              setActiveChallenge({
                prompt: msg.prompt,
                language: msg.language,
                challenge_index: msg.challenge_index,
                starter_code: msg.starter_code,
              });
            } else if (msg.type === "phase_changed") {
              setPhase(msg.phase);
              setMessages((prev) =>
                prev.map((m) => (m.streaming ? { ...m, streaming: false } : m))
              );
            } else if (msg.type === "voice_transcript_final") {
              setLivePartialCaption("");
              setMessages((prev) => [...prev, { id: crypto.randomUUID(), source: "candidate", text: msg.text }]);
            } else if (msg.type === "voice_transcript_partial") {
              setLivePartialCaption(msg.text);
            } else if (msg.type === "interviewer_audio_start") {
              voiceHandlers?.onAudioStart(msg.text);
            } else if (msg.type === "interviewer_audio_end") {
              voiceHandlers?.onAudioEnd();
            } else if (msg.type === "reply_interrupted") {
              setMessages((prev) => prev.filter((m) => !m.streaming));
            } else if (msg.type === "report_ready") {
              setReportId(msg.report_id);
              intentionalCloseRef.current = true;
              socket.close();
            } else if (msg.type === "error") {
              console.error("Session error:", msg.message);
            }
            },
          });
          socketRef.current = socket;
        };

        openSocket();
      } catch (err) {
        setStatus("error");
        throw err;
      }
    },
    []
  );

  const sendChatMessage = useCallback((text: string) => {
    if (!text.trim()) return;
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), source: "candidate", text }]);
    if (socketRef.current && socketOpenRef.current) {
      socketRef.current.send({ type: "chat_message", text });
    } else {
      // Preserve a typed answer during a short reconnect rather than
      // silently dropping it. Voice audio is deliberately not queued:
      // replaying a partial recording would create an invalid turn.
      pendingChatRef.current.push(text);
    }
  }, []);

  /**
   * Called on every diagram edit. Debounced so the model does not get a
   * snapshot on every mouse movement, matching the "send after a short
   * pause in editing" behavior described in the design doc.
   */
  const updateDiagram = useCallback((snapshot: Omit<DiagramSnapshot, "version" | "timestamp">) => {
    if (diagramDebounceRef.current) clearTimeout(diagramDebounceRef.current);
    diagramDebounceRef.current = setTimeout(() => {
      if (!socketRef.current) return;
      diagramVersionRef.current += 1;
      const full: DiagramSnapshot = {
        ...snapshot,
        version: diagramVersionRef.current,
        timestamp: Date.now(),
      };
      socketRef.current.send({ type: "diagram_snapshot", snapshot_json: JSON.stringify(full) });
    }, DIAGRAM_DEBOUNCE_MS);
  }, []);

  const endSession = useCallback(() => {
    socketRef.current?.send({ type: "end_session" });
  }, []);

  const sendVoiceTurnStart = useCallback((sampleRate: number) => {
    socketRef.current?.send({ type: "voice_turn_start", sample_rate: sampleRate });
  }, []);

  const sendVoiceTurnEnd = useCallback(() => {
    socketRef.current?.send({ type: "voice_turn_end" });
  }, []);

  const sendAudioChunk = useCallback((data: ArrayBuffer) => {
    socketRef.current?.sendBytes(data);
  }, []);

  const sendInterrupt = useCallback(() => {
    socketRef.current?.send({ type: "interrupt" });
  }, []);

  const submitCode = useCallback((code: string, language: string) => {
    socketRef.current?.send({ type: "code_submission", code, language });
    setActiveChallenge(null);
  }, []);

  const cancelCodeChallenge = useCallback(() => {
    setActiveChallenge(null);
  }, []);

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      socketRef.current?.close();
      if (diagramDebounceRef.current) clearTimeout(diagramDebounceRef.current);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    };
  }, []);

  return {
    sessionId,
    phase,
    status,
    messages,
    reportId,
    livePartialCaption,
    activeChallenge,
    begin,
    sendChatMessage,
    updateDiagram,
    endSession,
    sendVoiceTurnStart,
    sendVoiceTurnEnd,
    sendAudioChunk,
    sendInterrupt,
    submitCode,
    cancelCodeChallenge,
  };
}
