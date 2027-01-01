import { useEffect, useRef, useState } from "react";
import type { TranscriptMessage } from "../hooks/useInterviewSession";

interface ChatPanelProps {
  messages: TranscriptMessage[];
  onSend: (text: string) => void;
  disabled: boolean;
  livePartialCaption?: string;
  apiError?: string | null;
  isRateLimited?: boolean;
  onDismissError?: () => void;
  voiceMode?: "push_to_talk" | "auto";
  onToggleVoiceMode?: () => void;
  voice?: {
    isListening: boolean;
    isAutoActive: boolean;
    isSpeaking: boolean;
    isSpeakerMuted: boolean;
    onMicToggle: () => void;
    onSpeakerToggle: () => void;
  };
}

export function ChatPanel({
  messages,
  onSend,
  disabled,
  livePartialCaption,
  apiError,
  isRateLimited = false,
  onDismissError,
  voiceMode = "push_to_talk",
  onToggleVoiceMode,
  voice,
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, livePartialCaption]);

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
    <aside className="chat-panel" aria-label="Interview transcript">
      <div className="chat-panel-header">
        <div className="chat-panel-title">
          <span>Transcript</span>
        </div>
        <span className={`voice-mode-badge ${isAuto ? "auto" : ""}`}>
          {isAuto ? "Hands-Free VAD" : "Push-to-Talk"}
        </span>
      </div>

      <div className="chat-scroll" ref={scrollRef}>
        {messages.length === 0 && !livePartialCaption && (
          <div className="chat-empty-state">
            {disabled
              ? "Connecting to interviewer session..."
              : "The interviewer will open the session shortly. You can also send a message or start speaking."}
          </div>
        )}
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
        <div className="voice-auto-status" aria-live="polite">
          <span className={`voice-dot ${voice?.isSpeaking ? "ai" : voice?.isListening ? "candidate" : "idle"}`} />
          {autoStatusLabel}
        </div>
      )}

      {apiError && (
        <div className={`chat-api-alert ${isRateLimited ? "rate-limit" : ""}`} role="alert">
          <span>{apiError}</span>
          {onDismissError && (
            <button
              type="button"
              className="chat-api-alert-close"
              onClick={onDismissError}
              aria-label="Dismiss message"
            >
              ×
            </button>
          )}
        </div>
      )}

      <div className="chat-input-dock">
        <textarea
          className="chat-input"
          rows={3}
          placeholder={
            isRateLimited
              ? "API limit reached. Retry after 24 hours."
              : "Explain your design, trade-offs, or ask a clarifying question..."
          }
          value={draft}
          disabled={disabled || isRateLimited}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />

        <div className="chat-input-actions">
          <span className="chat-input-hint">Enter to send · Shift+Enter newline</span>
          <div className="chat-input-buttons">
            <button
              type="button"
              className={`icon-button speaker-toggle ${voice?.isSpeakerMuted ? "muted" : "active"}`}
              disabled={disabled}
              aria-pressed={!voice?.isSpeakerMuted}
              title={voice?.isSpeakerMuted ? "Unmute interviewer speaker" : "Mute interviewer speaker"}
              aria-label={voice?.isSpeakerMuted ? "Unmute interviewer speaker" : "Mute interviewer speaker"}
              onClick={voice?.onSpeakerToggle}
            >
              {voice?.isSpeakerMuted ? <SpeakerOffIcon /> : <SpeakerOnIcon />}
            </button>

            {!isAuto && (
              <button
                type="button"
                className={`icon-button ${voice?.isListening ? "recording" : ""}`}
                disabled={disabled || isRateLimited}
                title={voice?.isListening ? "Stop recording and send" : "Start voice recording"}
                aria-label={voice?.isListening ? "Stop recording and send" : "Start voice recording"}
                onClick={voice?.onMicToggle}
              >
                <MicIcon />
              </button>
            )}

            <button
              type="button"
              className={`icon-button mode-toggle ${isAuto ? "active" : ""}`}
              disabled={disabled || isRateLimited}
              title={isAuto ? "Switch to push-to-talk" : "Switch to hands-free voice"}
              aria-label={isAuto ? "Switch to push-to-talk" : "Switch to hands-free voice"}
              onClick={onToggleVoiceMode}
            >
              <AutoIcon />
            </button>

            <button
              type="button"
              className="icon-button primary"
              onClick={submit}
              disabled={disabled || isRateLimited || !draft.trim()}
              title="Send message"
              aria-label="Send message"
            >
              <SendIcon />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

function SendIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M22 2 11 13" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M22 2 15 22l-4-9-9-4 20-7Z" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0M12 19v3" strokeLinecap="round" />
    </svg>
  );
}

function AutoIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M2 12h4l2-7 4 14 2-7h4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SpeakerOnIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" strokeLinecap="round" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" strokeLinecap="round" />
    </svg>
  );
}

function SpeakerOffIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="23" y1="9" x2="17" y2="15" strokeLinecap="round" />
      <line x1="17" y1="9" x2="23" y2="15" strokeLinecap="round" />
    </svg>
  );
}
