"""
Data access layer for session-related tables: sessions, messages,
diagram_snapshots, reports. All functions acquire connections from the
pool internally to keep the calling code clean.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Optional

from app.database import get_pool

logger = logging.getLogger("sketchtect.repository")


def _decode_json(value: Any) -> Any:
    """Decode asyncpg JSONB values regardless of whether a codec is installed."""
    if value is None or isinstance(value, (dict, list)):
        return value
    return json.loads(value)


async def create_session(
    session_id: str,
    question_prompt: str,
    provider_id: Optional[str],
    started_at: float,
    candidate_profile_json: Optional[dict] = None,
) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO sessions (id, question_prompt, provider_id, started_at, candidate_profile_json)
            VALUES ($1, $2, $3, $4, $5)
            """,
            session_id,
            question_prompt,
            provider_id,
            started_at,
            json.dumps(candidate_profile_json) if candidate_profile_json else None,
        )


async def update_session_phase(session_id: str, phase: str) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            "UPDATE sessions SET phase = $1 WHERE id = $2",
            phase,
            session_id,
        )


async def end_session(session_id: str, ended_at: float) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            "UPDATE sessions SET ended_at = $1, phase = 'completed' WHERE id = $2",
            ended_at,
            session_id,
        )


async def insert_message(
    session_id: str, source: str, text: str, timestamp: float
) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO messages (session_id, source, text, timestamp)
            VALUES ($1, $2, $3, $4)
            """,
            session_id,
            source,
            text,
            timestamp,
        )


async def insert_diagram_snapshot(
    session_id: str, version: int, snapshot_json: dict, timestamp: float
) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO diagram_snapshots (session_id, version, snapshot_json, timestamp)
            VALUES ($1, $2, $3, $4)
            """,
            session_id,
            version,
            json.dumps(snapshot_json),
            timestamp,
        )


async def save_report(
    session_id: str, report_json: dict, generated_at: float
) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO reports (session_id, report_json, generated_at)
            VALUES ($1, $2, $3)
            ON CONFLICT (session_id) DO UPDATE
            SET report_json = $2, generated_at = $3
            """,
            session_id,
            json.dumps(report_json),
            generated_at,
        )


async def get_report(session_id: str) -> Optional[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            "SELECT report_json FROM reports WHERE session_id = $1",
            session_id,
        )
        if row is None:
            return None
        return _decode_json(row["report_json"])


async def list_sessions(
    limit: int = 20, offset: int = 0
) -> list[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT s.id, s.question_prompt, s.provider_id, s.phase,
                   s.started_at, s.ended_at, s.candidate_profile_json,
                   r.report_json
            FROM sessions s
            LEFT JOIN reports r ON r.session_id = s.id
            ORDER BY s.started_at DESC
            LIMIT $1 OFFSET $2
            """,
            limit,
            offset,
        )
        results = []
        for row in rows:
            entry: dict[str, Any] = {
                "id": row["id"],
                "question_prompt": row["question_prompt"],
                "provider_id": row["provider_id"],
                "phase": row["phase"],
                "started_at": row["started_at"],
                "ended_at": row["ended_at"],
                "candidate_profile": (
                    _decode_json(row["candidate_profile_json"])
                    if row["candidate_profile_json"]
                    else None
                ),
            }
            if row["report_json"]:
                report = _decode_json(row["report_json"])
                entry["overall_score"] = report.get("overall_score")
                entry["summary"] = report.get("summary")
            results.append(entry)
        return results


async def get_session_count() -> int:
    pool = await get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow("SELECT COUNT(*) as cnt FROM sessions")
        return row["cnt"]


async def get_session_with_messages(
    session_id: str,
) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        session_row = await conn.fetchrow(
            """
            SELECT id, question_prompt, provider_id, phase,
                   started_at, ended_at, candidate_profile_json
            FROM sessions WHERE id = $1
            """,
            session_id,
        )
        if session_row is None:
            return None

        msg_rows = await conn.fetch(
            """
            SELECT source, text, timestamp
            FROM messages
            WHERE session_id = $1
            ORDER BY timestamp ASC
            """,
            session_id,
        )

        return {
            "id": session_row["id"],
            "question_prompt": session_row["question_prompt"],
            "provider_id": session_row["provider_id"],
            "phase": session_row["phase"],
            "started_at": session_row["started_at"],
            "ended_at": session_row["ended_at"],
            "candidate_profile": (
                _decode_json(session_row["candidate_profile_json"])
                if session_row["candidate_profile_json"]
                else None
            ),
            "messages": [
                {
                    "source": r["source"],
                    "text": r["text"],
                    "timestamp": r["timestamp"],
                }
                for r in msg_rows
            ],
        }


async def delete_session(session_id: str) -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        result = await conn.execute(
            "DELETE FROM sessions WHERE id = $1", session_id
        )
        return result == "DELETE 1"


async def get_latest_diagram_snapshot(session_id: str) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT snapshot_json FROM diagram_snapshots
            WHERE session_id = $1
            ORDER BY version DESC, id DESC LIMIT 1
            """,
            session_id,
        )
        return _decode_json(row["snapshot_json"]) if row else None


async def update_session_profile(session_id: str, profile: dict) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            "UPDATE sessions SET candidate_profile_json = $1 WHERE id = $2",
            json.dumps(profile),
            session_id,
        )


async def insert_code_submission(
    session_id: str,
    challenge_index: int,
    prompt: str,
    language: str,
    code: str,
    submitted_at: float,
) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO code_submissions
              (session_id, challenge_index, prompt, language, code, submitted_at)
            VALUES ($1, $2, $3, $4, $5, $6)
            """,
            session_id, challenge_index, prompt, language, code, submitted_at,
        )


async def get_code_submissions(session_id: str) -> list[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """SELECT challenge_index, prompt, language, code, submitted_at
               FROM code_submissions WHERE session_id = $1
               ORDER BY submitted_at ASC""",
            session_id,
        )
        return [dict(row) for row in rows]


async def save_question(
    question_text: str,
    target_role: Optional[str] = None,
    difficulty_level: Optional[str] = None,
    tags: Optional[list[str]] = None,
    source: str = "ai_generated",
) -> int:
    pool = await get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            INSERT INTO question_bank (question_text, target_role, difficulty_level, tags, source)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id
            """,
            question_text,
            target_role,
            difficulty_level,
            tags or [],
            source,
        )
        return row["id"]


async def list_questions(
    target_role: Optional[str] = None, limit: int = 20
) -> list[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if target_role:
            rows = await conn.fetch(
                """
                SELECT id, question_text, target_role, difficulty_level, tags, used_count, created_at
                FROM question_bank
                WHERE target_role = $1 OR target_role IS NULL
                ORDER BY created_at DESC
                LIMIT $2
                """,
                target_role,
                limit,
            )
        else:
            rows = await conn.fetch(
                """
                SELECT id, question_text, target_role, difficulty_level, tags, used_count, created_at
                FROM question_bank
                ORDER BY created_at DESC
                LIMIT $1
                """,
                limit,
            )
        return [dict(r) for r in rows]


async def increment_question_usage(question_id: int) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            "UPDATE question_bank SET used_count = used_count + 1 WHERE id = $1",
            question_id,
        )
