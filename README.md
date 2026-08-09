# Sketchtect

Sketchtect is an open source platform for practising system design interviews with an AI interviewer. You talk to the AI, draw your architecture on a live diagram canvas, and get a scored report when the session ends.

Most interview prep tools are either a static resource (articles, videos) or a human mock interview you have to schedule. Sketchtect lets you practise end-to-end, on demand, without needing a partner or an internet-connected AI API. Local models via Ollama work out of the box. Hosted models like Groq are optional if you want lower latency.

## Features

- **Chat and voice** in the same session. Push to talk or let the voice activity detector handle turn-taking automatically.
- **Live diagram canvas** built on React Flow. The AI can see your diagram and ask questions about it.
- **Barge-in support.** Start talking while the AI is still responding and it stops immediately.
- **Scored report** at the end of every session. Requirements gathering, high level design, deep dive quality, tradeoff reasoning, and communication clarity are each scored. Thinking time and diagram edit count are tracked without a model call.
- **Local first.** No API key required to run. Ollama is the default provider.
- **Pluggable providers.** Swap in Groq for LLM and transcription, ElevenLabs for TTS. Each is a single env var away.

## Setup with Docker

This is the recommended way to run the full stack locally.

```bash
cd docker
cp .env.example .env        # optional, only needed if you want to change defaults or add API keys
docker compose up --build
```

Open `http://localhost:5173`.

### Ollama (local model)

Ollama is not bundled in the default compose file because the image is large and many people already have it running locally. Pick one option:

**Already have Ollama on your machine:** nothing to do. Make sure a model is pulled:

```bash
ollama pull llama3.1
```

**Want Ollama inside Docker:** uncomment the `ollama` service block in `docker/docker-compose.yml`, then:

```bash
docker compose up --build
docker compose exec ollama ollama pull llama3.1
```

**Want to skip local models and use Groq instead:** add these two lines to `docker/.env`:

```
GROQ_API_KEY=your_key_here
DEFAULT_MODEL_PROVIDER=groq
```

## Project layout

```
apps/
  server/   FastAPI backend: model providers, orchestrator, websocket gateway, voice pipeline, report engine
  web/      React client: chat panel and React Flow diagram canvas
packages/
  diagram-schema/   shared diagram contract (TypeScript, mirrored in Python at apps/server/app/schemas/diagram.py)
  shared-types/     shared session and websocket message types
docker/
  docker-compose.yml
```