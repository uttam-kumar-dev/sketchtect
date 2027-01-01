const PHASES = [
  { id: "introduction", label: "Intro" },
  { id: "requirements_gathering", label: "Requirements" },
  { id: "high_level_design", label: "High level design" },
  { id: "deep_dive", label: "Deep dive" },
  { id: "follow_up", label: "Follow up" },
  { id: "wrap_up", label: "Wrap up" },
  { id: "completed", label: "Completed" },
];

export function PhaseRail({ currentPhase }: { currentPhase: string }) {
  const currentIndex = PHASES.findIndex((p) => p.id === currentPhase);
  const safeIndex = currentIndex === -1 ? 0 : currentIndex;

  return (
    <nav className="phase-rail" aria-label="Interview phases">
      <div className="phase-steps-track">
        {PHASES.map((phase, i) => {
          const isActive = i === safeIndex;
          const isDone = i < safeIndex;
          return (
            <div key={phase.id} style={{ display: "flex", alignItems: "center" }}>
              <div
                className={`phase-step ${isActive ? "active" : isDone ? "done" : ""}`}
                aria-current={isActive ? "step" : undefined}
              >
                {isActive ? (
                  <span className="phase-active-dot" aria-hidden="true" />
                ) : (
                  <span className="phase-index">{isDone ? "✓" : String(i + 1).padStart(2, "0")}</span>
                )}
                <span>{phase.label}</span>
              </div>
              {i < PHASES.length - 1 && <div className="phase-divider" aria-hidden="true" />}
            </div>
          );
        })}
      </div>
      <div className="phase-meta-hint">
        Stage {safeIndex + 1} of {PHASES.length}
      </div>
    </nav>
  );
}
