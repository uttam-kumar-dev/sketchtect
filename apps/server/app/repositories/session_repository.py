"""
Data access layer for session-related tables: sessions, messages,
diagram_snapshots, reports. All functions acquire connections from the
pool internally to keep the calling code clean.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Optional

from app.database import get_pool, is_mysql

logger = logging.getLogger("sketchtect.repository")


def _decode_json(value: Any) -> Any:
    """Decode JSON/JSONB values regardless of database driver."""
    if value is None or isinstance(value, (dict, list)):
        return value
    return json.loads(value)


def _dict_cursor(conn: Any):
    import aiomysql

    return conn.cursor(aiomysql.DictCursor)


async def create_session(
    session_id: str,
    question_prompt: str,
    provider_id: Optional[str],
    started_at: float,
    candidate_profile_json: Optional[dict] = None,
    owner_id: str = "legacy",
) -> None:
    pool = await get_pool()
    profile_str = json.dumps(candidate_profile_json) if candidate_profile_json else None
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO sessions (id, owner_id, question_prompt, provider_id, started_at, candidate_profile_json)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (session_id, owner_id, question_prompt, provider_id, started_at, profile_str),
                )
            return
        await conn.execute(
            """
            INSERT INTO sessions (id, owner_id, question_prompt, provider_id, started_at, candidate_profile_json)
            VALUES ($1, $2, $3, $4, $5, $6)
            """,
            session_id,
            owner_id,
            question_prompt,
            provider_id,
            started_at,
            profile_str,
        )


async def update_session_phase(session_id: str, phase: str) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "UPDATE sessions SET phase = %s WHERE id = %s",
                    (phase, session_id),
                )
            return
        await conn.execute(
            "UPDATE sessions SET phase = $1 WHERE id = $2",
            phase,
            session_id,
        )


async def end_session(session_id: str, ended_at: float) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "UPDATE sessions SET ended_at = %s, phase = 'completed' WHERE id = %s",
                    (ended_at, session_id),
                )
            return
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
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO messages (session_id, source, text, timestamp)
                    VALUES (%s, %s, %s, %s)
                    """,
                    (session_id, source, text, timestamp),
                )
            return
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
    snap_str = json.dumps(snapshot_json)
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO diagram_snapshots (session_id, version, snapshot_json, timestamp)
                    VALUES (%s, %s, %s, %s)
                    """,
                    (session_id, version, snap_str, timestamp),
                )
            return
        await conn.execute(
            """
            INSERT INTO diagram_snapshots (session_id, version, snapshot_json, timestamp)
            VALUES ($1, $2, $3, $4)
            """,
            session_id,
            version,
            snap_str,
            timestamp,
        )


async def save_report(
    session_id: str, report_json: dict, generated_at: float
) -> None:
    pool = await get_pool()
    report_str = json.dumps(report_json)
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO reports (session_id, report_json, generated_at)
                    VALUES (%s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                    report_json = VALUES(report_json),
                    generated_at = VALUES(generated_at)
                    """,
                    (session_id, report_str, generated_at),
                )
            return
        await conn.execute(
            """
            INSERT INTO reports (session_id, report_json, generated_at)
            VALUES ($1, $2, $3)
            ON CONFLICT (session_id) DO UPDATE
            SET report_json = $2, generated_at = $3
            """,
            session_id,
            report_str,
            generated_at,
        )


