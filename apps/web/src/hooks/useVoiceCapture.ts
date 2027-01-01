import { useCallback, useRef, useState } from "react";

const TARGET_SAMPLE_RATE = 16000;

/**
 * Converts a Float32 audio buffer at the AudioContext's native sample
 * rate down to 16kHz PCM16, which is what the server side STT
 * providers expect. Simple linear resampling, good enough for speech.
 */
function downsampleToPcm16(input: Float32Array, inputSampleRate: number): ArrayBuffer {
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outLength = Math.floor(input.length / ratio);
  const pcm16 = new Int16Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcIndex = Math.floor(i * ratio);
    const sample = Math.max(-1, Math.min(1, input[srcIndex]));
    pcm16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return pcm16.buffer;
}

export interface VoiceCaptureCallbacks {
  onAudioChunk: (data: ArrayBuffer) => void;
  onTurnStart: (sampleRate: number) => void;
  onTurnEnd: () => void;
}

/**
 * Push to talk voice capture. Full always-on turn taking with voice
 * activity detection is a real project on its own, this hook gives a
 * solid push to talk experience now and is the natural place to add
 * VAD-based auto turn-end later without changing the wire protocol.
 *
 * This hook only captures and downsamples microphone audio, it does
 * not know about the websocket. The parent wires onAudioChunk /
 * onTurnStart / onTurnEnd into the session socket.
 */
export function useVoiceCapture(callbacks: VoiceCaptureCallbacks) {
  const [isListening, setIsListening] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isListeningRef = useRef(false);
  const isStartingRef = useRef(false);

  const startListening = useCallback(async () => {
    if (isListeningRef.current || isStartingRef.current) return;
    isStartingRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const audioContext = new AudioContext();
      // The user may click stop while the permission prompt is open.
      // In that case, release the newly granted stream without starting
      // an unintended recording session.
      if (!isStartingRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        await audioContext.close();
        return;
      }
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);

      processor.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        callbacks.onAudioChunk(downsampleToPcm16(input, audioContext.sampleRate));
      };

      source.connect(processor);
      processor.connect(audioContext.destination);

      audioContextRef.current = audioContext;
      streamRef.current = stream;
      processorRef.current = processor;

      callbacks.onTurnStart(TARGET_SAMPLE_RATE);
      isListeningRef.current = true;
      setIsListening(true);
    } finally {
      isStartingRef.current = false;
    }
  }, [callbacks]);

  const stopListening = useCallback(() => {
    if (!isListeningRef.current && !isStartingRef.current) return;
    processorRef.current?.disconnect();
    audioContextRef.current?.close();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    processorRef.current = null;
    audioContextRef.current = null;
    streamRef.current = null;

    if (isListeningRef.current) callbacks.onTurnEnd();
    isListeningRef.current = false;
    isStartingRef.current = false;
    setIsListening(false);
  }, [callbacks]);

  const toggleListening = useCallback(() => {
    if (isListeningRef.current || isStartingRef.current) stopListening();
    else void startListening();
  }, [startListening, stopListening]);

  return { isListening, startListening, stopListening, toggleListening };
}

/**
 * Plays back a queue of WAV blobs one after another. The server sends
 * one WAV chunk per sentence (see LocalPyttsx3Tts), so chunks are
 * played back to back rather than concatenated as raw bytes.
 */
export function useVoicePlayback() {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isMuted, setIsMutedState] = useState(false);
  const mutedRef = useRef(false);
  const queueRef = useRef<Blob[]>([]);
  const receivingRef = useRef(false);
  const isPlayingRef = useRef(false);
  const fallbackTextRef = useRef("");
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const currentUrlRef = useRef<string | null>(null);

  const speakFallback = useCallback(() => {
    if (mutedRef.current) {
      setIsSpeaking(false);
      return;
    }
    const text = fallbackTextRef.current.trim();
    if (!text || !("speechSynthesis" in window)) {
      setIsSpeaking(false);
      return;
    }
    fallbackTextRef.current = "";
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1;
    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    setIsSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }, []);

  const playNext = useCallback(() => {
    if (mutedRef.current || isPlayingRef.current) return;
    const next = queueRef.current.shift();
    if (!next) {
      // TTS can be unavailable on a local server (for example in a
      // container without an OS speech engine). The browser fallback
      // makes the interviewer still speak in that case.
      if (!receivingRef.current && fallbackTextRef.current) speakFallback();
      else if (!receivingRef.current) setIsSpeaking(false);
      currentAudioRef.current = null;
      return;
    }
    const url = URL.createObjectURL(next);
    const audio = new Audio(url);
    isPlayingRef.current = true;
    currentAudioRef.current = audio;
    currentUrlRef.current = url;
    audio.onended = () => {
      URL.revokeObjectURL(url);
      isPlayingRef.current = false;
      playNext();
    };
    audio.play().catch(() => {
      URL.revokeObjectURL(url);
      isPlayingRef.current = false;
      playNext();
    });
  }, [speakFallback]);

  const onAudioStart = useCallback((text: string) => {
    if (mutedRef.current) return;
    receivingRef.current = true;
    fallbackTextRef.current = text;
    setIsSpeaking(true);
  }, []);

  const onAudioChunk = useCallback((data: ArrayBuffer) => {
    if (mutedRef.current || !receivingRef.current) return;
    // Audio is independently playable WAV per sentence. Start as soon
    // as the first sentence is ready instead of waiting for the full reply.
    queueRef.current.push(new Blob([data], { type: "audio/wav" }));
    fallbackTextRef.current = "";
    playNext();
  }, [playNext]);

  const onAudioEnd = useCallback(() => {
    if (mutedRef.current) return;
    receivingRef.current = false;
    playNext();
  }, [playNext]);

  /** Immediately stops playback and drops anything queued or in flight, used for barge-in or mute. */
  const interrupt = useCallback(() => {
    receivingRef.current = false;
    queueRef.current = [];
    fallbackTextRef.current = "";
    isPlayingRef.current = false;
    if (currentAudioRef.current) {
      currentAudioRef.current.pause();
      currentAudioRef.current.onended = null;
      currentAudioRef.current = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    if (currentUrlRef.current) {
      URL.revokeObjectURL(currentUrlRef.current);
      currentUrlRef.current = null;
    }
    setIsSpeaking(false);
  }, []);

  const setMuted = useCallback((muted: boolean) => {
    mutedRef.current = muted;
    setIsMutedState(muted);
    if (muted) interrupt();
  }, [interrupt]);

  return { isSpeaking, isMuted, setMuted, onAudioStart, onAudioChunk, onAudioEnd, interrupt };
}
