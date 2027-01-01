import { useEffect, useRef, useState } from "react";
import { ApiRequestError, uploadResume } from "../api/client";

export interface CandidateProfileData {
  years_of_experience: number;
  experience_level: string;
  target_role: string;
  target_company_tier: string;
  target_package: string;
  current_tech_stack: string[];
  current_role_title: string;
  areas_of_strength: string[];
  areas_to_improve: string[];
}

const ROLES = [
  { value: "backend", label: "Backend Engineer" },
  { value: "frontend", label: "Frontend Engineer" },
  { value: "fullstack", label: "Full Stack Engineer" },
  { value: "devops", label: "DevOps / Platform Engineer" },
  { value: "data_engineer", label: "Data Engineer" },
  { value: "ml_engineer", label: "ML / AI Engineer" },
  { value: "architect", label: "Solution Architect" },
  { value: "sre", label: "Site Reliability Engineer (SRE)" },
  { value: "mobile", label: "Mobile Engineer" },
];

const COMPANY_TIERS = [
  "FAANG / Big Tech",
  "Tier 1 Startup (Series C+)",
  "Tier 2 Startup (Series A-B)",
  "Enterprise / MNC",
  "Mid-size Product Company",
  "Other",
];

const COMMON_TECH = [
  "Python", "Java", "Go", "TypeScript", "Rust", "C++", "C#",
  "Node.js", "React", "Next.js", "Spring Boot", "Django", "FastAPI",
  "PostgreSQL", "MySQL", "MongoDB", "Redis", "Elasticsearch",
  "Kafka", "RabbitMQ", "gRPC", "GraphQL", "REST",
  "Docker", "Kubernetes", "AWS", "GCP", "Azure", "Terraform",
  "Spark", "Airflow", "Flink", "Hadoop",
  "TensorFlow", "PyTorch", "Scikit-learn",
];

const ALLOWED_RESUME_ACCEPT = ".pdf,.docx,.txt,.md";
const MAX_CLIENT_BYTES = 5 * 1024 * 1024;

export function yoeToLevel(yoe: number): string {
  if (yoe <= 2) return "junior";
  if (yoe <= 5) return "mid";
  if (yoe <= 9) return "senior";
  if (yoe <= 14) return "staff";
  return "principal";
}

const STORAGE_KEY = "sketchtect_profile";

export function loadSavedProfile(): CandidateProfileData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as CandidateProfileData;
  } catch {
    return null;
  }
}

export function saveProfile(profile: CandidateProfileData): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
}