async def get_report(session_id: str, owner_id: Optional[str] = None) -> Optional[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                if owner_id is not None:
                    await cur.execute(
                        """
                        SELECT r.report_json
                        FROM reports r
                        JOIN sessions s ON s.id = r.session_id
                        WHERE r.session_id = %s AND s.owner_id = %s
                        """,
                        (session_id, owner_id),
                    )
                else:
                    await cur.execute(
                        "SELECT report_json FROM reports WHERE session_id = %s",
                        (session_id,),
                    )
                row = await cur.fetchone()
        else:
            if owner_id is not None:
                row = await conn.fetchrow(
                    """
                    SELECT r.report_json
                    FROM reports r
                    JOIN sessions s ON s.id = r.session_id
                    WHERE r.session_id = $1 AND s.owner_id = $2
                    """,
                    session_id,
                    owner_id,
                )
            else:
                row = await conn.fetchrow(
                    "SELECT report_json FROM reports WHERE session_id = $1",
                    session_id,
                )
        if row is None:
            return None
        return _decode_json(row["report_json"])


async def list_sessions(
    limit: int = 20, offset: int = 0, owner_id: str = ""
) -> list[dict[str, Any]]:
    safe_limit = max(1, min(100, int(limit)))
    safe_offset = max(0, int(offset))
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """
                    SELECT s.id, s.owner_id, s.question_prompt, s.provider_id, s.phase,
                           s.started_at, s.ended_at, s.candidate_profile_json,
                           r.report_json
                    FROM sessions s
                    LEFT JOIN reports r ON r.session_id = s.id
                    WHERE s.owner_id = %s
                    ORDER BY s.started_at DESC
                    LIMIT %s OFFSET %s
                    """,
                    (owner_id, safe_limit, safe_offset),
                )
                rows = await cur.fetchall()
        else:
            rows = await conn.fetch(
                """
                SELECT s.id, s.owner_id, s.question_prompt, s.provider_id, s.phase,
                       s.started_at, s.ended_at, s.candidate_profile_json,
                       r.report_json
                FROM sessions s
                LEFT JOIN reports r ON r.session_id = s.id
                WHERE s.owner_id = $1
                ORDER BY s.started_at DESC
                LIMIT $2 OFFSET $3
                """,
                owner_id,
                safe_limit,
                safe_offset,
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


async def get_session_count(owner_id: str = "") -> int:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    "SELECT COUNT(*) as cnt FROM sessions WHERE owner_id = %s",
                    (owner_id,),
                )
                row = await cur.fetchone()
                return int(row["cnt"])
        row = await conn.fetchrow(
            "SELECT COUNT(*) as cnt FROM sessions WHERE owner_id = $1",
            owner_id,
        )
        return row["cnt"]


async def get_session_with_messages(
    session_id: str,
    owner_id: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                if owner_id is not None:
                    await cur.execute(
                        """
                        SELECT id, owner_id, question_prompt, provider_id, phase,
                               started_at, ended_at, candidate_profile_json
                        FROM sessions WHERE id = %s AND owner_id = %s
                        """,
                        (session_id, owner_id),
                    )
                else:
                    await cur.execute(
                        """
                        SELECT id, owner_id, question_prompt, provider_id, phase,
                               started_at, ended_at, candidate_profile_json
                        FROM sessions WHERE id = %s
                        """,
                        (session_id,),
                    )
                session_row = await cur.fetchone()
                if session_row is None:
                    return None
                await cur.execute(
                    """
                    SELECT source, text, timestamp
                    FROM messages
                    WHERE session_id = %s
                    ORDER BY timestamp ASC
                    """,
                    (session_id,),
                )
                msg_rows = await cur.fetchall()
        else:
            if owner_id is not None:
                session_row = await conn.fetchrow(
                    """
                    SELECT id, owner_id, question_prompt, provider_id, phase,
                           started_at, ended_at, candidate_profile_json
                    FROM sessions WHERE id = $1 AND owner_id = $2
                    """,
                    session_id,
                    owner_id,
                )
            else:
                session_row = await conn.fetchrow(
                    """
                    SELECT id, owner_id, question_prompt, provider_id, phase,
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
            "owner_id": session_row["owner_id"],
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


async def delete_session(session_id: str, owner_id: str) -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "DELETE FROM sessions WHERE id = %s AND owner_id = %s",
                    (session_id, owner_id),
                )
                return cur.rowcount == 1
        result = await conn.execute(
            "DELETE FROM sessions WHERE id = $1 AND owner_id = $2",
            session_id,
            owner_id,
        )
        return result == "DELETE 1"


async def get_latest_diagram_snapshot(session_id: str) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """
                    SELECT snapshot_json FROM diagram_snapshots
                    WHERE session_id = %s
                    ORDER BY version DESC, id DESC LIMIT 1
                    """,
                    (session_id,),
                )
                row = await cur.fetchone()
        else:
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
    profile_str = json.dumps(profile)
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "UPDATE sessions SET candidate_profile_json = %s WHERE id = %s",
                    (profile_str, session_id),
                )
            return
        await conn.execute(
            "UPDATE sessions SET candidate_profile_json = $1 WHERE id = $2",
            profile_str,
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
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO code_submissions
                      (session_id, challenge_index, prompt, language, code, submitted_at)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (session_id, challenge_index, prompt, language, code, submitted_at),
                )
            return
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
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """SELECT challenge_index, prompt, language, code, submitted_at
                       FROM code_submissions WHERE session_id = %s
                       ORDER BY submitted_at ASC""",
                    (session_id,),
                )
                rows = await cur.fetchall()
                return [dict(row) for row in rows]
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
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO question_bank (question_text, target_role, difficulty_level, tags, source)
                    VALUES (%s, %s, %s, %s, %s)
                    """,
                    (question_text, target_role, difficulty_level, json.dumps(tags or []), source),
                )
                return int(cur.lastrowid)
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
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                if target_role:
                    await cur.execute(
                        """
                        SELECT id, question_text, target_role, difficulty_level, tags, used_count, created_at
                        FROM question_bank
                        WHERE target_role = %s OR target_role IS NULL
                        ORDER BY created_at DESC
                        LIMIT %s
                        """,
                        (target_role, limit),
                    )
                else:
                    await cur.execute(
                        """
                        SELECT id, question_text, target_role, difficulty_level, tags, used_count, created_at
                        FROM question_bank
                        ORDER BY created_at DESC
                        LIMIT %s
                        """,
                        (limit,),
                    )
                rows = await cur.fetchall()
                results = []
                for r in rows:
                    item = dict(r)
                    item["tags"] = _decode_json(item["tags"]) if item.get("tags") else []
                    results.append(item)
                return results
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
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "UPDATE question_bank SET used_count = used_count + 1 WHERE id = %s",
                    (question_id,),
                )
            return
        await conn.execute(
            "UPDATE question_bank SET used_count = used_count + 1 WHERE id = $1",
            question_id,
        )


