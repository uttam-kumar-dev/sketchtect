import { useEffect, useState } from "react";
import { fetchProviders, generateQuestion, type ProviderInfo } from "./api/client";
import { useInterviewSession } from "./hooks/useInterviewSession";
import { useVoiceCapture, useVoicePlayback } from "./hooks/useVoiceCapture";
import { useVoiceActivityDetection } from "./hooks/useVoiceActivityDetection";
import { PhaseRail } from "./components/PhaseRail";
import { ChatPanel } from "./components/ChatPanel";
import { DiagramCanvas } from "./components/DiagramCanvas";
import { ReportView } from "./components/ReportView";
import { HistoryView } from "./components/HistoryView";
import { SessionReplay } from "./components/SessionReplay";
import { CodeEditor } from "./components/CodeEditor";
import {
  ProfileForm,
  loadSavedProfile,
  type CandidateProfileData,
} from "./components/ProfileForm";

const DEFAULT_QUESTION =
  "Design a URL shortener that can handle 100 million new links a day.";

type VoiceMode = "push_to_talk" | "auto";
type AppScreen = "onboarding" | "start" | "interview" | "report" | "history" | "replay";

export default function App() {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [providerId, setProviderId] = useState<string | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceMode>("push_to_talk");
  const [profile, setProfile] = useState<CandidateProfileData | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [viewHistorySessionId, setViewHistorySessionId] = useState<string | null>(null);
  const [generatingQuestion, setGeneratingQuestion] = useState(false);

  const session = useInterviewSession();
  const playback = useVoicePlayback();

  const pushToTalk = useVoiceCapture({
    onAudioChunk: session.sendAudioChunk,
    onTurnStart: session.sendVoiceTurnStart,
    onTurnEnd: session.sendVoiceTurnEnd,
  });

  const vad = useVoiceActivityDetection({
    onAudioChunk: session.sendAudioChunk,
    onTurnStart: session.sendVoiceTurnStart,
    onTurnEnd: session.sendVoiceTurnEnd,
    onBargeIn: () => {
      playback.interrupt();
      session.sendInterrupt();
    },
  });

  useEffect(() => {
    vad.setAiSpeaking(playback.isSpeaking);
  }, [playback.isSpeaking, vad]);

  useEffect(() => {
    fetchProviders()
      .then((list) => {
        setProviders(list);
        // Do not automatically select a local provider merely because it
        // exists: an Ollama entry can be configured but unreachable while
        // a hosted provider (Groq) is ready to answer the interview.
        const available = list.find((p) => p.is_available);
        setProviderId(available?.id ?? list[0]?.id);
      })
      .catch(() => setProviders([]));
  }, []);

  // Load saved profile on mount
  useEffect(() => {
    const saved = loadSavedProfile();
    if (saved) setProfile(saved);
  }, []);

  const handleProfileComplete = (p: CandidateProfileData) => {
    setProfile(p);
    setEditingProfile(false);
  };

  const handleStart = async () => {
    if (!profile) return;
    setStarting(true);
    try {
      await session.begin(
        question,
        providerId,
        {
          onAudioStart: playback.onAudioStart,
          onAudioChunk: playback.onAudioChunk,
          onAudioEnd: playback.onAudioEnd,
        },
        profile,
      );
    } finally {
      setStarting(false);
    }
  };

  const handleGenerateQuestion = async () => {
    if (!profile) return;
    setGeneratingQuestion(true);
    try {
      setQuestion(await generateQuestion(profile));
    } finally {
      setGeneratingQuestion(false);
    }
  };

  const toggleVoiceMode = async () => {
    if (voiceMode === "push_to_talk") {
      await vad.start();
      setVoiceMode("auto");
    } else {
      vad.stop();
      setVoiceMode("push_to_talk");
    }
  };

  // Determine current screen
  const screen: AppScreen = !profile
    ? "onboarding"
    : viewHistorySessionId !== null
    ? "replay"
    : showHistory
    ? "history"
    : session.reportId !== null
    ? "report"
    : session.sessionId !== null
    ? "interview"
    : "start";

  const activeReportId = viewHistorySessionId ?? session.reportId;

  return (
    <div className="app-shell">
      <div className="instrument-bar">
        <div className="brand">
          <span className="brand-mark" />
          Sketchtect
        </div>
        {screen === "interview" && (
          <button className="end-session-button" onClick={session.endSession}>
            End interview
          </button>
        )}
        {(screen === "interview" || screen === "report") && (
          <div className="status-pill">
            <span className={`status-dot ${session.status}`} />
            {session.status}
          </div>
        )}
      </div>

      {screen === "interview" && <PhaseRail currentPhase={session.phase} />}

      {screen === "onboarding" ? (
        <div className="onboarding-screen">
          <div className="onboarding-container">
            <div className="onboarding-hero">
              <div className="onboarding-icon">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--accent-blueprint)" strokeWidth="1.5">
                  <path d="M12 2L2 7l10 5 10-5-10-5Z" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="m2 17 10 5 10-5" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="m2 12 10 5 10-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h1 className="onboarding-title">Welcome to Sketchtect</h1>
              <p className="onboarding-subtitle">
                AI-powered system design interview practice. Let's set up your profile
                so the interviewer knows how to calibrate for your level.
              </p>
            </div>
            <ProfileForm onComplete={handleProfileComplete} />
          </div>
        </div>
      ) : screen === "start" ? (
        <div className="start-screen">
          <div className="start-layout">
            {/* Profile summary card */}
            <aside className="start-card profile-summary-card">
              <div className="profile-summary-header">
                <h2>Your profile</h2>
                <button
                  className="edit-profile-btn"
                  onClick={() => setEditingProfile(!editingProfile)}
                >
                  {editingProfile ? "Close" : "Edit"}
                </button>
              </div>
              {editingProfile ? (
                <ProfileForm
                  initialProfile={profile}
                  onComplete={handleProfileComplete}
                />
              ) : (
                <div className="profile-summary-body">
                  <div className="profile-summary-row">
                    <span className="profile-summary-label">Experience</span>
                    <span className="profile-summary-value">
                      {profile!.years_of_experience} YOE ({profile!.experience_level})
                    </span>
                  </div>
                  <div className="profile-summary-row">
                    <span className="profile-summary-label">Target role</span>
                    <span className="profile-summary-value">{profile!.target_role.replace(/_/g, " ")}</span>
                  </div>
                  {profile!.current_role_title && (
                    <div className="profile-summary-row">
                      <span className="profile-summary-label">Current role</span>
                      <span className="profile-summary-value">{profile!.current_role_title}</span>
                    </div>
                  )}
                  {profile!.current_tech_stack.length > 0 && (
                    <div className="profile-summary-row">
                      <span className="profile-summary-label">Tech stack</span>
                      <div className="profile-summary-tags">
                        {profile!.current_tech_stack.map((t) => (
                          <span key={t} className="tech-tag small">{t}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  {profile!.target_company_tier && (
                    <div className="profile-summary-row">
                      <span className="profile-summary-label">Target</span>
                      <span className="profile-summary-value">
                        {profile!.target_company_tier}
                        {profile!.target_package ? ` / ${profile!.target_package}` : ""}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </aside>

            {/* Interview start card */}
            <div className="start-card interview-start-card">
              <h1>Start a new interview</h1>
              <p>Pick a model provider and a prompt, or use the default question.</p>

              <label className="field-label">Question</label>
              <textarea
                className="question-composer"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Describe the system you want to design..."
              />
              <div className="start-utility-row">
                <button className="secondary-button" onClick={handleGenerateQuestion} disabled={generatingQuestion}>
                  <span aria-hidden="true">✦</span>
                  {generatingQuestion ? "Generating..." : "Generate for my profile"}
                </button>
                <button className="secondary-button" onClick={() => setShowHistory(true)} disabled={starting}>
                  <span aria-hidden="true">◷</span>
                  History
                </button>
              </div>

              <label className="field-label">Model provider</label>
              <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                {providers.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.is_available}>
                    {p.display_name} {p.is_local ? "(local)" : "(API)"}{!p.is_available ? " — unavailable" : ""}
                  </option>
                ))}
                {providers.length === 0 && <option>No providers reachable</option>}
              </select>

              <div className="profile-nav-row">
                <button className="primary-button" onClick={handleStart} disabled={starting}>
                  {starting ? "Starting..." : "Start interview"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : screen === "history" ? (
        <HistoryView 
          onSelectSession={(id) => setViewHistorySessionId(id)}
          onBack={() => setShowHistory(false)}
        />
      ) : screen === "replay" ? (
        <SessionReplay sessionId={viewHistorySessionId!} onBack={() => setViewHistorySessionId(null)} />
      ) : screen === "report" ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {viewHistorySessionId && (
            <div className="instrument-bar" style={{ justifyContent: 'flex-start' }}>
              <button className="icon-button" onClick={() => setViewHistorySessionId(null)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M19 12H5M12 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <span className="brand" style={{ marginLeft: 8 }}>Back to History</span>
            </div>
          )}
          <ReportView sessionId={activeReportId!} />
        </div>
      ) : (
        <div className="workspace">
          <ChatPanel
            messages={session.messages}
            onSend={session.sendChatMessage}
            disabled={session.status !== "connected"}
            livePartialCaption={session.livePartialCaption}
            voiceMode={voiceMode}
            onToggleVoiceMode={toggleVoiceMode}
            voice={{
              isListening: voiceMode === "auto" ? vad.isSpeaking : pushToTalk.isListening,
              isAutoActive: vad.isActive,
              isSpeaking: playback.isSpeaking,
              onMicToggle: pushToTalk.toggleListening,
            }}
          />
          <DiagramCanvas onChange={session.updateDiagram} />
          
          {session.activeChallenge && (
            <CodeEditor
              prompt={session.activeChallenge.prompt}
              language={session.activeChallenge.language}
              defaultCode={session.activeChallenge.starter_code}
              onSubmit={session.submitCode}
              onCancel={session.cancelCodeChallenge}
            />
          )}
        </div>
      )}
    </div>
  );
}
