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

  return (
    <div className="phase-rail">
      {PHASES.map((phase, i) => (
        <div key={phase.id} style={{ display: "flex", alignItems: "center" }}>
          <div
            className={
              "phase-step " +
              (i === currentIndex ? "active" : i < currentIndex ? "done" : "")
            }
          >
            <span className="phase-index">{String(i + 1).padStart(2, "0")}</span>
            <span>{phase.label}</span>
          </div>
          {i < PHASES.length - 1 && <div className="phase-divider" />}
        </div>
      ))}
    </div>
  );
}
