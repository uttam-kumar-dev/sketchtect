import { useEffect, useRef, useState } from "react";
import type { TranscriptMessage } from "../hooks/useInterviewSession";

interface ChatPanelProps {
  messages: TranscriptMessage[];
  onSend: (text: string) => void;
  disabled: boolean;
  livePartialCaption?: string;
  voiceMode?: "push_to_talk" | "auto";
  onToggleVoiceMode?: () => void;
  voice?: {
    isListening: boolean;
    isAutoActive: boolean;
    isSpeaking: boolean;
    onMicToggle: () => void;
  };
}

export function ChatPanel({
  messages,
  onSend,
  disabled,
  livePartialCaption,
  voiceMode = "push_to_talk",
  onToggleVoiceMode,
  voice,
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const submit = () => {
    if (!draft.trim()) return;
    onSend(draft);
    setDraft("");
  };

  const isAuto = voiceMode === "auto";

  const autoStatusLabel = voice?.isSpeaking
    ? "Interviewer speaking, talk to interrupt"
    : voice?.isListening
      ? "Listening to you..."
      : "Listening for your voice";

  return (
    <div className="chat-panel">
      <div className="chat-scroll" ref={scrollRef}>
        {messages.map((m) => (
          <div key={m.id} className={`message-row ${m.source}`}>
            <span className="message-label">
              {m.source === "interviewer" ? "Interviewer" : "You"}
            </span>
            <div className={`message-bubble ${m.streaming ? "streaming" : ""}`}>{m.text}</div>
          </div>
        ))}
        {livePartialCaption && (
          <div className="message-row candidate">
            <span className="message-label">You (speaking)</span>
            <div className="message-bubble live-caption">{livePartialCaption}</div>
          </div>
        )}
      </div>

      {isAuto && (
        <div className="voice-auto-status">
          <span className={`voice-dot ${voice?.isSpeaking ? "ai" : voice?.isListening ? "candidate" : "idle"}`} />
          {autoStatusLabel}
        </div>
      )}

      <div className="chat-input-row">
        <textarea
          className="chat-input"
          rows={3}
          placeholder="Explain your design, or ask a clarifying question..."
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />

        {!isAuto && (
          <button
            className={`icon-button ${voice?.isListening ? "recording" : ""}`}
            disabled={disabled || voice?.isSpeaking}
            title={voice?.isListening ? "Stop recording and send" : "Start recording"}
            onClick={voice?.onMicToggle}
          >
            <MicIcon />
          </button>
        )}

        <button
          className={`icon-button mode-toggle ${isAuto ? "active" : ""}`}
          disabled={disabled}
          title={isAuto ? "Switch to push to talk" : "Switch to always-on voice"}
          onClick={onToggleVoiceMode}
        >
          <AutoIcon />
        </button>

        <button className="icon-button primary" onClick={submit} disabled={disabled} title="Send">
          <SendIcon />
        </button>
      </div>
    </div>
  );
}

function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M22 2 11 13" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M22 2 15 22l-4-9-9-4 20-7Z" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0M12 19v3" strokeLinecap="round" />
    </svg>
  );
}

function AutoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M2 12h4l2-7 4 14 2-7h4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