async def upsert_user_api_key(
    owner_id: str,
    provider: str,
    encrypted_key: str,
    key_hint: str,
    updated_at: float,
) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO user_api_keys (owner_id, provider, encrypted_key, key_hint, updated_at)
                    VALUES (%s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                    encrypted_key = VALUES(encrypted_key),
                    key_hint = VALUES(key_hint),
                    updated_at = VALUES(updated_at)
                    """,
                    (owner_id, provider, encrypted_key, key_hint, updated_at),
                )
            return
        await conn.execute(
            """
            INSERT INTO user_api_keys (owner_id, provider, encrypted_key, key_hint, updated_at)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (owner_id, provider) DO UPDATE
            SET encrypted_key = $3, key_hint = $4, updated_at = $5
            """,
            owner_id,
            provider,
            encrypted_key,
            key_hint,
            updated_at,
        )


async def get_user_api_key(owner_id: str, provider: str = "groq") -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """
                    SELECT encrypted_key, key_hint, updated_at
                    FROM user_api_keys
                    WHERE owner_id = %s AND provider = %s
                    """,
                    (owner_id, provider),
                )
                row = await cur.fetchone()
                return dict(row) if row else None
        row = await conn.fetchrow(
            """
            SELECT encrypted_key, key_hint, updated_at
            FROM user_api_keys
            WHERE owner_id = $1 AND provider = $2
            """,
            owner_id,
            provider,
        )
        return dict(row) if row else None


async def delete_user_api_key(owner_id: str, provider: str = "groq") -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "DELETE FROM user_api_keys WHERE owner_id = %s AND provider = %s",
                    (owner_id, provider),
                )
                return cur.rowcount >= 1
        result = await conn.execute(
            "DELETE FROM user_api_keys WHERE owner_id = $1 AND provider = $2",
            owner_id,
            provider,
        )
        return result.startswith("DELETE ") and result != "DELETE 0"


# --- Accounts & persisted candidate profiles -------------------------------

async def create_user(
    user_id: str,
    email: str,
    full_name: Optional[str],
    password_hash: str,
    candidate_profile_json: Optional[dict],
    now: float,
) -> None:
    pool = await get_pool()
    profile_str = json.dumps(candidate_profile_json) if candidate_profile_json else None
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO users (id, email, full_name, password_hash, candidate_profile_json, created_at, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (user_id, email, full_name, password_hash, profile_str, now, now),
                )
            return
        await conn.execute(
            """
            INSERT INTO users (id, email, full_name, password_hash, candidate_profile_json, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            """,
            user_id,
            email,
            full_name,
            password_hash,
            profile_str,
            now,
            now,
        )


async def get_user_by_email(email: str) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """
                    SELECT id, email, full_name, password_hash, candidate_profile_json, created_at, updated_at
                    FROM users WHERE email = %s
                    """,
                    (email,),
                )
                row = await cur.fetchone()
        else:
            row = await conn.fetchrow(
                """
                SELECT id, email, full_name, password_hash, candidate_profile_json, created_at, updated_at
                FROM users WHERE email = $1
                """,
                email,
            )
        if row is None:
            return None
        data = dict(row)
        data["candidate_profile"] = (
            _decode_json(data["candidate_profile_json"])
            if data.get("candidate_profile_json")
            else None
        )
        return data


async def get_user_by_id(user_id: str) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """
                    SELECT id, email, full_name, candidate_profile_json, created_at, updated_at
                    FROM users WHERE id = %s
                    """,
                    (user_id,),
                )
                row = await cur.fetchone()
        else:
            row = await conn.fetchrow(
                """
                SELECT id, email, full_name, candidate_profile_json, created_at, updated_at
                FROM users WHERE id = $1
                """,
                user_id,
            )
        if row is None:
            return None
        data = dict(row)
        data["candidate_profile"] = (
            _decode_json(data["candidate_profile_json"])
            if data.get("candidate_profile_json")
            else None
        )
        return data


async def update_user_profile(
    user_id: str,
    profile_dict: dict,
    updated_at: float,
    full_name: Optional[str] = None,
) -> None:
    pool = await get_pool()
    profile_str = json.dumps(profile_dict)
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                if full_name is not None:
                    await cur.execute(
                        "UPDATE users SET candidate_profile_json = %s, full_name = %s, updated_at = %s WHERE id = %s",
                        (profile_str, full_name, updated_at, user_id),
                    )
                else:
                    await cur.execute(
                        "UPDATE users SET candidate_profile_json = %s, updated_at = %s WHERE id = %s",
                        (profile_str, updated_at, user_id),
                    )
            return
        if full_name is not None:
            await conn.execute(
                "UPDATE users SET candidate_profile_json = $1, full_name = $2, updated_at = $3 WHERE id = $4",
                profile_str,
                full_name,
                updated_at,
                user_id,
            )
        else:
            await conn.execute(
                "UPDATE users SET candidate_profile_json = $1, updated_at = $2 WHERE id = $3",
                profile_str,
                updated_at,
                user_id,
            )


async def create_auth_token(token_hash: str, user_id: str, created_at: float, expires_at: float) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute(
                    "INSERT INTO auth_tokens (token_hash, user_id, created_at, expires_at) VALUES (%s, %s, %s, %s)",
                    (token_hash, user_id, created_at, expires_at),
                )
            return
        await conn.execute(
            "INSERT INTO auth_tokens (token_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)",
            token_hash,
            user_id,
            created_at,
            expires_at,
        )


async def get_user_by_token_hash(token_hash: str, now: float) -> Optional[dict[str, Any]]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with _dict_cursor(conn) as cur:
                await cur.execute(
                    """
                    SELECT u.id, u.email, u.full_name, u.candidate_profile_json, u.created_at, u.updated_at
                    FROM auth_tokens t
                    JOIN users u ON u.id = t.user_id
                    WHERE t.token_hash = %s AND t.expires_at > %s
                    """,
                    (token_hash, now),
                )
                row = await cur.fetchone()
        else:
            row = await conn.fetchrow(
                """
                SELECT u.id, u.email, u.full_name, u.candidate_profile_json, u.created_at, u.updated_at
                FROM auth_tokens t
                JOIN users u ON u.id = t.user_id
                WHERE t.token_hash = $1 AND t.expires_at > $2
                """,
                token_hash,
                now,
            )
        if row is None:
            return None
        data = dict(row)
        data["candidate_profile"] = (
            _decode_json(data["candidate_profile_json"])
            if data.get("candidate_profile_json")
            else None
        )
        return data


async def delete_auth_token(token_hash: str) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute("DELETE FROM auth_tokens WHERE token_hash = %s", (token_hash,))
            return
        await conn.execute("DELETE FROM auth_tokens WHERE token_hash = $1", token_hash)


async def purge_expired_auth_tokens(now: float) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        if is_mysql():
            async with conn.cursor() as cur:
                await cur.execute("DELETE FROM auth_tokens WHERE expires_at <= %s", (now,))
            return
        await conn.execute("DELETE FROM auth_tokens WHERE expires_at <= $1", now)