export function clearLegacySavedProfile(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

interface ProfileFormProps {
  initialProfile?: CandidateProfileData | null;
  onComplete: (profile: CandidateProfileData) => void;
  onCancel?: () => void;
  compact?: boolean;
  saving?: boolean;
  signedInEmail?: string | null;
  onRequestAccount?: () => void;
}

type UploadStatus =
  | { kind: "idle" }
  | { kind: "parsing"; filename: string; stage: number }
  | { kind: "success"; filename: string; summary: string; wordCount: number }
  | { kind: "error"; message: string; code?: string };

interface ResumePreview {
  filename: string;
  sizeLabel: string;
  kind: "pdf" | "text" | "docx";
  objectUrl?: string;
  textContent?: string;
}

const SCAN_STAGES = [
  "01 Reading document",
  "02 Screening security",
  "03 Extracting dossier",
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ProfileForm({
  initialProfile,
  onComplete,
  onCancel,
  compact = false,
  saving = false,
  signedInEmail = null,
  onRequestAccount,
}: ProfileFormProps) {
  const [yoe, setYoe] = useState(initialProfile?.years_of_experience ?? 3);
  const [role, setRole] = useState(initialProfile?.target_role ?? "backend");
  const [currentTitle, setCurrentTitle] = useState(initialProfile?.current_role_title ?? "");
  const [companyTier, setCompanyTier] = useState(initialProfile?.target_company_tier ?? "");
  const [targetPackage, setTargetPackage] = useState(initialProfile?.target_package ?? "");
  const [techStack, setTechStack] = useState<string[]>(initialProfile?.current_tech_stack ?? []);
  const [strengths, setStrengths] = useState<string[]>(initialProfile?.areas_of_strength ?? []);
  const [improvements, setImprovements] = useState<string[]>(initialProfile?.areas_to_improve ?? []);

  const [techInput, setTechInput] = useState("");
  const [strengthInput, setStrengthInput] = useState("");
  const [improveInput, setImproveInput] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);

  const [dragActive, setDragActive] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<UploadStatus>({ kind: "idle" });
  const [resumePreview, setResumePreview] = useState<ResumePreview | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string | null>(null);

  const revokePreviewUrl = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      revokePreviewUrl();
    };
  }, []);

  useEffect(() => {
    if (uploadStatus.kind !== "parsing") return;
    const t1 = setTimeout(() => {
      setUploadStatus((prev) =>
        prev.kind === "parsing" ? { ...prev, stage: 1 } : prev
      );
    }, 550);
    const t2 = setTimeout(() => {
      setUploadStatus((prev) =>
        prev.kind === "parsing" ? { ...prev, stage: 2 } : prev
      );
    }, 1150);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [uploadStatus.kind]);

  const clearResumePreview = () => {
    revokePreviewUrl();
    setResumePreview(null);
    setUploadStatus({ kind: "idle" });
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const filteredSuggestions = techInput.trim()
    ? COMMON_TECH.filter(
        (t) =>
          t.toLowerCase().includes(techInput.toLowerCase()) &&
          !techStack.includes(t)
      ).slice(0, 8)
    : [];

  const addUnique = (
    list: string[],
    setter: (next: string[]) => void,
    raw: string,
    clearInput: () => void,
  ) => {
    const val = raw.trim();
    if (!val) return;
    if (!list.some((item) => item.toLowerCase() === val.toLowerCase())) {
      setter([...list, val]);
    }
    clearInput();
  };

  const applyParsedProfile = (parsed: {
    years_of_experience: number;
    target_role: string;
    current_role_title?: string;
    target_company_tier?: string;
    target_package?: string;
    current_tech_stack: string[];
    areas_of_strength?: string[];
    areas_to_improve?: string[];
  }) => {
    setYoe(Math.max(0, Math.min(50, parsed.years_of_experience ?? 0)));
    setRole(parsed.target_role || "backend");
    setCurrentTitle(parsed.current_role_title ?? "");
    setCompanyTier(parsed.target_company_tier ?? "");
    if (parsed.target_package) setTargetPackage(parsed.target_package);
    setTechStack(parsed.current_tech_stack ?? []);
    setStrengths(parsed.areas_of_strength ?? []);
    setImprovements(parsed.areas_to_improve ?? []);
    setFormError(null);
  };

  const handleResumeFile = async (file: File | null | undefined) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    const supported = [".pdf", ".docx", ".txt", ".md"].some((ext) => lower.endsWith(ext));
    if (!supported) {
      setUploadStatus({
        kind: "error",
        code: "invalid_file",
        message: "Unsupported format. Upload a PDF, DOCX, TXT, or MD resume.",
      });
      return;
    }
    if (file.size > MAX_CLIENT_BYTES) {
      setUploadStatus({
        kind: "error",
        code: "invalid_file",
        message: "File exceeds the 5 MB limit. Please upload a smaller resume.",
      });
      return;
    }

    revokePreviewUrl();
    let preview: ResumePreview;
    if (lower.endsWith(".pdf")) {
      const url = URL.createObjectURL(file);
      previewUrlRef.current = url;
      preview = {
        filename: file.name,
        sizeLabel: formatFileSize(file.size),
        kind: "pdf",
        objectUrl: url,
      };
    } else if (lower.endsWith(".txt") || lower.endsWith(".md")) {
      let textContent = "";
      try {
        textContent = (await file.text()).slice(0, 6000);
      } catch {
        textContent = "";
      }
      preview = {
        filename: file.name,
        sizeLabel: formatFileSize(file.size),
        kind: "text",
        textContent,
      };
    } else {
      preview = {
        filename: file.name,
        sizeLabel: formatFileSize(file.size),
        kind: "docx",
      };
    }

    setResumePreview(preview);
    setUploadStatus({ kind: "parsing", filename: file.name, stage: 0 });
    const startedAt = Date.now();
    try {
      const res = await uploadResume(file);
      // Keep the optical scan pass visible long enough to feel deliberate on tiny files.
      const elapsed = Date.now() - startedAt;
      if (elapsed < 1500) {
        await new Promise((resolve) => setTimeout(resolve, 1500 - elapsed));
      }
      applyParsedProfile(res.profile);
      setUploadStatus({
        kind: "success",
        filename: res.filename,
        summary: res.summary,
        wordCount: res.word_count,
      });
    } catch (err) {
      const elapsed = Date.now() - startedAt;
      if (elapsed < 1200) {
        await new Promise((resolve) => setTimeout(resolve, 1200 - elapsed));
      }
      if (err instanceof ApiRequestError) {
        setUploadStatus({ kind: "error", message: err.message, code: err.code });
      } else {
        setUploadStatus({
          kind: "error",
          message: err instanceof Error ? err.message : "Could not process the resume file.",
        });
      }
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentTitle.trim() && techStack.length === 0) {
      setFormError("Provide a current role title or at least one core technology before continuing.");
      return;
    }
    setFormError(null);
    const profile: CandidateProfileData = {
      years_of_experience: yoe,
      experience_level: yoeToLevel(yoe),
      target_role: role,
      target_company_tier: companyTier,
      target_package: targetPackage.trim(),
      current_tech_stack: techStack,
      current_role_title: currentTitle.trim(),
      areas_of_strength: strengths,
      areas_to_improve: improvements,
    };
    onComplete(profile);
  };

  if (compact) {
    return (
      <form className="profile-compact" onSubmit={handleSubmit}>
        <div className="form-grid-2">
          <div className="form-field">
            <label className="field-label" htmlFor="compact-yoe">Years of exp.</label>
            <input
              id="compact-yoe"
              type="number"
              className="enterprise-input mono"
              value={yoe}
              min={0}
              max={50}
              onChange={(e) => setYoe(Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)))}
            />
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="compact-role">Target role</label>
            <select id="compact-role" className="enterprise-select" value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-field">
          <label className="field-label" htmlFor="compact-title">Current title</label>
          <input
            id="compact-title"
            className="enterprise-input"
            placeholder="Senior Backend Engineer"
            value={currentTitle}
            onChange={(e) => setCurrentTitle(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label className="field-label" htmlFor="compact-tier">Target tier</label>
          <select id="compact-tier" className="enterprise-select" value={companyTier} onChange={(e) => setCompanyTier(e.target.value)}>
            <option value="">Not specified</option>
            {COMPANY_TIERS.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </div>
        {formError && <div className="inline-alert error" role="alert">{formError}</div>}
        <div className="compact-actions">
          {onCancel && (
            <button type="button" className="btn-secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn-primary">
            Save dossier
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="intake-layout">
      {/* Left rail: Resume uploader & extraction summary */}
      <aside className="intake-resume-pane" aria-label="Resume import">
        <div className="pane-header">
          <span className="section-index">01</span>
          <div>
            <h2 className="pane-title">Resume Import</h2>
            <p className="pane-subtitle">
              Auto-populate candidate details from a CV. Review and edit every extracted field on the right.
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={ALLOWED_RESUME_ACCEPT}
          className="visually-hidden"
          onChange={(e) => void handleResumeFile(e.target.files?.[0])}
          aria-label="Upload resume file"
        />

        {resumePreview ? (
          <div
            className={`resume-scanner-card ${
              uploadStatus.kind === "parsing"
                ? "scanning"
                : uploadStatus.kind === "success"
                  ? "verified"
                  : uploadStatus.kind === "error"
                    ? "rejected"
                    : ""
            }`}
          >
            <div className="scanner-card-header">
              <div className="scanner-file-info">
                <span className="scanner-file-name" title={resumePreview.filename}>
                  {resumePreview.filename}
                </span>
                <span className="scanner-file-size mono">{resumePreview.sizeLabel}</span>
              </div>
              <div className="scanner-card-actions">
                <button
                  type="button"
                  className="btn-secondary-sm"
                  disabled={uploadStatus.kind === "parsing"}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="btn-secondary-sm"
                  disabled={uploadStatus.kind === "parsing"}
                  onClick={clearResumePreview}
                  aria-label="Remove resume preview"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="scanner-stage">
              <div className="scanner-document">
                {resumePreview.kind === "pdf" && resumePreview.objectUrl ? (
                  <iframe
                    src={`${resumePreview.objectUrl}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`}
                    title={`Preview of ${resumePreview.filename}`}
                    className="scanner-pdf-frame"
                  />
                ) : resumePreview.kind === "text" ? (
                  <pre className="scanner-text-sheet">
                    {resumePreview.textContent || "No readable text found in this document."}
                  </pre>
                ) : (
                  <div className="scanner-docx-sheet" aria-label={`Word document ${resumePreview.filename}`}>
                    <div className="docx-sheet-badge mono">DOCX DOCUMENT</div>
                    <div className="docx-sheet-title">{resumePreview.filename}</div>
                    <div className="docx-sheet-lines" aria-hidden="true">
                      <span className="w-60" />
                      <span className="w-95" />
                      <span className="w-88" />
                      <span className="w-45 mt" />
                      <span className="w-100" />
                      <span className="w-92" />
                      <span className="w-78" />
                      <span className="w-50 mt" />
                      <span className="w-96" />
                      <span className="w-85" />
                    </div>
                  </div>
                )}
              </div>

              {uploadStatus.kind === "parsing" && (
                <div className="scanner-overlay" aria-hidden="true">
                  <span className="scanner-corner tl" />
                  <span className="scanner-corner tr" />
                  <span className="scanner-corner bl" />
                  <span className="scanner-corner br" />
                  <div className="scanner-grid-tint" />
                  <div className="scanner-beam" />
                </div>
              )}

              {uploadStatus.kind === "success" && (
                <div className="scanner-result-badge success" aria-hidden="true">
                  ✓ Scanned &amp; verified
                </div>
              )}

              {uploadStatus.kind === "error" && (
                <div className="scanner-result-badge error" aria-hidden="true">
                  {uploadStatus.code === "security_blocked" ? "Blocked" : "Incomplete"}
                </div>
              )}
            </div>

            {uploadStatus.kind === "parsing" && (
              <div className="scanner-status-bar" role="status" aria-live="polite">
                <span className="scanner-pulse-dot" aria-hidden="true" />
                <span className="mono">{SCAN_STAGES[uploadStatus.stage]}...</span>
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            className={`resume-dropzone ${dragActive ? "drag-active" : ""}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              void handleResumeFile(e.dataTransfer.files?.[0]);
            }}
          >
            <span className="dropzone-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" strokeLinejoin="round" />
                <polyline points="14 2 14 8 20 8" strokeLinejoin="round" />
                <path d="M12 18v-6M9 15l3-3 3 3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="dropzone-primary">Drop resume or click to browse</span>
            <span className="dropzone-meta">PDF, DOCX, TXT, or MD · Max 5 MB</span>
          </button>
        )}

        {uploadStatus.kind === "success" && (
          <div className="inline-alert success" role="status">
            <strong>Imported: {uploadStatus.filename}</strong>
            <span>{uploadStatus.summary} · {uploadStatus.wordCount} words scanned. Review fields before saving.</span>
          </div>
        )}

        {uploadStatus.kind === "error" && (
          <div
            className={`inline-alert ${
              uploadStatus.code === "rate_limit" ? "warning" : "error"
            }`}
            role="alert"
          >
            <strong>
              {uploadStatus.code === "security_blocked"
                ? "Security check blocked this file"
                : uploadStatus.code === "rate_limit"
                  ? "API limit reached"
                  : "Resume could not be imported"}
            </strong>
            <span>{uploadStatus.message}</span>
          </div>
        )}

        <div className="intake-checklist">
          <div className="checklist-title">Automated intake checks</div>
          <ul>
            <li>Text extraction for PDF, DOCX, TXT, and Markdown</li>
            <li>Prompt-injection &amp; jailbreak screening before AI parsing</li>
            <li>Sufficiency check requiring role, experience, or skill signals</li>
            <li>Full manual edit control before problem assignment</li>
          </ul>
        </div>
      </aside>

      {/* Right pane: Full Enterprise Candidate Profile Form */}
      <form className="intake-form-pane" onSubmit={handleSubmit} noValidate>
        <div className="pane-header">
          <span className="section-index">02</span>
          <div>
            <h2 className="pane-title">Candidate Dossier</h2>
            <p className="pane-subtitle">
              Used to calibrate problem complexity, interviewer probing depth, and evaluation rubric.
            </p>
          </div>
        </div>

        <fieldset className="form-section">
          <legend className="form-section-legend">Role &amp; Seniority</legend>
          <div className="form-grid-2">
            <div className="form-field">
              <label className="field-label" htmlFor="target-role">Target role</label>
              <select
                id="target-role"
                className="enterprise-select"
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                {ROLES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label className="field-label" htmlFor="yoe-input">
                Years of experience
                <span className="level-indicator mono">{yoeToLevel(yoe).toUpperCase()}</span>
              </label>
              <div className="yoe-control">
                <input
                  id="yoe-input"
                  type="number"
                  min={0}
                  max={50}
                  className="enterprise-input mono yoe-number"
                  value={yoe}
                  onChange={(e) => setYoe(Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)))}
                />
                <input
                  type="range"
                  min={0}
                  max={25}
                  value={Math.min(25, yoe)}
                  onChange={(e) => setYoe(parseInt(e.target.value, 10))}
                  className="yoe-range"
                  aria-label="Years of experience slider"
                />
              </div>
            </div>
          </div>

          <div className="form-field">
            <label className="field-label" htmlFor="current-title">Current role / title</label>
            <input
              id="current-title"
              className="enterprise-input"
              placeholder="e.g. Senior Backend Engineer, Payments Platform"
              value={currentTitle}
              onChange={(e) => {
                setCurrentTitle(e.target.value);
                setFormError(null);
              }}
            />
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend className="form-section-legend">Technical Stack</legend>
          <div className="form-field">
            <label className="field-label" htmlFor="tech-input">Core technologies</label>
            <div className="tag-input-row">
              <div className="tag-autocomplete">
                <input
                  id="tech-input"
                  className="enterprise-input"
                  placeholder="Type a technology and press Enter (e.g. PostgreSQL, Kafka, Go)"
                  value={techInput}
                  onChange={(e) => {
                    setTechInput(e.target.value);
                    setShowSuggestions(true);
                    setFormError(null);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 180)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && techInput.trim()) {
                      e.preventDefault();
                      addUnique(
                        techStack,
                        setTechStack,
                        filteredSuggestions[0] ?? techInput,
                        () => setTechInput(""),
                      );
                      setShowSuggestions(false);
                    }
                  }}
                />
                {showSuggestions && filteredSuggestions.length > 0 && (
                  <div className="autocomplete-menu" role="listbox">
                    {filteredSuggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        role="option"
                        aria-selected="false"
                        className="autocomplete-item"
                        onMouseDown={() => {
                          addUnique(techStack, setTechStack, s, () => setTechInput(""));
                          setShowSuggestions(false);
                        }}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => addUnique(techStack, setTechStack, techInput, () => setTechInput(""))}
              >
                Add
              </button>
            </div>
            <div className="tag-list">
              {techStack.map((t) => (
                <span key={t} className="tag-item">
                  {t}
                  <button
                    type="button"
                    className="tag-remove"
                    aria-label={`Remove ${t}`}
                    onClick={() => setTechStack(techStack.filter((x) => x !== t))}
                  >
                    ×
                  </button>
                </span>
              ))}
              {techStack.length === 0 && (
                <span className="tag-empty">No technologies added yet.</span>
              )}
            </div>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend className="form-section-legend">Target Bar &amp; Compensation</legend>
          <div className="form-grid-2">
            <div className="form-field">
              <label className="field-label" htmlFor="company-tier">Target organization tier</label>
              <select
                id="company-tier"
                className="enterprise-select"
                value={companyTier}
                onChange={(e) => setCompanyTier(e.target.value)}
              >
                <option value="">Select (optional)</option>
                {COMPANY_TIERS.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label className="field-label" htmlFor="target-package">Target compensation</label>
              <input
                id="target-package"
                className="enterprise-input"
                placeholder="e.g. 45 LPA, $180k (optional)"
                value={targetPackage}
                onChange={(e) => setTargetPackage(e.target.value)}
              />
            </div>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend className="form-section-legend">Assessment Calibration (Optional)</legend>
          <div className="form-grid-2">
            <div className="form-field">
              <label className="field-label" htmlFor="strength-input">Key strengths</label>
              <div className="tag-input-row">
                <input
                  id="strength-input"
                  className="enterprise-input"
                  placeholder="e.g. API design, SQL indexing"
                  value={strengthInput}
                  onChange={(e) => setStrengthInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && strengthInput.trim()) {
                      e.preventDefault();
                      addUnique(strengths, setStrengths, strengthInput, () => setStrengthInput(""));
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => addUnique(strengths, setStrengths, strengthInput, () => setStrengthInput(""))}
                >
                  Add
                </button>
              </div>
              {strengths.length > 0 && (
                <div className="tag-list">
                  {strengths.map((s) => (
                    <span key={s} className="tag-item subtle">
                      {s}
                      <button
                        type="button"
                        className="tag-remove"
                        aria-label={`Remove ${s}`}
                        onClick={() => setStrengths(strengths.filter((x) => x !== s))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="form-field">
              <label className="field-label" htmlFor="improve-input">Focus areas to probe</label>
              <div className="tag-input-row">
                <input
                  id="improve-input"
                  className="enterprise-input"
                  placeholder="e.g. Sharding, consistency trade-offs"
                  value={improveInput}
                  onChange={(e) => setImproveInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && improveInput.trim()) {
                      e.preventDefault();
                      addUnique(improvements, setImprovements, improveInput, () => setImproveInput(""));
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => addUnique(improvements, setImprovements, improveInput, () => setImproveInput(""))}
                >
                  Add
                </button>
              </div>
              {improvements.length > 0 && (
                <div className="tag-list">
                  {improvements.map((s) => (
                    <span key={s} className="tag-item subtle">
                      {s}
                      <button
                        type="button"
                        className="tag-remove"
                        aria-label={`Remove ${s}`}
                        onClick={() => setImprovements(improvements.filter((x) => x !== s))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </fieldset>

        {formError && <div className="inline-alert error" role="alert">{formError}</div>}

        <div className="intake-form-footer">
          <span className="footer-hint">
            {signedInEmail
              ? `Saving to account (${signedInEmail}) in the database.`
              : "Want to keep these details? Create a free account to save them in the database."}
          </span>
          <div className="footer-actions">
            {!signedInEmail && onRequestAccount && (
              <button type="button" className="btn-secondary" onClick={onRequestAccount}>
                Save with account
              </button>
            )}
            {onCancel && (
              <button type="button" className="btn-secondary" onClick={onCancel}>
                Cancel
              </button>
            )}
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Continue to interview brief"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
