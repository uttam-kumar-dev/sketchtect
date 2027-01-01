import { useState } from "react";
import {
  deleteUserApiKey,
  saveUserApiKey,
  type ApiKeyStatus,
} from "../api/client";

interface ApiKeyManagerProps {
  status: ApiKeyStatus | null;
  onChange: (next: ApiKeyStatus) => void;
  variant?: "inline" | "modal";
  onClose?: () => void;
}

export function ApiKeyManager({
  status,
  onChange,
  variant = "inline",
  onClose,
}: ApiKeyManagerProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const hasUserKey = Boolean(status?.has_user_key);
  const activeSource = status?.active_source ?? "none";

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) {
      setError("Enter a valid Groq API key starting with gsk_.");
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const next = await saveUserApiKey(draft);
      setDraft("");
      setReveal(false);
      setEditing(false);
      onChange(next);
      setFeedback("Your API key is encrypted and active.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save API key.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const next = await deleteUserApiKey();
      setConfirmDelete(false);
      setEditing(false);
      onChange(next);
      setFeedback(
        next.system_key_configured
          ? "Removed your key. Switched back to the system API key."
          : "Removed your key.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove API key.");
    } finally {
      setBusy(false);
    }
  };

  const sourceLabel =
    activeSource === "user"
      ? `Using your key (${status?.key_hint ?? "saved"})`
      : activeSource === "system"
        ? "Using system API key"
        : "No Groq API key configured";

  const inner = (
    <div className={variant === "modal" ? "apikey-modal-body" : "apikey-inline-card"}>
      <div className="apikey-header-row">
        <div>
          <div className="apikey-title-row">
            <span className={`status-dot ${activeSource === "user" ? "connected" : activeSource === "system" ? "connecting" : "error"}`} />
            <span className="apikey-title">Groq API Key</span>
            <span className={`apikey-source-badge mono ${activeSource}`}>
              {activeSource === "user" ? "BYOK" : activeSource === "system" ? "SYSTEM" : "NONE"}
            </span>
          </div>
          <div className="apikey-subtitle mono">{sourceLabel}</div>
        </div>

        <div className="apikey-actions">
          {!editing && (
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={() => {
                setEditing(true);
                setError(null);
                setFeedback(null);
                setConfirmDelete(false);
              }}
              disabled={busy}
            >
              {hasUserKey ? "Edit key" : "Use my key"}
            </button>
          )}
          {hasUserKey && !editing && (
            <button
              type="button"
              className={`history-delete-btn ${confirmDelete ? "confirm" : ""}`}
              onClick={() => void handleDelete()}
              onBlur={() => setConfirmDelete(false)}
              disabled={busy}
            >
              {confirmDelete ? "Confirm delete?" : "Delete"}
            </button>
          )}
        </div>
      </div>

      {editing && (
        <form className="apikey-form" onSubmit={handleSave}>
          <label className="field-label" htmlFor={`byok-input-${variant}`}>
            Personal Groq API key (optional)
          </label>
          <div className="apikey-input-row">
            <input
              id={`byok-input-${variant}`}
              type={reveal ? "text" : "password"}
              className="enterprise-input mono"
              placeholder="gsk_..."
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setReveal((r) => !r)}
              aria-label={reveal ? "Hide API key" : "Show API key"}
            >
              {reveal ? "Hide" : "Show"}
            </button>
          </div>
          <div className="apikey-form-footer">
            <span className="footer-hint">
              Encrypted at rest in the database. Leave empty or delete to use the system key.
            </span>
            <div className="footer-actions">
              <button
                type="button"
                className="btn-secondary-sm"
                onClick={() => {
                  setEditing(false);
                  setDraft("");
                  setReveal(false);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy || !draft.trim()}>
                {busy ? "Encrypting..." : "Save encrypted key"}
              </button>
            </div>
          </div>
        </form>
      )}

      {error && <div className="inline-alert error" role="alert" style={{ marginTop: 10 }}>{error}</div>}
      {feedback && <div className="inline-alert success" role="status" style={{ marginTop: 10 }}>{feedback}</div>}

      <div className="apikey-security-note">
        <strong>Security reminder:</strong>{" "}
        {hasUserKey
          ? "Once your interview is finished, delete this key here and revoke or rotate it from your Groq dashboard."
          : "Your own key is stored encrypted and used in place of the system key. Always revoke or rotate temporary keys in your Groq dashboard after an interview."}
      </div>
    </div>
  );

  if (variant === "modal") {
    return (
      <div className="code-editor-overlay" role="dialog" aria-modal="true" aria-label="Manage Groq API key">
        <div className="apikey-modal">
          <div className="code-editor-header">
            <div>
              <h3>Bring Your Own API Key</h3>
              <p>Use your own Groq API key or fall back automatically to the system key.</p>
            </div>
            {onClose && (
              <button type="button" className="btn-secondary-sm" onClick={onClose}>
                Close
              </button>
            )}
          </div>
          {inner}
        </div>
      </div>
    );
  }

  return inner;
}
