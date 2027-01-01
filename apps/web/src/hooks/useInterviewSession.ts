import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectSessionSocket,
  resumeSessionApi,
  startSession,
  type SessionSocket,
  type CandidateProfilePayload,
} from "../api/client";
import type { DiagramEdge, DiagramNode, DiagramSnapshot } from "../../../../packages/diagram-schema/src/index";

export const ACTIVE_SESSION_STORAGE_KEY = "sketchtect_active_session_id";

function saveActiveSessionId(id: string | null) {
  try {
    if (id) sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, id);
    else sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

export function getSavedActiveSessionId(): string | null {
  try {
    return sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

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
  onInterrupt?: () => void;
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
  const [questionPrompt, setQuestionPrompt] = useState("");
  const [initialDiagram, setInitialDiagram] = useState<{
    version: number;
    nodes: DiagramNode[];
    edges: DiagramEdge[];
  } | null>(null);
  const [phase, setPhase] = useState<string>("introduction");
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [reportId, setReportId] = useState<string | null>(null);
  const [livePartialCaption, setLivePartialCaption] = useState("");
  const [activeChallenge, setActiveChallenge] = useState<ActiveCodeChallenge | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isRateLimited, setIsRateLimited] = useState(false);

  const socketRef = useRef<SessionSocket | null>(null);
  const socketOpenRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const pendingChatRef = useRef<string[]>([]);
  const speakerEnabledRef = useRef(false);
  const diagramDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const diagramVersionRef = useRef(0);

  const openSessionSocket = useCallback(
    (
      targetSessionId: string,
      voiceHandlers?: VoiceReplyHandlers,
      isResumeOnFirstOpen = false,
    ) => {
      intentionalCloseRef.current = false;
      reconnectAttemptRef.current = 0;
      let firstOpen = true;

      const openSocket = () => {
        let socket: SessionSocket;
        socket = connectSessionSocket(targetSessionId, {
          onOpen: () => {
            if (socketRef.current !== socket) return;
            socketOpenRef.current = true;
            reconnectAttemptRef.current = 0;
            setStatus("connected");
            socket.send({
              type: "session_ready",
              voice: speakerEnabledRef.current,
              resume: isResumeOnFirstOpen || !firstOpen,
            });
            firstOpen = false;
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
            } else if (msg.type === "reply_replace") {
              voiceHandlers?.onInterrupt?.();
              setMessages((prev) => {
                const idx = [...prev].reverse().findIndex((m) => m.source === "interviewer");
                if (idx === -1) {
                  return [...prev, { id: crypto.randomUUID(), source: "interviewer", text: msg.text }];
                }
                const targetIdx = prev.length - 1 - idx;
                return prev.map((m, i) =>
                  i === targetIdx ? { ...m, text: msg.text, streaming: false } : m,
                );
              });
            } else if (msg.type === "report_ready") {
              saveActiveSessionId(null);
              setReportId(msg.report_id);
              intentionalCloseRef.current = true;
              socket.close();
            } else if (msg.type === "error") {
              console.error("Session error:", msg.message);
              const rateLimit =
                msg.code === "rate_limit" ||
                /api limit|rate limit|quota|429/i.test(msg.message ?? "");
              setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
              if (rateLimit) {
                voiceHandlers?.onInterrupt?.();
                setIsRateLimited(true);
                setApiError("API limit reached. Retry after 24 hours.");
              } else {
                setApiError(msg.message || "Something went wrong. Please try again.");
              }
            }
          },
        });
        socketRef.current = socket;
      };

      openSocket();
    },
    [],
  );

  const begin = useCallback(
    async (
      nextQuestionPrompt: string,
      providerId?: string,
      voiceHandlers?: VoiceReplyHandlers,
      candidateProfile?: CandidateProfilePayload,
      voice?: boolean,
    ) => {
      setStatus("connecting");
      setApiError(null);
      setIsRateLimited(false);
      speakerEnabledRef.current = voice ?? false;
      try {
        const res = await startSession(nextQuestionPrompt, providerId, candidateProfile);
        saveActiveSessionId(res.session_id);
        setSessionId(res.session_id);
        setQuestionPrompt(nextQuestionPrompt);
        setInitialDiagram(null);
        diagramVersionRef.current = 0;
        setPhase(res.phase);
        setMessages([]);
        openSessionSocket(res.session_id, voiceHandlers, false);
      } catch (err) {
        setStatus("error");
        throw err;
      }
    },
    [openSessionSocket]
  );

  const resume = useCallback(
    async (
      targetSessionId: string,
      voiceHandlers?: VoiceReplyHandlers,
      voice = false,
    ) => {
      setStatus("connecting");
      setApiError(null);
      setIsRateLimited(false);
      speakerEnabledRef.current = voice;
      try {
        const res = await resumeSessionApi(targetSessionId);
        saveActiveSessionId(res.session_id);
        setSessionId(res.session_id);
        setQuestionPrompt(res.question_prompt);
        setPhase(res.phase);
        setReportId(null);
        setMessages(
          res.messages.map((m, idx) => ({
            id: `restored_${m.timestamp}_${idx}`,
            source: m.source === "interviewer" ? "interviewer" : "candidate",
            text: m.text,
          })),
        );
        if (res.diagram) {
          diagramVersionRef.current = res.diagram.version ?? 0;
          setInitialDiagram({
            version: res.diagram.version ?? 1,
            nodes: res.diagram.nodes as DiagramNode[],
            edges: res.diagram.edges as DiagramEdge[],
          });
        } else {
          diagramVersionRef.current = 0;
          setInitialDiagram(null);
        }
        openSessionSocket(res.session_id, voiceHandlers, true);
      } catch (err) {
        saveActiveSessionId(null);
        setStatus("idle");
        throw err;
      }
    },
    [openSessionSocket],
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
    saveActiveSessionId(null);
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

  const sendSpeakerPreference = useCallback((enabled: boolean) => {
    speakerEnabledRef.current = enabled;
    socketRef.current?.send({ type: "set_speaker", enabled });
  }, []);

  const submitCode = useCallback((code: string, language: string) => {
    socketRef.current?.send({ type: "code_submission", code, language });
    setActiveChallenge(null);
  }, []);

  const cancelCodeChallenge = useCallback(() => {
    setActiveChallenge(null);
  }, []);

  const clearApiError = useCallback(() => {
    setApiError(null);
  }, []);

  const resetSession = useCallback(() => {
    saveActiveSessionId(null);
    intentionalCloseRef.current = true;
    socketRef.current?.close();
    socketRef.current = null;
    socketOpenRef.current = false;
    if (diagramDebounceRef.current) clearTimeout(diagramDebounceRef.current);
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    pendingChatRef.current = [];
    diagramVersionRef.current = 0;
    setSessionId(null);
    setQuestionPrompt("");
    setInitialDiagram(null);
    setPhase("introduction");
    setStatus("idle");
    setMessages([]);
    setReportId(null);
    setLivePartialCaption("");
    setActiveChallenge(null);
    setApiError(null);
    setIsRateLimited(false);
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
    questionPrompt,
    initialDiagram,
    phase,
    status,
    messages,
    reportId,
    livePartialCaption,
    activeChallenge,
    apiError,
    isRateLimited,
    clearApiError,
    begin,
    resume,
    sendChatMessage,
    updateDiagram,
    endSession,
    sendVoiceTurnStart,
    sendVoiceTurnEnd,
    sendAudioChunk,
    sendInterrupt,
    sendSpeakerPreference,
    submitCode,
    cancelCodeChallenge,
    resetSession,
  };
}
