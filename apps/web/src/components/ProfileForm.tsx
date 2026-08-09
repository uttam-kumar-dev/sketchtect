import { useState } from "react";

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
  { value: "sre", label: "SRE" },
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

function yoeToLevel(yoe: number): string {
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

interface ProfileFormProps {
  initialProfile?: CandidateProfileData | null;
  onComplete: (profile: CandidateProfileData) => void;
  compact?: boolean;
}

export function ProfileForm({ initialProfile, onComplete, compact = false }: ProfileFormProps) {
  const [step, setStep] = useState(0);
  const [yoe, setYoe] = useState(initialProfile?.years_of_experience ?? 3);
  const [role, setRole] = useState(initialProfile?.target_role ?? "backend");
  const [currentTitle, setCurrentTitle] = useState(initialProfile?.current_role_title ?? "");
  const [companyTier, setCompanyTier] = useState(initialProfile?.target_company_tier ?? "");
  const [targetPackage, setTargetPackage] = useState(initialProfile?.target_package ?? "");
  const [techStack, setTechStack] = useState<string[]>(initialProfile?.current_tech_stack ?? []);
  const [techInput, setTechInput] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);

  const filteredSuggestions = techInput.trim()
    ? COMMON_TECH.filter(
        (t) =>
          t.toLowerCase().includes(techInput.toLowerCase()) &&
          !techStack.includes(t)
      ).slice(0, 8)
    : [];

  const addTech = (tech: string) => {
    if (!techStack.includes(tech)) {
      setTechStack([...techStack, tech]);
    }
    setTechInput("");
    setShowSuggestions(false);
  };

  const removeTech = (tech: string) => {
    setTechStack(techStack.filter((t) => t !== tech));
  };

  const handleTechKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && techInput.trim()) {
      e.preventDefault();
      if (filteredSuggestions.length > 0) {
        addTech(filteredSuggestions[0]);
      } else {
        addTech(techInput.trim());
      }
    }
  };

  const buildProfile = (): CandidateProfileData => ({
    years_of_experience: yoe,
    experience_level: yoeToLevel(yoe),
    target_role: role,
    target_company_tier: companyTier || undefined as unknown as string,
    target_package: targetPackage || undefined as unknown as string,
    current_tech_stack: techStack,
    current_role_title: currentTitle || undefined as unknown as string,
    areas_of_strength: [],
    areas_to_improve: [],
  });

  const handleFinish = () => {
    const profile = buildProfile();
    saveProfile(profile);
    onComplete(profile);
  };

  const totalSteps = compact ? 1 : 3;

  if (compact) {
    return (
      <div className="profile-compact">
        <div className="profile-row">
          <div className="profile-field">
            <label className="field-label">YOE</label>
            <input
              type="number"
              className="profile-input"
              value={yoe}
              min={0}
              max={50}
              onChange={(e) => setYoe(Math.max(0, parseInt(e.target.value) || 0))}
            />
          </div>
          <div className="profile-field" style={{ flex: 1 }}>
            <label className="field-label">Target role</label>
            <select className="profile-select" value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
          </div>
        </div>
        <button className="profile-save-btn" onClick={handleFinish}>
          Update profile
        </button>
      </div>
    );
  }

  return (
    <div className="profile-form">
      <div className="profile-step-indicator">
        {Array.from({ length: totalSteps }).map((_, i) => (
          <div key={i} className={`profile-step-dot ${i === step ? "active" : i < step ? "done" : ""}`} />
        ))}
      </div>

      {step === 0 && (
        <div className="profile-step-content">
          <h2 className="profile-step-title">Tell us about yourself</h2>
          <p className="profile-step-desc">
            This helps the AI calibrate interview difficulty and craft relevant questions.
          </p>

          <label className="field-label">Years of experience</label>
          <div className="yoe-input-row">
            <input
              type="range"
              min={0}
              max={25}
              value={yoe}
              onChange={(e) => setYoe(parseInt(e.target.value))}
              className="yoe-slider"
            />
            <span className="yoe-value">{yoe} YOE</span>
            <span className="yoe-level">{yoeToLevel(yoe)}</span>
          </div>

          <label className="field-label">Target role</label>
          <select className="profile-select" value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>

          <label className="field-label">Current role / title</label>
          <input
            className="profile-input"
            placeholder="e.g. Backend Engineer at Razorpay"
            value={currentTitle}
            onChange={(e) => setCurrentTitle(e.target.value)}
          />

          <button className="primary-button" onClick={() => setStep(1)} style={{ marginTop: 20 }}>
            Next
          </button>
        </div>
      )}

      {step === 1 && (
        <div className="profile-step-content">
          <h2 className="profile-step-title">Your tech stack</h2>
          <p className="profile-step-desc">
            The AI may reference your technologies during the interview to test real-world application.
          </p>

          <label className="field-label">Technologies you work with</label>
          <div className="tech-input-wrapper">
            <input
              className="profile-input"
              placeholder="Type to search or add..."
              value={techInput}
              onChange={(e) => {
                setTechInput(e.target.value);
                setShowSuggestions(true);
              }}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
              onKeyDown={handleTechKeyDown}
            />
            {showSuggestions && filteredSuggestions.length > 0 && (
              <div className="tech-suggestions">
                {filteredSuggestions.map((s) => (
                  <button key={s} className="tech-suggestion-item" onMouseDown={() => addTech(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="tech-tags">
            {techStack.map((t) => (
              <span key={t} className="tech-tag">
                {t}
                <button className="tech-tag-remove" onClick={() => removeTech(t)}>&times;</button>
              </span>
            ))}
            {techStack.length === 0 && (
              <span className="tech-empty">No technologies added yet</span>
            )}
          </div>

          <div className="profile-nav-row">
            <button className="secondary-button" onClick={() => setStep(0)}>Back</button>
            <button className="primary-button" onClick={() => setStep(2)}>Next</button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="profile-step-content">
          <h2 className="profile-step-title">Interview target</h2>
          <p className="profile-step-desc">
            Optional details to fine-tune question difficulty and context.
          </p>

          <label className="field-label">Target company tier</label>
          <select className="profile-select" value={companyTier} onChange={(e) => setCompanyTier(e.target.value)}>
            <option value="">Select (optional)</option>
            {COMPANY_TIERS.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>

          <label className="field-label">Target package</label>
          <input
            className="profile-input"
            placeholder="e.g. 40 LPA, 150k USD"
            value={targetPackage}
            onChange={(e) => setTargetPackage(e.target.value)}
          />

          <div className="profile-nav-row">
            <button className="secondary-button" onClick={() => setStep(1)}>Back</button>
            <button className="primary-button" onClick={handleFinish}>
              Save & continue
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
