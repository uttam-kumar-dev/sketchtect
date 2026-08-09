"""
PostgreSQL connection management and table initialization.

Uses asyncpg for async database operations. Connection pool is created
at application startup and shared across all request handlers.
"""

from __future__ import annotations

import logging
import os
from typing import Optional

import asyncpg

logger = logging.getLogger("sketchtect.database")

_pool: Optional[asyncpg.Pool] = None


def _get_dsn() -> str:
    return os.getenv(
        "DATABASE_URL",
        "postgresql://sketchtect:sketchtect@localhost:5432/sketchtect",
    )


async def init_db() -> None:
    """Create the connection pool and run table initialization."""
    global _pool
    dsn = _get_dsn()
    logger.info("Connecting to PostgreSQL at %s", dsn.split("@")[-1])
    _pool = await asyncpg.create_pool(dsn, min_size=2, max_size=10)
    async with _pool.acquire() as conn:
        await _create_tables(conn)
    logger.info("Database initialized")


async def get_pool() -> asyncpg.Pool:
    if _pool is None:
        raise RuntimeError("Database pool not initialized. Call init_db() first.")
    return _pool


async def close_db() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


async def _create_tables(conn: asyncpg.Connection) -> None:
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS candidate_profiles (
            id TEXT PRIMARY KEY,
            years_of_experience INTEGER NOT NULL,
            experience_level TEXT NOT NULL,
            target_role TEXT NOT NULL,
            target_company_tier TEXT,
            target_package TEXT,
            current_tech_stack TEXT[] DEFAULT '{}',
            current_role_title TEXT,
            areas_of_strength TEXT[] DEFAULT '{}',
            areas_to_improve TEXT[] DEFAULT '{}',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        );
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            question_prompt TEXT NOT NULL,
            provider_id TEXT,
            phase TEXT NOT NULL DEFAULT 'introduction',
            candidate_profile_id TEXT REFERENCES candidate_profiles(id),
            candidate_profile_json JSONB,
            started_at DOUBLE PRECISION NOT NULL,
            ended_at DOUBLE PRECISION,
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS messages (
            id SERIAL PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            source TEXT NOT NULL,
            text TEXT NOT NULL,
            timestamp DOUBLE PRECISION NOT NULL
        );
    """)

    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_messages_session_id
        ON messages(session_id);
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS diagram_snapshots (
            id SERIAL PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            version INTEGER NOT NULL,
            snapshot_json JSONB NOT NULL,
            timestamp DOUBLE PRECISION NOT NULL
        );
    """)

    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_diagram_snapshots_session_id
        ON diagram_snapshots(session_id);
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS reports (
            session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
            report_json JSONB NOT NULL,
            generated_at DOUBLE PRECISION NOT NULL
        );
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS question_bank (
            id SERIAL PRIMARY KEY,
            question_text TEXT NOT NULL,
            target_role TEXT,
            difficulty_level TEXT,
            tags TEXT[] DEFAULT '{}',
            source TEXT DEFAULT 'ai_generated',
            used_count INTEGER DEFAULT 0,
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    """)

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS code_submissions (
            id SERIAL PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            challenge_index INTEGER NOT NULL,
            prompt TEXT NOT NULL,
            language TEXT NOT NULL,
            code TEXT NOT NULL,
            submitted_at DOUBLE PRECISION NOT NULL
        );
    """)
    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_code_submissions_session_id
        ON code_submissions(session_id);
    """)
    await conn.execute(
        "INSERT INTO schema_migrations (version) VALUES ('001_initial_postgres') "
        "ON CONFLICT (version) DO NOTHING"
    )
