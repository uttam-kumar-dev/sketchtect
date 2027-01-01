import { useCallback, useEffect, useRef, useState } from "react";

const TARGET_SAMPLE_RATE = 16000;

// Energy-based VAD. Simple and dependency free, which fits the local
// first philosophy of this project, at the cost of being less robust
// than a model based VAD in noisy rooms. A natural upgrade path is
// swapping this for something like @ricky0123/vad-web (Silero VAD)
// without touching the websocket protocol at all, the callbacks below
// are the only contract that matters.
const MIN_SPEECH_RMS_THRESHOLD = 0.018;
const MAX_SPEECH_RMS_THRESHOLD = 0.06;
// After AI/system TTS stops speaking, ignore microphone energy briefly so
// speaker reverb or acoustic tail cannot re-trigger a self-listening loop.
const POST_SPEECH_COOLDOWN_MS = 900;
// Consecutive above-threshold frames (~11ms each at 4096/48kHz) required
// before a turn is declared. 11 frames ≈ 120ms, enough to reject fan/AC noise.
const ONSET_CONFIRMATION_FRAMES = 11;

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

function rmsOf(input: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
  return Math.sqrt(sum / input.length);
}

function adaptiveHangoverMs(speechDurationMs: number): number {
  // Brief answers such as "yes" should feel snappy. Longer answers get
  // progressively more thinking room before the interviewer takes a turn.
  if (speechDurationMs < 900) return 800;
  if (speechDurationMs < 3_000) return 1_150;
  return 1_450;
}

export interface VadCallbacks {
  onAudioChunk: (data: ArrayBuffer) => void;
  onTurnStart: (sampleRate: number) => void;
  onTurnEnd: () => void;
  /** Called the instant speech is detected while the interviewer is still talking. */
  onBargeIn: () => void;
}

/**
 * Continuous, always listening voice capture with automatic turn
 * detection. This is what makes voice mode feel "long lived" rather
 * than walkie talkie: the candidate never has to press anything, they
 * just talk, and can interrupt the interviewer mid sentence.
 */
export function useVoiceActivityDetection(callbacks: VadCallbacks) {
  const [isActive, setIsActive] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false); // candidate currently talking

  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);

  const isAiSpeakingRef = useRef(false);
  const aiStoppedAtRef = useRef(0);
  const inSpeechRef = useRef(false);
  const lastSpeechAtRef = useRef(0);
  const speechStartedAtRef = useRef(0);
  const noiseFloorRef = useRef(MIN_SPEECH_RMS_THRESHOLD / 2);
  const onsetFramesRef = useRef(0);

  const setAiSpeaking = useCallback((speaking: boolean) => {
    if (speaking && !isAiSpeakingRef.current) {
      // Discard any partial turn captured right as playback started so the
      // interviewer's own voice is never flushed as a candidate message.
      inSpeechRef.current = false;
      onsetFramesRef.current = 0;
      setIsSpeaking(false);
    } else if (!speaking && isAiSpeakingRef.current) {
      aiStoppedAtRef.current = performance.now();
    }
    isAiSpeakingRef.current = speaking;
  }, []);

  const start = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);

    processor.onaudioprocess = (event) => {
      const now = performance.now();
      // Ignore microphone input while AI or browser fallback TTS is speaking
      // and during a short post-speech cooldown to prevent echo loops.
      const inCooldown =
        aiStoppedAtRef.current > 0 && now - aiStoppedAtRef.current < POST_SPEECH_COOLDOWN_MS;
      if (isAiSpeakingRef.current || inCooldown) {
        onsetFramesRef.current = 0;
        if (inSpeechRef.current) {
          inSpeechRef.current = false;
          setIsSpeaking(false);
        }
        return;
      }

      const input = event.inputBuffer.getChannelData(0);
      const energy = rmsOf(input);
      const pcm16 = downsampleToPcm16(input, audioContext.sampleRate);
      // Learn the room's background level only while not in a candidate
      // turn. This makes quiet microphones more sensitive without making
      // fans or keyboard noise continually trigger the interviewer.
      if (!inSpeechRef.current) {
        noiseFloorRef.current = noiseFloorRef.current * 0.94 + energy * 0.06;
      }
      const threshold = Math.min(
        MAX_SPEECH_RMS_THRESHOLD,
        Math.max(MIN_SPEECH_RMS_THRESHOLD, noiseFloorRef.current * 4.5),
      );

      if (energy > threshold) {
        lastSpeechAtRef.current = now;
        onsetFramesRef.current += 1;

        if (!inSpeechRef.current && onsetFramesRef.current >= ONSET_CONFIRMATION_FRAMES) {
          inSpeechRef.current = true;
          speechStartedAtRef.current = now;
          callbacks.onTurnStart(TARGET_SAMPLE_RATE);
          setIsSpeaking(true);
        }
        if (inSpeechRef.current) {
          callbacks.onAudioChunk(pcm16);
        }
      } else if (inSpeechRef.current) {
        onsetFramesRef.current = 0;
        // Keep sending audio through the hangover window so the tail
        // of the last word is not cut off.
        callbacks.onAudioChunk(pcm16);

        const silenceDuration = now - lastSpeechAtRef.current;

        const speechDuration = now - speechStartedAtRef.current;
        if (silenceDuration > adaptiveHangoverMs(speechDuration)) {
          inSpeechRef.current = false;
          onsetFramesRef.current = 0;
          setIsSpeaking(false);
          callbacks.onTurnEnd();
        }
      }
    };

    source.connect(processor);
    processor.connect(audioContext.destination);

    audioContextRef.current = audioContext;
    streamRef.current = stream;
    processorRef.current = processor;
    setIsActive(true);
  }, [callbacks]);

  const stop = useCallback(() => {
    processorRef.current?.disconnect();
    audioContextRef.current?.close();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    processorRef.current = null;
    audioContextRef.current = null;
    streamRef.current = null;
    inSpeechRef.current = false;
    onsetFramesRef.current = 0;
    setIsSpeaking(false);
    setIsActive(false);
  }, []);

  useEffect(() => stop, [stop]);

  return { isActive, isSpeaking, start, stop, setAiSpeaking };
}
