# Sketchtect

**Live Demo:** [sdi.certstack.dev](https://sdi.certstack.dev) (SDI: System Design Interview)

Sketchtect is an open source system design interview workbench with an AI interviewer, live architecture diagramming canvas, voice/text interaction, and post-session evaluation scorecards.

Candidates can create an account, import a resume (or fill the dossier manually), receive an automatically tailored problem brief, collaborate with the AI interviewer via chat or voice while wiring architecture diagrams, resume incomplete sessions anytime, and review full transcripts with rendered diagram snapshots.

## Screenshots

### Candidate Intake & Resume Import
![Candidate Intake & Resume Import](docs/screenshots/candidate-intake.png)

### Pre-Interview Briefing
![Pre-Interview Briefing](docs/screenshots/interview-briefing.png)

### Session History
![Session History](docs/screenshots/session-history.png)

### Session Replay with Architecture Snapshot
![Session Replay with Architecture Snapshot](docs/screenshots/session-replay.png)

## Key Features

- **Accounts & DB-backed profiles:** Instant email/password signup and login (no email verification required) using salted `scrypt` password hashing and revocable SHA-256 hashed `HttpOnly` session cookies. Candidate dossiers persist in PostgreSQL or MySQL/MariaDB instead of `localStorage`.
- **Resume import & optical scanner preview:** Upload `.pdf`, `.docx`, `.txt`, or `.md` resumes (up to 5 MB) with live browser preview and scanning overlay. Screen-checked for prompt injection and content sufficiency before AI extraction, with full manual editing before saving.
- **Automated unique problem assignment:** Automatically generates role- and experience-calibrated system design prompts from varied domain angles, avoiding repeating recent questions.
- **Low-latency streaming chat & voice:**
  - Token-by-token text streaming over WebSocket with persistent keep-alive HTTP pooling.
  - Independent **speaker mute/unmute** control separated from microphone controls (Push-to-Talk and Hands-Free VAD with echo cancellation and rate-limit loop protection).
  - Sentence-pipelined TTS synthesis with Groq Orpheus and Groq Whisper STT.
  - Clear frontend rate-limit handling (`API limit reached. Retry after 24 hours.`).
- **Context management & objective-gated phases:** Bounded sliding-window prompt context with background rolling `<interview_memory>` summaries and recency focus anchors (without ever deleting saved chat transcripts, diagrams, or code from history). Phases advance when exit criteria are satisfied.
- **Live architecture canvas & circuit wiring:** Built on React Flow with collision-free grid node placement, custom orthogonal `WireEdge` routing (auto obstacle avoidance, parallel lane spreading, and manual top/bottom/left/right bus routes), freehand annotation canvas, and full read-only diagram rendering in **Session Replay**.
- **Bring Your Own API Key (BYOK):** Users can save, edit, or delete a personal Groq API key stored encrypted at rest (Fernet AES-128-CBC + HMAC-SHA256) with automatic fallback to the system key and post-interview rotation reminders.
- **Layered security:**
  - Prompt-injection and jailbreak guard (`prompt_guard.py`) with normalization, Base64/leetspeak decoding, heuristics, and an in-memory `numpy` embedding similarity index across profile, resume, prompt, chat, voice, diagram, and code inputs.
  - Streaming tag sanitizer (`StreamingSanitizer`) and Tier-2 AI output verifier (`output_verifier.py`) with `reply_replace` rollback.
  - Per-user ownership isolation (`owner_id`) across sessions, history, reports, exports, resume, API keys, and WebSockets.
  - WebSocket origin validation, payload/voice buffer caps, sliding-window rate limits, and security response headers.
- **Evaluations & Session History:** Scored rubric report, Markdown export, telemetry (thinking times, phase durations, diagram edits), searchable archive table, one-click **Resume** for incomplete sessions, and full **Session Replay**.

## Tech Stack

- **Backend:** FastAPI, Uvicorn, Pydantic, HTTPX, WebSockets, `asyncpg` (PostgreSQL), `aiomysql`/`PyMySQL` (MySQL/MariaDB), `pypdf`, `cryptography`, `numpy`
- **Frontend:** React 18, TypeScript, Vite, React Flow, Monaco Editor
- **Providers:** Groq API (LLM, Whisper STT, Orpheus TTS), Ollama (local LLM), ElevenLabs (optional TTS)

## Setup with Docker

```bash
cd docker
cp .env.example .env
# Edit .env with your APP_ENV, API_KEY_ENCRYPTION_SECRET, DATABASE_URL, and provider keys
docker compose up --build
```

Open `http://localhost:5173`.

## Local Development (Python Virtual Environment)

### 1. Backend

```bash
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
source .venv/bin/activate

pip install -r apps/server/requirements.txt
cp docker/.env.example apps/server/.env
```

Set `DATABASE_URL` in `apps/server/.env` to either PostgreSQL or MySQL/MariaDB:

```env
# PostgreSQL
DATABASE_URL=postgresql://sketchtect:sketchtect@localhost:5432/sketchtect

# MySQL / MariaDB (e.g. XAMPP)
DATABASE_URL=mysql://root:@127.0.0.1:3306/sketchtect
```

For Groq (recommended for low-latency chat and voice):

```env
DEFAULT_MODEL_PROVIDER=groq
GROQ_API_KEY=your_groq_api_key
GROQ_MODEL=llama-3.3-70b-versatile
GROQ_TTS_VOICE=autumn
DEFAULT_STT_PROVIDER=groq_whisper
DEFAULT_TTS_PROVIDER=groq_orpheus
```

Run the API server:

```bash
cd apps/server
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 2. Frontend

```bash
npm install
npm run dev:web
```

Open `http://localhost:5173`.

## Production Configuration Checklist

When running with `APP_ENV=production`:
- Set `API_KEY_ENCRYPTION_SECRET` to a random string of at least 32 characters (server fails fast otherwise).
- Set `CORS_ORIGINS` to your explicit production origin(s) (wildcard `*` is rejected).
- Terminate HTTPS at a reverse proxy (e.g. Nginx) so `HttpOnly; Secure; SameSite=Lax` cookies and `wss://` WebSockets operate securely.
- OpenAPI docs (`/docs`, `/redoc`, `/openapi.json`) are disabled automatically in production.
- Never commit `.env` files or `.encryption_key` to Git.

*(Note: For multi-replica horizontal scaling, replace the in-memory rate limiter in `apps/server/app/security/rate_limit.py` with Redis.)*

## Project Layout

```text
apps/
  server/
    app/
      gateway/        WebSocket handler (streaming, pipelined TTS, auth, caps)
      models/         LLM provider registry (Ollama, Groq) with shared HTTP pool
      orchestrator/   State machine, prompts, read-only context window & summary
      report/         Metrics, scoring rubric, Markdown export
      repositories/   Dual PostgreSQL / MySQL data access layer
      schemas/        Pydantic contracts (session, diagram, candidate profile)
      security/       Auth, Fernet key vault, prompt guard, output verifier,
                      resume parser, sliding-window rate limiter
      voice/          STT/TTS provider registry
  web/
    src/
      api/            Cookie-authenticated REST & WebSocket client
      components/     Intake/resume scanner, briefing, chat, React Flow canvas,
                      WireEdge router, report scorecard, history, replay, auth, BYOK
      hooks/          Interview session, voice capture/playback, VAD
packages/
  diagram-schema/     Shared TypeScript diagram contract
  shared-types/       Shared session and WebSocket message types
docker/
  .env.example
  docker-compose.yml
```

## License

MIT
