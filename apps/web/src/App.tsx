import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchApiKeyStatus,
  fetchCurrentUser,
  fetchProviders,
  generateQuestion,
  logoutAccount,
  saveAccountProfile,
  type ApiKeyStatus,
  type AuthUser,
  type ProviderInfo,
} from "./api/client";
import { ApiKeyManager } from "./components/ApiKeyManager";
import { AuthModal } from "./components/AuthModal";
import { getSavedActiveSessionId, useInterviewSession } from "./hooks/useInterviewSession";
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
  clearLegacySavedProfile,
  type CandidateProfileData,
} from "./components/ProfileForm";

type VoiceMode = "push_to_talk" | "auto";
type AppScreen = "onboarding" | "start" | "interview" | "report" | "history" | "replay";

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatRole(role: string): string {
  return role.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const SESSION_STAGES = [
  { code: "01", title: "Requirements", duration: "~5 min", desc: "Scope, SLAs, QPS, and constraints" },
  { code: "02", title: "High-level design", duration: "~10 min", desc: "Core architecture on live canvas" },
  { code: "03", title: "Deep dive", duration: "~15 min", desc: "Data models, scaling, bottlenecks" },
  { code: "04", title: "Follow-up & wrap", duration: "~5 min", desc: "Failure modes, observability, review" },
];

export default function App() {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [assignedQuestion, setAssignedQuestion] = useState("");
  const [domainFocus, setDomainFocus] = useState<string | null>(null);
  const [loadingQuestion, setLoadingQuestion] = useState(false);
  const [questionError, setQuestionError] = useState<string | null>(null);

  const [providerId, setProviderId] = useState<string | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceMode>("push_to_talk");
  const [startWithVoice, setStartWithVoice] = useState(false);
  const [profile, setProfile] = useState<CandidateProfileData | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [showFullIntake, setShowFullIntake] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [viewHistorySessionId, setViewHistorySessionId] = useState<string | null>(null);
  const [launcherNotice, setLauncherNotice] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [apiKeyStatus, setApiKeyStatus] = useState<ApiKeyStatus | null>(null);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<"login" | "register">("register");
  const [savingProfile, setSavingProfile] = useState(false);

  const assignedHistoryRef = useRef<string[]>([]);
  const fetchedProfileKeyRef = useRef<string | null>(null);
  const autoResumedRef = useRef(false);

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

  // Immediately silence TTS and stop microphone capture when rate-limited to prevent echo loops.
  useEffect(() => {
    if (!session.isRateLimited) return;
    playback.interrupt();
    vad.stop();
    pushToTalk.stopListening();
    setVoiceMode("push_to_talk");
  }, [session.isRateLimited]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshProviders = useCallback(() => {
    fetchProviders()
      .then((list) => {
        setProviders(list);
        const available = list.find((p) => p.is_available);
        setProviderId(available?.id ?? list[0]?.id);
      })
      .catch(() => setProviders([]));
  }, []);

  const refreshAccountScopedData = useCallback(() => {
    refreshProviders();
    fetchApiKeyStatus()
      .then(setApiKeyStatus)
      .catch(() => setApiKeyStatus(null));
  }, [refreshProviders]);

  useEffect(() => {
    refreshAccountScopedData();
    fetchCurrentUser()
      .then((user) => {
        if (user) {
          clearLegacySavedProfile();
          setAuthUser(user);
          if (user.profile) {
            setProfile(user.profile as CandidateProfileData);
          }
        }
      })
      .finally(() => setAuthLoading(false));
  }, [refreshAccountScopedData]);

  const handleAuthenticated = useCallback(
    (user: AuthUser) => {
      clearLegacySavedProfile();
      setAuthUser(user);
      if (user.profile) {
        setProfile(user.profile as CandidateProfileData);
        setShowFullIntake(false);
      }
      fetchedProfileKeyRef.current = null;
      refreshAccountScopedData();
    },
    [refreshAccountScopedData],
  );

  const handleLogout = useCallback(async () => {
    await logoutAccount();
    setAuthUser(null);
    setProfile(null);
    setShowFullIntake(false);
    setEditingProfile(false);
    fetchedProfileKeyRef.current = null;
    refreshAccountScopedData();
  }, [refreshAccountScopedData]);

  const handleApiKeyChange = useCallback(
    (next: ApiKeyStatus) => {
      setApiKeyStatus(next);
      refreshProviders();
    },
    [refreshProviders],
  );

  const handleResumeSession = useCallback(
    async (targetSessionId: string) => {
      setLauncherNotice(null);
      setStarting(true);
      try {
        playback.setMuted(true);
        setShowHistory(false);
        setViewHistorySessionId(null);
        setShowFullIntake(false);
        setEditingProfile(false);
        await session.resume(
          targetSessionId,
          {
            onAudioStart: playback.onAudioStart,
            onAudioChunk: playback.onAudioChunk,
            onAudioEnd: playback.onAudioEnd,
            onInterrupt: playback.interrupt,
          },
          false,
        );
      } catch (err) {
        setLauncherNotice(err instanceof Error ? err.message : "Could not resume session.");
      } finally {
        setStarting(false);
      }
    },
    [playback, session],
  );

  // Automatically restore an active incomplete session after an accidental page refresh.
  useEffect(() => {
    if (autoResumedRef.current || authLoading || !authUser) return;
    const activeId = getSavedActiveSessionId();
    if (!activeId) return;
    autoResumedRef.current = true;
    void handleResumeSession(activeId);
  }, [authLoading, authUser, handleResumeSession]);

  const screen: AppScreen = !profile || showFullIntake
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

  const assignProblemForProfile = useCallback(async (targetProfile: CandidateProfileData) => {
    setLoadingQuestion(true);
    setQuestionError(null);
    setLauncherNotice(null);
    try {
      const result = await generateQuestion(targetProfile, assignedHistoryRef.current);
      const q = (result.question ?? "").trim();
      if (!q) {
        setQuestionError("Received an empty problem brief. Click Retry assignment to fetch a new problem.");
        setAssignedQuestion("");
        setDomainFocus(null);
        return;
      }
      setAssignedQuestion(q);
      setDomainFocus(result.domain_focus);
      if (q) {
        assignedHistoryRef.current = [q, ...assignedHistoryRef.current.filter((x) => x !== q)].slice(0, 8);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not fetch an interview problem.";
      setQuestionError(msg);
      setAssignedQuestion("");
      setDomainFocus(null);
    } finally {
      setLoadingQuestion(false);
    }
  }, []);

  // Automatically fetch a fresh AI-assigned question whenever entering the briefing screen.
  useEffect(() => {
    if (screen !== "start" || !profile || !authUser || getSavedActiveSessionId()) return;
    const key = JSON.stringify({
      role: profile.target_role,
      yoe: profile.years_of_experience,
      stack: profile.current_tech_stack,
      tier: profile.target_company_tier,
    });
    if (fetchedProfileKeyRef.current === key && assignedQuestion) return;
    fetchedProfileKeyRef.current = key;
    void assignProblemForProfile(profile);
  }, [screen, profile, authUser, assignedQuestion, assignProblemForProfile]);

  useEffect(() => {
    if (screen !== "interview") {
      setElapsedSeconds(0);
      setConfirmEnd(false);
      return;
    }
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [screen]);

  const handleProfileComplete = async (nextProfile: CandidateProfileData) => {
    setLauncherNotice(null);
    if (!authUser) {
      setProfile(nextProfile);
      setAuthModalMode("register");
      setShowAuthModal(true);
      return;
    }
    setSavingProfile(true);
    try {
      const updatedUser = await saveAccountProfile(nextProfile, authUser.full_name ?? undefined);
      setAuthUser(updatedUser);
    } catch (err) {
      setLauncherNotice(err instanceof Error ? err.message : "Could not save profile to your account.");
      return;
    } finally {
      setSavingProfile(false);
    }
    setProfile(nextProfile);
    setEditingProfile(false);
    setShowFullIntake(false);
    fetchedProfileKeyRef.current = null;
    setAssignedQuestion("");
    setDomainFocus(null);
    setQuestionError(null);
  };

  const handleStart = async () => {
    if (!profile || !assignedQuestion.trim()) return;
    setLauncherNotice(null);
    setStarting(true);
    try {
      playback.setMuted(!startWithVoice);
      if (startWithVoice) {
        await vad.start();
        setVoiceMode("auto");
      }
      await session.begin(
        assignedQuestion,
        providerId,
        {
          onAudioStart: playback.onAudioStart,
          onAudioChunk: playback.onAudioChunk,
          onAudioEnd: playback.onAudioEnd,
          onInterrupt: playback.interrupt,
        },
        profile,
        startWithVoice,
      );
    } catch (err) {
      vad.stop();
      setLauncherNotice(err instanceof Error ? err.message : "Could not start session.");
    } finally {
      setStarting(false);
    }
  };

  const handleToggleSpeaker = () => {
    const nextMuted = !playback.isMuted;
    playback.setMuted(nextMuted);
    session.sendSpeakerPreference(!nextMuted);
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

  const handleGoToNewSession = () => {
    if (screen === "interview") return;
    vad.stop();
    playback.interrupt();
    session.resetSession();
    setShowHistory(false);
    setViewHistorySessionId(null);
    setShowFullIntake(false);
    setEditingProfile(false);
    // Force a fresh unique problem on the next briefing entry.
    fetchedProfileKeyRef.current = null;
    setAssignedQuestion("");
    setDomainFocus(null);
    setQuestionError(null);
    setLauncherNotice(null);
  };

  const handleOpenHistory = () => {
    if (screen === "interview") return;
    setViewHistorySessionId(null);
    setShowFullIntake(false);
    setShowHistory(true);
  };

  const screenLabel: Record<AppScreen, string> = {
    onboarding: "Candidate Intake",
    start: "Interview Briefing",
    interview: "Live Assessment",
    report: "Evaluation Scorecard",
    history: "Session Archive",
    replay: "Session Replay",
  };

  const activeReportId = viewHistorySessionId ?? session.reportId;

  return (
    <div className="app-shell">
      <header className="instrument-bar">
        <div className="topbar-left">
          <button
            type="button"
            className="brand"
            onClick={handleGoToNewSession}
            title={screen === "interview" ? "Sketchtect" : "Return to interview briefing"}
          >
            <span className="brand-mark" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="3" width="8" height="8" rx="1" />
                <rect x="13" y="13" width="8" height="8" rx="1" />
                <path d="M11 7h4a2 2 0 0 1 2 2v4" strokeLinecap="round" />
                <path d="M13 17H9a2 2 0 0 1-2-2v-4" strokeLinecap="round" />
              </svg>
            </span>
            <span>Sketchtect</span>
          </button>

          <span className="topbar-divider" aria-hidden="true" />

          <div className="topbar-context">
            <span className="topbar-badge">{screenLabel[screen]}</span>
            {screen === "interview" && (session.questionPrompt || assignedQuestion) && (
              <span
                className="topbar-prompt-preview"
                title={session.questionPrompt || assignedQuestion}
              >
                {session.questionPrompt || assignedQuestion}
              </span>
            )}
          </div>
        </div>

        <div className="topbar-right">
          {screen !== "interview" && (
            <>
              {profile && (
                <>
                  <button
                    type="button"
                    className={`nav-link-btn ${screen === "start" ? "active" : ""}`}
                    onClick={handleGoToNewSession}
                  >
                    New session
                  </button>
                  <button
                    type="button"
                    className={`nav-link-btn ${screen === "onboarding" ? "active" : ""}`}
                    onClick={() => {
                      setShowHistory(false);
                      setViewHistorySessionId(null);
                      setShowFullIntake(true);
                    }}
                  >
                    Candidate intake
                  </button>
                  <button
                    type="button"
                    className={`nav-link-btn ${screen === "history" || screen === "replay" ? "active" : ""}`}
                    onClick={handleOpenHistory}
                  >
                    History
                  </button>
                </>
              )}
              <button
                type="button"
                className={`nav-link-btn nav-key-btn ${apiKeyStatus?.has_user_key ? "active" : ""}`}
                onClick={() => {
                  if (!authUser) {
                    setAuthModalMode("register");
                    setShowAuthModal(true);
                    return;
                  }
                  setShowApiKeyModal(true);
                }}
                title="Configure your Groq API key (encrypted)"
              >
                <span className={`status-dot ${apiKeyStatus?.has_user_key ? "connected" : apiKeyStatus?.system_key_configured ? "connecting" : "error"}`} />
                {apiKeyStatus?.has_user_key ? "My API key" : "API key"}
              </button>
              <span className="topbar-divider" aria-hidden="true" />
              {authUser ? (
                <div className="account-chip">
                  <span className="account-email" title={authUser.email}>
                    {authUser.full_name || authUser.email}
                  </span>
                  <button type="button" className="btn-secondary-sm" onClick={() => void handleLogout()}>
                    Sign out
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-secondary-sm"
                  onClick={() => {
                    setAuthModalMode("login");
                    setShowAuthModal(true);
                  }}
                >
                  Sign in
                </button>
              )}
            </>
          )}

          {screen === "interview" && (
            <>
              <div className="session-timer mono" aria-label="Session elapsed time">
                {formatElapsed(elapsedSeconds)}
              </div>
              <div className="status-pill" aria-live="polite">
                <span className={`status-dot ${session.status}`} />
                {session.status}
              </div>
              {confirmEnd ? (
                <div className="end-confirm-group">
                  <span>End session?</span>
                  <button
                    type="button"
                    className="btn-danger-sm"
                    onClick={() => {
                      setConfirmEnd(false);
                      session.endSession();
                    }}
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="btn-secondary-sm"
                    onClick={() => setConfirmEnd(false)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-secondary-sm end-session-btn"
                  onClick={() => setConfirmEnd(true)}
                >
                  End interview
                </button>
              )}
            </>
          )}

          {screen === "report" && (
            <div className="status-pill">
              <span className="status-dot connected" />
              Completed
            </div>
          )}
        </div>
      </header>

      {screen === "interview" && <PhaseRail currentPhase={session.phase} />}

      {screen === "onboarding" ? (
        <main className="intake-screen">
          <div className="intake-page-header intake-header-split">
            <div>
              <h1>Candidate intake &amp; calibration</h1>
              <p>
                Import a resume to auto-populate the engineering dossier, or enter candidate details directly.
                Problems are assigned automatically from this profile.
              </p>
            </div>
            {!authUser && (
              <div className="intake-account-cta">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setAuthModalMode("login");
                    setShowAuthModal(true);
                  }}
                >
                  Sign in to load details
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setAuthModalMode("register");
                    setShowAuthModal(true);
                  }}
                >
                  Create account
                </button>
              </div>
            )}
          </div>
          <ProfileForm
            initialProfile={profile}
            onComplete={(p) => void handleProfileComplete(p)}
            onCancel={profile && showFullIntake ? () => setShowFullIntake(false) : undefined}
            saving={savingProfile}
            signedInEmail={authUser?.email ?? null}
            onRequestAccount={() => {
              setAuthModalMode("register");
              setShowAuthModal(true);
            }}
          />
        </main>
      ) : screen === "start" ? (
        <main className="briefing-screen">
          <div className="briefing-layout">
            {/* Left column: Read-only Candidate Dossier */}
            <aside className="briefing-dossier" aria-label="Candidate dossier">
              <div className="dossier-header">
                <div>
                  <div className="eyebrow">Candidate Dossier</div>
                  <h2 className="dossier-title">{formatRole(profile!.target_role)}</h2>
                </div>
                <span className="level-tag mono">{profile!.experience_level.toUpperCase()}</span>
              </div>

              {editingProfile ? (
                <ProfileForm
                  initialProfile={profile}
                  onComplete={handleProfileComplete}
                  onCancel={() => setEditingProfile(false)}
                  compact
                />
              ) : (
                <>
                  <dl className="dossier-table">
                    <div className="dossier-row">
                      <dt>Experience</dt>
                      <dd className="mono">{profile!.years_of_experience} years</dd>
                    </div>
                    {profile!.current_role_title && (
                      <div className="dossier-row">
                        <dt>Current title</dt>
                        <dd>{profile!.current_role_title}</dd>
                      </div>
                    )}
                    {profile!.target_company_tier && (
                      <div className="dossier-row">
                        <dt>Target bar</dt>
                        <dd>{profile!.target_company_tier}</dd>
                      </div>
                    )}
                    {profile!.target_package && (
                      <div className="dossier-row">
                        <dt>Compensation</dt>
                        <dd className="mono">{profile!.target_package}</dd>
                      </div>
                    )}
                  </dl>

                  {profile!.current_tech_stack.length > 0 && (
                    <div className="dossier-group">
                      <div className="field-label">Technical stack</div>
                      <div className="tag-list">
                        {profile!.current_tech_stack.map((t) => (
                          <span key={t} className="tag-item readonly">{t}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  {profile!.areas_of_strength && profile!.areas_of_strength.length > 0 && (
                    <div className="dossier-group">
                      <div className="field-label">Strengths</div>
                      <ul className="dossier-list">
                        {profile!.areas_of_strength.map((s) => <li key={s}>{s}</li>)}
                      </ul>
                    </div>
                  )}

                  {profile!.areas_to_improve && profile!.areas_to_improve.length > 0 && (
                    <div className="dossier-group">
                      <div className="field-label">Probe areas</div>
                      <ul className="dossier-list">
                        {profile!.areas_to_improve.map((s) => <li key={s}>{s}</li>)}
                      </ul>
                    </div>
                  )}

                  <div className="dossier-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setEditingProfile(true)}
                    >
                      Quick edit
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setShowFullIntake(true)}
                    >
                      Update resume
                    </button>
                  </div>
                </>
              )}
            </aside>

            {/* Right column: Automatically Assigned Interview Brief */}
            <section className="briefing-main">
              <div className="briefing-header">
                <div>
                  <div className="eyebrow">Assigned Assessment</div>
                  <h1>Pre-interview briefing</h1>
                  <p>
                    A tailored system design problem is selected automatically from the candidate dossier.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => profile && void assignProblemForProfile(profile)}
                  disabled={loadingQuestion}
                >
                  {loadingQuestion ? "Assigning..." : "Assign different problem"}
                </button>
              </div>

              <div className="assigned-brief-box" aria-live="polite">
                <div className="assigned-brief-meta">
                  <span className="brief-status-label">
                    <span className={`status-dot ${loadingQuestion ? "connecting" : questionError ? "error" : "connected"}`} />
                    {loadingQuestion
                      ? "Calibrating problem to profile..."
                      : questionError
                        ? "Assignment unavailable"
                        : "Assigned problem brief"}
                  </span>
                  {domainFocus && !loadingQuestion && (
                    <span className="domain-tag">{domainFocus}</span>
                  )}
                </div>

                {loadingQuestion ? (
                  <div className="brief-skeleton" aria-hidden="true">
                    <div className="skeleton-line wide" />
                    <div className="skeleton-line" />
                    <div className="skeleton-line short" />
                  </div>
                ) : questionError ? (
                  <div className="inline-alert warning" role="alert">
                    <strong>{questionError.includes("API limit") ? "API limit reached" : "Could not load brief"}</strong>
                    <span>{questionError}</span>
                    <button
                      type="button"
                      className="btn-secondary-sm"
                      onClick={() => profile && void assignProblemForProfile(profile)}
                    >
                      Retry assignment
                    </button>
                  </div>
                ) : (
                  <p className="assigned-brief-text">{assignedQuestion}</p>
                )}
              </div>

              <div className="session-structure">
                <div className="field-label">Session format (~35 minutes)</div>
                <div className="stage-grid">
                  {SESSION_STAGES.map((stage) => (
                    <div key={stage.code} className="stage-cell">
                      <div className="stage-cell-top">
                        <span className="stage-code mono">{stage.code}</span>
                        <span className="stage-duration mono">{stage.duration}</span>
                      </div>
                      <div className="stage-title">{stage.title}</div>
                      <div className="stage-desc">{stage.desc}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="briefing-config-grid">
                <div className="form-field">
                  <label htmlFor="provider-select" className="field-label">Model provider</label>
                  <select
                    id="provider-select"
                    className="enterprise-select"
                    value={providerId}
                    onChange={(e) => setProviderId(e.target.value)}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id} disabled={!p.is_available}>
                        {p.display_name} {p.is_local ? "(Local)" : "(Cloud API)"}
                        {!p.is_available ? " — unavailable" : ""}
                      </option>
                    ))}
                    {providers.length === 0 && <option>No providers reachable</option>}
                  </select>
                </div>

                <div className="form-field">
                  <span className="field-label">Initial interaction mode</span>
                  <div className="segmented-control" role="group" aria-label="Interaction mode">
                    <button
                      type="button"
                      id="mode-text"
                      className={`segmented-option ${!startWithVoice ? "active" : ""}`}
                      onClick={() => setStartWithVoice(false)}
                    >
                      Text + Diagram
                    </button>
                    <button
                      type="button"
                      id="mode-voice"
                      className={`segmented-option ${startWithVoice ? "active" : ""}`}
                      onClick={() => setStartWithVoice(true)}
                    >
                      Voice + Diagram
                    </button>
                  </div>
                </div>
              </div>

              <div className="briefing-apikey-wrap">
                {authUser ? (
                  <ApiKeyManager status={apiKeyStatus} onChange={handleApiKeyChange} />
                ) : (
                  <div className="inline-alert warning">
                    <strong>Sign in required for interviews &amp; BYOK</strong>
                    <span>Create an account or sign in to assign problems, save history, and store an encrypted API key.</span>
                  </div>
                )}
              </div>

              {launcherNotice && (
                <div className="inline-alert error" role="alert">
                  <strong>Unable to start session</strong>
                  <span>{launcherNotice}</span>
                </div>
              )}

              <div className="briefing-footer">
                <span className="footer-hint">
                  Speaker output and microphone can be toggled independently during the session.
                </span>
                <button
                  type="button"
                  className="btn-primary btn-lg"
                  onClick={handleStart}
                  disabled={starting || loadingQuestion || !assignedQuestion.trim()}
                >
                  {starting ? "Initializing session..." : "Begin interview"}
                </button>
              </div>
            </section>
          </div>
        </main>
      ) : screen === "history" ? (
        <HistoryView
          onSelectSession={(id) => setViewHistorySessionId(id)}
          onResumeSession={(id) => void handleResumeSession(id)}
          onBack={() => setShowHistory(false)}
        />
      ) : screen === "replay" ? (
        <SessionReplay sessionId={viewHistorySessionId!} onBack={() => setViewHistorySessionId(null)} />
      ) : screen === "report" ? (
        <ReportView
          sessionId={activeReportId!}
          onNewSession={handleGoToNewSession}
          apiKeyStatus={apiKeyStatus}
          onApiKeyChange={handleApiKeyChange}
        />
      ) : (
        <div className="workspace">
          <ChatPanel
            messages={session.messages}
            onSend={session.sendChatMessage}
            disabled={session.status !== "connected"}
            livePartialCaption={session.livePartialCaption}
            apiError={session.apiError}
            isRateLimited={session.isRateLimited}
            onDismissError={session.clearApiError}
            voiceMode={voiceMode}
            onToggleVoiceMode={toggleVoiceMode}
            voice={{
              isListening: voiceMode === "auto" ? vad.isSpeaking : pushToTalk.isListening,
              isAutoActive: vad.isActive,
              isSpeaking: playback.isSpeaking,
              isSpeakerMuted: playback.isMuted,
              onMicToggle: pushToTalk.toggleListening,
              onSpeakerToggle: handleToggleSpeaker,
            }}
          />
          <DiagramCanvas onChange={session.updateDiagram} initialDiagram={session.initialDiagram} />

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

      {showApiKeyModal && (
        <ApiKeyManager
          status={apiKeyStatus}
          onChange={handleApiKeyChange}
          variant="modal"
          onClose={() => setShowApiKeyModal(false)}
        />
      )}

      {showAuthModal && (
        <AuthModal
          initialMode={authModalMode}
          currentProfile={profile}
          onAuthenticated={handleAuthenticated}
          onClose={() => setShowAuthModal(false)}
        />
      )}
    </div>
  );
}
