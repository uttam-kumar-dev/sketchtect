from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field, model_validator


class CandidateRole(str, Enum):
    backend = "backend"
    frontend = "frontend"
    fullstack = "fullstack"
    devops = "devops"
    data_engineer = "data_engineer"
    ml_engineer = "ml_engineer"
    architect = "architect"
    sre = "sre"
    mobile = "mobile"


class ExperienceLevel(str, Enum):
    junior = "junior"
    mid = "mid"
    senior = "senior"
    staff = "staff"
    principal = "principal"


def yoe_to_level(years: int) -> ExperienceLevel:
    if years <= 2:
        return ExperienceLevel.junior
    if years <= 5:
        return ExperienceLevel.mid
    if years <= 9:
        return ExperienceLevel.senior
    if years <= 14:
        return ExperienceLevel.staff
    return ExperienceLevel.principal


class CandidateProfile(BaseModel):
    years_of_experience: int = Field(..., ge=0, le=50)
    experience_level: ExperienceLevel = ExperienceLevel.mid
    target_role: CandidateRole = CandidateRole.backend
    target_company_tier: Optional[str] = None
    target_package: Optional[str] = None
    current_tech_stack: list[str] = Field(default_factory=list)
    current_role_title: Optional[str] = None
    areas_of_strength: list[str] = Field(default_factory=list)
    areas_to_improve: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def normalize_experience_level(self) -> "CandidateProfile":
        self.experience_level = yoe_to_level(self.years_of_experience)
        return self

    def summary_for_prompt(self) -> str:
        """Compact sanitized representation injected into the system prompt."""
        def _clean(value: str, limit: int = 120) -> str:
            return value.replace("<", "").replace(">", "").replace("\r", " ").replace("\n", " ").strip()[:limit]

        parts = [
            f"YOE: {self.years_of_experience} ({self.experience_level.value})",
            f"Target role: {self.target_role.value}",
        ]
        if self.current_role_title:
            parts.append(f"Current role: {_clean(self.current_role_title)}")
        if self.target_company_tier:
            parts.append(f"Target company tier: {_clean(self.target_company_tier)}")
        if self.target_package:
            parts.append(f"Target package: {_clean(self.target_package)}")
        if self.current_tech_stack:
            parts.append(f"Tech stack: {', '.join(_clean(t, 60) for t in self.current_tech_stack[:20])}")
        if self.areas_of_strength:
            parts.append(f"Strengths: {', '.join(_clean(t, 60) for t in self.areas_of_strength[:20])}")
        if self.areas_to_improve:
            parts.append(f"Improvement areas: {', '.join(_clean(t, 60) for t in self.areas_to_improve[:20])}")
        return " | ".join(parts)
