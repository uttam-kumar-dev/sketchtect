"""
Local TTS using pyttsx3, which wraps the operating system's own speech
engine (espeak on Linux, NSSpeechSynthesizer on macOS, SAPI5 on
Windows). This is the default so voice mode works fully offline with
no API key and no large model download. Audio quality is noticeably
more robotic than a hosted provider like ElevenLabs, that tradeoff is
the whole point of having a local-first default.

pyttsx3 on Windows uses SAPI5 COM objects that must be created and used
on the same OS thread. asyncio.to_thread pulls from a thread pool, so
each call could land on a different thread, causing silent empty-WAV
failures. This provider pins all synthesis to a single dedicated daemon
thread via a work queue to avoid that problem.
"""

from __future__ import annotations

import asyncio
import logging
import os
import queue
import re
import tempfile
import threading
from typing import AsyncIterator

from app.voice.base_tts import TtsProvider

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")
logger = logging.getLogger("sketchtect.voice.tts")


def _split_sentences(text: str) -> list[str]:
    parts = [p.strip() for p in _SENTENCE_SPLIT.split(text.strip()) if p.strip()]
    return parts or [text.strip()]


class _PyttxsWorker:
    """
    Runs a pyttsx3 engine on a single dedicated thread so COM objects
    on Windows are never accessed from a foreign thread.
    """

    def __init__(self) -> None:
        self._q: queue.Queue = queue.Queue()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _run(self) -> None:
        import pyttsx3
        try:
            self._engine = pyttsx3.init()
        except Exception:
            logger.exception("pyttsx3 failed to initialise on worker thread")
            self._engine = None
            # drain the queue so callers don't hang
            while True:
                item = self._q.get()
                if item is None:
                    return
                fn, result_box = item
                result_box["error"] = RuntimeError("pyttsx3 init failed")
                result_box["done"].set()
            return
        while True:
            item = self._q.get()
            if item is None:
                return
            fn, result_box = item
            try:
                result_box["value"] = fn(self._engine)
            except Exception as exc:
                result_box["error"] = exc
            finally:
                result_box["done"].set()

    def run_sync(self, fn) -> bytes:
        result_box: dict = {"value": b"", "error": None, "done": threading.Event()}
        self._q.put((fn, result_box))
        result_box["done"].wait()
        if result_box["error"] is not None:
            raise result_box["error"]
        return result_box["value"]

    async def run_async(self, fn) -> bytes:
        return await asyncio.to_thread(self.run_sync, fn)


_worker: _PyttxsWorker | None = None
_worker_lock = threading.Lock()


def _get_worker() -> _PyttxsWorker:
    global _worker
    if _worker is None:
        with _worker_lock:
            if _worker is None:
                _worker = _PyttxsWorker()
    return _worker


def _make_synthesize_fn(text: str, rate: int, voice_id: str | None):
    def _fn(engine) -> bytes:
        engine.setProperty("rate", rate)
        if voice_id:
            engine.setProperty("voice", voice_id)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp_path = tmp.name
        try:
            engine.save_to_file(text, tmp_path)
            engine.runAndWait()
            with open(tmp_path, "rb") as f:
                return f.read()
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
    return _fn


class LocalPyttsx3Tts(TtsProvider):
    id = "local_pyttsx3"
    display_name = "Local voice (pyttsx3)"
    is_local = True

    def __init__(self, rate: int = 175, voice_id: str | None = None):
        self.rate = rate
        self.voice_id = voice_id

    async def synthesize_stream(self, text: str) -> AsyncIterator[bytes]:
        worker = _get_worker()
        for sentence in _split_sentences(text):
            try:
                fn = _make_synthesize_fn(sentence, self.rate, self.voice_id)
                audio = await worker.run_async(fn)
                if audio:
                    yield audio
            except Exception:
                logger.exception("Local TTS failed for a sentence")
                continue

    async def health_check(self) -> bool:
        try:
            worker = _get_worker()
            def _check(engine) -> bytes:
                return b"ok"
            await worker.run_async(_check)
            return True
        except Exception:
            return False
