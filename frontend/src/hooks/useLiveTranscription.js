import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTimestamp } from '../utils/formatTime.js';

const DEFAULT_WS_URL = 'ws://localhost:4000/ws/transcribe';
const WORKLET_MODULE_URL = '/audio/pcm-processor.js';

/**
 * Streams 16 kHz mono signed 16-bit little-endian PCM audio from an existing
 * microphone MediaStream over WebSocket to the backend /ws/transcribe endpoint,
 * and manages partial + deduplicated final transcription results.
 */
export function useLiveTranscription() {
  const wsRef = useRef(null);
  const audioContextRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const workletNodeRef = useRef(null);
  const silentGainRef = useRef(null);
  const seenResultIdsRef = useRef(new Set());
  const getTimestampRef = useRef(() => 0);
  const manualStopRef = useRef(false);

  const [connectionStatus, setConnectionStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'error'
  const [error, setError] = useState(null);
  const [finalSegments, setFinalSegments] = useState([]);
  const [partialText, setPartialText] = useState('');

  const wsUrl =
    import.meta.env.VITE_TRANSCRIBE_WS_URL?.trim() || DEFAULT_WS_URL;

  const cleanupAudioGraph = useCallback(async () => {
    try {
      workletNodeRef.current?.port?.postMessage('flush');
    } catch {
      // Ignore if port is closed
    }

    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      workletNodeRef.current = null;
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }

    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      silentGainRef.current = null;
    }

    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      if (ctx.state !== 'closed') {
        try {
          await ctx.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }, []);

  const stopTranscription = useCallback(async () => {
    manualStopRef.current = true;
    await cleanupAudioGraph();

    const ws = wsRef.current;
    wsRef.current = null;

    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'stop' }));
        } catch {
          // Ignore send errors
        }
      }
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(1000, 'Recording stopped');
      }
    }

    setPartialText('');
    setConnectionStatus((prev) => (prev === 'error' ? prev : 'disconnected'));
  }, [cleanupAudioGraph]);

  const startTranscription = useCallback(
    async (mediaStream, getTimestampSeconds) => {
      if (!mediaStream) {
        setConnectionStatus('error');
        setError('No active microphone stream available for transcription.');
        return false;
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx || !AudioCtx.prototype?.audioWorklet) {
        setConnectionStatus('error');
        setError(
          'Your browser does not support AudioWorklet for real-time audio streaming.'
        );
        return false;
      }

      await stopTranscription();
      manualStopRef.current = false;
      getTimestampRef.current = getTimestampSeconds || (() => 0);

      setError(null);
      setPartialText('');
      setConnectionStatus('connecting');

      try {
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (typeof event.data !== 'string') return;

          try {
            const payload = JSON.parse(event.data);

            if (payload.type === 'status') {
              if (payload.status === 'connected') {
                setConnectionStatus('connected');
                setError(null);
              } else if (payload.status === 'connecting') {
                setConnectionStatus('connecting');
              } else if (payload.status === 'disconnected') {
                setPartialText('');
                setConnectionStatus((prev) =>
                  prev === 'error' ? prev : 'disconnected'
                );
              }
              return;
            }

            if (payload.type === 'transcript') {
              const text = (payload.text || '').trim();
              if (!text) return;

              if (payload.isPartial) {
                setPartialText(text);
              } else {
                setPartialText('');
                const resultKey =
                  payload.resultId ||
                  `final-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

                if (!seenResultIdsRef.current.has(resultKey)) {
                  seenResultIdsRef.current.add(resultKey);
                  const tsSeconds = getTimestampRef.current();
                  setFinalSegments((prev) => [
                    ...prev,
                    {
                      id: resultKey,
                      text,
                      timestampSeconds: tsSeconds,
                      timestampFormatted: formatTimestamp(tsSeconds),
                    },
                  ]);
                }
              }
              return;
            }

            if (payload.type === 'error') {
              setPartialText('');
              setConnectionStatus('error');
              setError(
                payload.message || 'Amazon Transcribe reported an error.'
              );
            }
          } catch {
            // Ignore malformed JSON messages
          }
        };

        ws.onerror = () => {
          if (manualStopRef.current) return;
          setConnectionStatus('error');
          setError(
            `Could not connect to transcription server at ${wsUrl}. Make sure the backend is running.`
          );
        };

        ws.onclose = () => {
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          cleanupAudioGraph();
          setPartialText('');
          if (!manualStopRef.current) {
            setConnectionStatus((prev) =>
              prev === 'error' ? prev : 'disconnected'
            );
          }
        };

        // Wait for WebSocket open before starting the AudioWorklet pipeline
        await new Promise((resolve, reject) => {
          const onOpen = () => {
            ws.removeEventListener('error', onFail);
            resolve();
          };
          const onFail = () => {
            ws.removeEventListener('open', onOpen);
            reject(
              new Error(
                `Unable to connect to transcription WebSocket (${wsUrl}). Ensure the backend server is running.`
              )
            );
          };
          ws.addEventListener('open', onOpen, { once: true });
          ws.addEventListener('error', onFail, { once: true });
        });

        // Build Web Audio graph reusing the existing microphone MediaStream
        const audioContext = new AudioCtx();
        audioContextRef.current = audioContext;

        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }

        await audioContext.audioWorklet.addModule(WORKLET_MODULE_URL);

        const sourceNode = audioContext.createMediaStreamSource(mediaStream);
        const workletNode = new AudioWorkletNode(
          audioContext,
          'pcm-resampler-processor',
          {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          }
        );

        // Route through zero-gain node so browsers keep pulling audio without feedback
        const silentGain = audioContext.createGain();
        silentGain.gain.value = 0;

        workletNode.port.onmessage = (event) => {
          if (
            wsRef.current &&
            wsRef.current.readyState === WebSocket.OPEN &&
            event.data instanceof ArrayBuffer
          ) {
            wsRef.current.send(event.data);
          }
        };

        sourceNode.connect(workletNode);
        workletNode.connect(silentGain);
        silentGain.connect(audioContext.destination);

        sourceNodeRef.current = sourceNode;
        workletNodeRef.current = workletNode;
        silentGainRef.current = silentGain;

        return true;
      } catch (err) {
        await cleanupAudioGraph();
        if (wsRef.current) {
          wsRef.current.close();
          wsRef.current = null;
        }
        setConnectionStatus('error');
        setError(
          err?.message || 'Failed to start real-time speech transcription.'
        );
        return false;
      }
    },
    [cleanupAudioGraph, stopTranscription, wsUrl]
  );

  const resetTranscription = useCallback(async () => {
    await stopTranscription();
    seenResultIdsRef.current.clear();
    setFinalSegments([]);
    setPartialText('');
    setError(null);
    setConnectionStatus('disconnected');
  }, [stopTranscription]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      manualStopRef.current = true;
      cleanupAudioGraph();
      if (wsRef.current) {
        wsRef.current.close(1000, 'Component unmounted');
        wsRef.current = null;
      }
    };
  }, [cleanupAudioGraph]);

  return {
    connectionStatus,
    error,
    finalSegments,
    partialText,
    startTranscription,
    stopTranscription,
    resetTranscription,
  };
}
