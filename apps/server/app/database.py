"""
Database connection management and table initialization.

Supports PostgreSQL (via asyncpg, default) and MySQL/MariaDB (via aiomysql)
when DATABASE_URL uses a mysql:// or mariadb:// scheme. Connection pool is
created at application startup and shared across all request handlers.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Optional
from urllib.parse import unquote, urlparse

logger = logging.getLogger("sketchtect.database")

_pool: Optional[Any] = None
_dialect: str = "postgres"


def _get_dsn() -> str:
    return os.getenv(
        "DATABASE_URL",
        "postgresql://sketchtect:sketchtect@localhost:5432/sketchtect",
    )


def get_dialect() -> str:
    return _dialect


def is_mysql() -> bool:
    return _dialect == "mysql"


def _detect_dialect(dsn: str) -> str:
    scheme = urlparse(dsn).scheme.lower()
    if scheme.startswith("mysql") or scheme.startswith("mariadb"):
        return "mysql"
    return "postgres"


async def init_db() -> None:
    """Create the connection pool and run table initialization."""
    global _pool, _dialect
    dsn = _get_dsn()
    _dialect = _detect_dialect(dsn)
    target = dsn.split("@")[-1]

    if _dialect == "mysql":
        import aiomysql

        parsed = urlparse(dsn)
        db_name = parsed.path.lstrip("/") or "sketchtect"
        logger.info("Connecting to MySQL/MariaDB at %s", target)
        _pool = await aiomysql.create_pool(
            host=parsed.hostname or "127.0.0.1",
            port=parsed.port or 3306,
            user=unquote(parsed.username or "root"),
            password=unquote(parsed.password or ""),
            db=db_name,
            charset="utf8mb4",
            autocommit=True,
            minsize=1,
            maxsize=10,
        )
        async with _pool.acquire() as conn:
            async with conn.cursor() as cur:
                await _create_tables_mysql(cur)
        logger.info("Database initialized (mysql)")
        return

    import asyncpg

    logger.info("Connecting to PostgreSQL at %s", target)
    _pool = await asyncpg.create_pool(dsn, min_size=2, max_size=10)
    async with _pool.acquire() as conn:
        await _create_tables_postgres(conn)
    logger.info("Database initialized (postgres)")


async def get_pool() -> Any:
    if _pool is None:
        raise RuntimeError("Database pool not initialized. Call init_db() first.")
    return _pool


async def close_db() -> None:
    global _pool
    if _pool is not None:
        if _dialect == "mysql":
            _pool.close()
            await _pool.wait_closed()
        else:
            await _pool.close()
        _pool = None


async def _create_tables_mysql(cur: Any) -> None:
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version VARCHAR(191) PRIMARY KEY,
            applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS candidate_profiles (
            id VARCHAR(191) PRIMARY KEY,
            years_of_experience INT NOT NULL,
            experience_level VARCHAR(100) NOT NULL,
            target_role VARCHAR(255) NOT NULL,
            target_company_tier VARCHAR(100) NULL,
            target_package VARCHAR(100) NULL,
            current_tech_stack LONGTEXT NOT NULL,
            current_role_title VARCHAR(255) NULL,
            areas_of_strength LONGTEXT NOT NULL,
            areas_to_improve LONGTEXT NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            id VARCHAR(191) PRIMARY KEY,
            owner_id VARCHAR(191) NOT NULL DEFAULT 'legacy',
            question_prompt LONGTEXT NOT NULL,
            provider_id VARCHAR(100) NULL,
            phase VARCHAR(100) NOT NULL DEFAULT 'introduction',
            candidate_profile_id VARCHAR(191) NULL,
            candidate_profile_json LONGTEXT NULL,
            started_at DOUBLE NOT NULL,
            ended_at DOUBLE NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_sessions_owner_id (owner_id),
            CONSTRAINT fk_sessions_profile
                FOREIGN KEY (candidate_profile_id) REFERENCES candidate_profiles(id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    # Safe idempotent migration for existing MySQL/MariaDB databases.
    await cur.execute("SHOW COLUMNS FROM sessions LIKE 'owner_id'")
    if await cur.fetchone() is None:
        await cur.execute(
            "ALTER TABLE sessions ADD COLUMN owner_id VARCHAR(191) NOT NULL DEFAULT 'legacy' AFTER id"
        )
        await cur.execute("CREATE INDEX idx_sessions_owner_id ON sessions (owner_id)")
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS messages (
            id INT AUTO_INCREMENT PRIMARY KEY,
            session_id VARCHAR(191) NOT NULL,
            source VARCHAR(100) NOT NULL,
            text LONGTEXT NOT NULL,
            timestamp DOUBLE NOT NULL,
            INDEX idx_messages_session_id (session_id),
            CONSTRAINT fk_messages_session
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS diagram_snapshots (
            id INT AUTO_INCREMENT PRIMARY KEY,
            session_id VARCHAR(191) NOT NULL,
            version INT NOT NULL,
            snapshot_json LONGTEXT NOT NULL,
            timestamp DOUBLE NOT NULL,
            INDEX idx_diagram_snapshots_session_id (session_id),
            CONSTRAINT fk_diagram_snapshots_session
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS reports (
            session_id VARCHAR(191) PRIMARY KEY,
            report_json LONGTEXT NOT NULL,
            generated_at DOUBLE NOT NULL,
            CONSTRAINT fk_reports_session
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS question_bank (
            id INT AUTO_INCREMENT PRIMARY KEY,
            question_text LONGTEXT NOT NULL,
            target_role VARCHAR(255) NULL,
            difficulty_level VARCHAR(100) NULL,
            tags LONGTEXT NULL,
            source VARCHAR(100) DEFAULT 'ai_generated',
            used_count INT DEFAULT 0,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS code_submissions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            session_id VARCHAR(191) NOT NULL,
            challenge_index INT NOT NULL,
            prompt LONGTEXT NOT NULL,
            language VARCHAR(100) NOT NULL,
            code LONGTEXT NOT NULL,
            submitted_at DOUBLE NOT NULL,
            INDEX idx_code_submissions_session_id (session_id),
            CONSTRAINT fk_code_submissions_session
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS user_api_keys (
            owner_id VARCHAR(191) NOT NULL,
            provider VARCHAR(50) NOT NULL DEFAULT 'groq',
            encrypted_key LONGTEXT NOT NULL,
            key_hint VARCHAR(32) NOT NULL,
            updated_at DOUBLE NOT NULL,
            PRIMARY KEY (owner_id, provider)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id VARCHAR(191) PRIMARY KEY,
            email VARCHAR(191) NOT NULL UNIQUE,
            full_name VARCHAR(191) NULL,
            password_hash VARCHAR(255) NOT NULL,
            candidate_profile_json LONGTEXT NULL,
            created_at DOUBLE NOT NULL,
            updated_at DOUBLE NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute("""
        CREATE TABLE IF NOT EXISTS auth_tokens (
            token_hash VARCHAR(64) PRIMARY KEY,
            user_id VARCHAR(191) NOT NULL,
            created_at DOUBLE NOT NULL,
            expires_at DOUBLE NOT NULL,
            INDEX idx_auth_tokens_user_id (user_id),
            CONSTRAINT fk_auth_tokens_user
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    """)
    await cur.execute(
        "INSERT IGNORE INTO schema_migrations (version) VALUES (%s)",
        ("001_initial_mysql",),
    )


async def _create_tables_postgres(conn: Any) -> None:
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
            owner_id TEXT NOT NULL DEFAULT 'legacy',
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
    await conn.execute(
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT 'legacy';"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_sessions_owner_id ON sessions(owner_id);"
    )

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
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS user_api_keys (
            owner_id TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'groq',
            encrypted_key TEXT NOT NULL,
            key_hint TEXT NOT NULL,
            updated_at DOUBLE PRECISION NOT NULL,
            PRIMARY KEY (owner_id, provider)
        );
    """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            full_name TEXT,
            password_hash TEXT NOT NULL,
            candidate_profile_json JSONB,
            created_at DOUBLE PRECISION NOT NULL,
            updated_at DOUBLE PRECISION NOT NULL
        );
    """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS auth_tokens (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at DOUBLE PRECISION NOT NULL,
            expires_at DOUBLE PRECISION NOT NULL
        );
    """)
    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_auth_tokens_user_id
        ON auth_tokens(user_id);
    """)
    await conn.execute(
        "INSERT INTO schema_migrations (version) VALUES ('001_initial_postgres') "
        "ON CONFLICT (version) DO NOTHING"
    )
