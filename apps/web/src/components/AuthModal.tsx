import { useState } from "react";
import {
  loginAccount,
  registerAccount,
  type AuthUser,
  type CandidateProfilePayload,
} from "../api/client";

interface AuthModalProps {
  initialMode?: "login" | "register";
  currentProfile?: CandidateProfilePayload | null;
  onAuthenticated: (user: AuthUser) => void;
  onClose: () => void;
}

export function AuthModal({
  initialMode = "register",
  currentProfile,
  onAuthenticated,
  onClose,
}: AuthModalProps) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim()) {
      setError("Please enter your email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }
    if (mode === "register" && password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }

    setBusy(true);
    try {
      const res =
        mode === "register"
          ? await registerAccount({
              email,
              password,
              full_name: fullName.trim() || undefined,
              candidate_profile: currentProfile ?? null,
            })
          : await loginAccount(email, password);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="code-editor-overlay" role="dialog" aria-modal="true" aria-label="Account sign in">
      <div className="auth-modal">
        <div className="code-editor-header">
          <div>
            <h3>{mode === "register" ? "Create account" : "Sign in"}</h3>
            <p>
              {mode === "register"
                ? "Save your dossier and API key settings to the database. No email verification required."
                : "Load your saved candidate dossier and settings from any browser."}
            </p>
          </div>
          <button type="button" className="btn-secondary-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "register"}
            className={`auth-tab ${mode === "register" ? "active" : ""}`}
            onClick={() => {
              setMode("register");
              setError(null);
            }}
          >
            Create account
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            className={`auth-tab ${mode === "login" ? "active" : ""}`}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            Sign in
          </button>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          {mode === "register" && (
            <div className="form-field">
              <label className="field-label" htmlFor="auth-name">Full name (optional)</label>
              <input
                id="auth-name"
                className="enterprise-input"
                placeholder="e.g. Jordan Lee"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                autoComplete="name"
              />
            </div>
          )}

          <div className="form-field">
            <label className="field-label" htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              className="enterprise-input"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setError(null);
              }}
              autoComplete="email"
              required
            />
          </div>

          <div className="form-field">
            <label className="field-label" htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              className="enterprise-input"
              placeholder={mode === "register" ? "At least 6 characters" : "Your password"}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError(null);
              }}
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              required
            />
          </div>

          {mode === "register" && currentProfile && (
            <div className="inline-alert success" role="status">
              <span>Your current candidate dossier will be saved to this account immediately.</span>
            </div>
          )}

          {error && (
            <div className="inline-alert error" role="alert">
              <span>{error}</span>
            </div>
          )}

          <div className="auth-footer">
            <span className="footer-hint">Passwords are hashed securely in the database.</span>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy
                ? mode === "register"
                  ? "Creating..."
                  : "Signing in..."
                : mode === "register"
                  ? "Create account & save"
                  : "Sign in"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
