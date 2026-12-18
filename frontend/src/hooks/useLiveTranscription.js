import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTimestamp } from '../utils/formatTime.js';

const DEFAULT_WS_URL = 'ws://localhost:4000/ws/transcribe';
const WORKLET_MODULE_URL = '/audio/pcm-processor.js';
export function useLiveTranscription() {
  const wsRef = useRef(null);
  const audioContextRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const workletNodeRef = useRef(null);
  const silentGainRef = useRef(null);
  const seenResultIdsRef = useRef(new Set());
  const getTimestampRef = useRef(() => 0);
  const manualStopRef = useRef(false);
  const sessionTokenRef = useRef(0);
  const isBackendConnectedRef = useRef(false);
  const stopCloseTimerRef = useRef(null);

  const [connectionStatus, setConnectionStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'recording' | 'error'
  const [error, setError] = useState(null);
  const [finalSegments, setFinalSegments] = useState([]);
  const [partialText, setPartialText] = useState('');

  const wsUrl =
    import.meta.env.VITE_TRANSCRIBE_WS_URL?.trim() || DEFAULT_WS_URL;

  const clearStopCloseTimer = useCallback(() => {
    if (stopCloseTimerRef.current) {
      clearTimeout(stopCloseTimerRef.current);
      stopCloseTimerRef.current = null;
    }
  }, []);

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

  const closeSocketImmediately = useCallback(
    (reason = 'Session closed') => {
      clearStopCloseTimer();
      isBackendConnectedRef.current = false;
      const ws = wsRef.current;
      wsRef.current = null;
      if (
        ws &&
        (ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING)
      ) {
        try {
          ws.close(1000, reason);
        } catch {
          // Ignore close errors
        }
      }
    },
    [clearStopCloseTimer]
  );

  const stopTranscription = useCallback(async () => {
    sessionTokenRef.current += 1;
    manualStopRef.current = true;
    isBackendConnectedRef.current = false;
    clearStopCloseTimer();

    await cleanupAudioGraph();

    const ws = wsRef.current;
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'stop' }));
        } catch {
          // Ignore send errors
        }
        // Allow enough time for Amazon Transcribe (ap-southeast-2) to flush the final sentence
        stopCloseTimerRef.current = setTimeout(() => {
          if (wsRef.current === ws) {
            wsRef.current = null;
            if (
              ws.readyState === WebSocket.OPEN ||
              ws.readyState === WebSocket.CONNECTING
            ) {
              ws.close(1000, 'Recording stopped');
            }
          }
        }, 2500);
      } else {
        closeSocketImmediately('Recording stopped');
      }
    }

    setPartialText('');
    setConnectionStatus((prev) => (prev === 'error' ? prev : 'disconnected'));
  }, [cleanupAudioGraph, clearStopCloseTimer, closeSocketImmediately]);

  const startTranscription = useCallback(
    async (mediaStream, getTimestampSeconds, sessionId = null) => {
      if (!mediaStream) {
        setConnectionStatus('error');
        setError('No active microphone stream available for transcription.');
        return false;
      }

      const hasLiveAudioTrack = mediaStream
        .getAudioTracks()
        .some((track) => track.readyState === 'live');
      if (!hasLiveAudioTrack) {
        setConnectionStatus('error');
        setError('Microphone audio track is no longer active.');
        return false;
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (
        !AudioCtx ||
        !('audioWorklet' in AudioCtx.prototype) ||
        typeof AudioWorkletNode === 'undefined'
      ) {
        setConnectionStatus('error');
        setError(
          'Your browser does not support AudioWorklet for real-time audio streaming.'
        );
        return false;
      }

      // Immediately close any prior socket/audio graph to prevent duplicate connections
      closeSocketImmediately('Starting new transcription session');
      await cleanupAudioGraph();

      const token = ++sessionTokenRef.current;
      manualStopRef.current = false;
      isBackendConnectedRef.current = false;
      getTimestampRef.current = getTimestampSeconds || (() => 0);

      setError(null);
      setPartialText('');
      setConnectionStatus('connecting');

      try {
        const params = new URLSearchParams();
        if (sessionId) {
          params.set('sessionId', sessionId);
        }
        const currentOffsetSec = Math.max(
          0,
          Number(getTimestampRef.current?.() || 0)
        );
        if (currentOffsetSec > 0) {
          params.set('offsetSec', String(currentOffsetSec));
        }
        const queryString = params.toString();
        const targetWsUrl = queryString
          ? `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}${queryString}`
          : wsUrl;
        const ws = new WebSocket(targetWsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (wsRef.current !== ws || typeof event.data !== 'string') return;

          try {
            const payload = JSON.parse(event.data);

            if (payload.type === 'status') {
              if (payload.status === 'connected') {
                isBackendConnectedRef.current = true;
                setConnectionStatus('connected');
                setError(null);
              } else if (payload.status === 'connecting') {
                setConnectionStatus('connecting');
              } else if (payload.status === 'disconnected') {
                isBackendConnectedRef.current = false;
                setPartialText('');
                setConnectionStatus((prev) =>
                  prev === 'error' ? prev : 'disconnected'
                );
                if (manualStopRef.current && wsRef.current === ws) {
                  closeSocketImmediately('Transcription session ended');
                }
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
                  const arrivalSeconds = getTimestampRef.current();
                  const startTime =
                    typeof payload.startTime === 'number' &&
                      Number.isFinite(payload.startTime)
                      ? payload.startTime
                      : null;
                  const endTime =
                    typeof payload.endTime === 'number' &&
                      Number.isFinite(payload.endTime)
                      ? payload.endTime
                      : null;
                  const items = Array.isArray(payload.items)
                    ? payload.items
                    : [];
                  const primarySeconds =
                    startTime !== null ? Math.floor(startTime) : arrivalSeconds;

                  setFinalSegments((prev) => [
                    ...prev,
                    {
                      id: resultKey,
                      text,
                      startTime,
                      endTime,
                      items,
                      arrivalTimestampSeconds: arrivalSeconds,
                      timestampSeconds: primarySeconds,
                      timestampFormatted: formatTimestamp(primarySeconds),
                    },
                  ]);
                }
              }
              return;
            }

            if (payload.type === 'error') {
              isBackendConnectedRef.current = false;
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
          if (wsRef.current !== ws || manualStopRef.current) return;
          isBackendConnectedRef.current = false;
          setConnectionStatus('error');
          setError(
            `Could not connect to transcription server at ${wsUrl}. Make sure the backend is running.`
          );
        };

        ws.onclose = (event) => {
          if (wsRef.current !== ws) return;
          wsRef.current = null;
          clearStopCloseTimer();
          isBackendConnectedRef.current = false;
          cleanupAudioGraph();
          setPartialText('');
          if (!manualStopRef.current) {
            if (event.code !== 1000) {
              setConnectionStatus('error');
              setError(
                (prev) =>
                  prev ||
                  'Live transcription disconnected unexpectedly. Local audio recording continues.'
              );
            } else {
              setConnectionStatus((prev) =>
                prev === 'error' ? prev : 'disconnected'
              );
            }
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

        // Abort if stopped or superseded while connecting
        if (sessionTokenRef.current !== token || wsRef.current !== ws) {
          if (
            ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CONNECTING
          ) {
            ws.close(1000, 'Superseded');
          }
          return false;
        }

        // Build Web Audio graph reusing the existing microphone MediaStream
        const audioContext = new AudioCtx();
        audioContextRef.current = audioContext;

        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }

        await audioContext.audioWorklet.addModule(WORKLET_MODULE_URL);

        // Abort if stopped or superseded while initializing AudioWorklet
        if (sessionTokenRef.current !== token || wsRef.current !== ws) {
          await cleanupAudioGraph();
          return false;
        }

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
            wsRef.current === ws &&
            ws.readyState === WebSocket.OPEN &&
            event.data instanceof ArrayBuffer
          ) {
            ws.send(event.data);
            if (isBackendConnectedRef.current && !manualStopRef.current) {
              setConnectionStatus((prev) =>
                prev === 'connected' ? 'recording' : prev
              );
            }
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
        if (sessionTokenRef.current !== token) {
          return false;
        }
        await cleanupAudioGraph();
        closeSocketImmediately('Transcription start failed');
        setConnectionStatus('error');
        setError(
          err?.message || 'Failed to start real-time speech transcription.'
        );
        return false;
      }
    },
    [cleanupAudioGraph, clearStopCloseTimer, closeSocketImmediately, wsUrl]
  );

  const resetTranscription = useCallback(async () => {
    sessionTokenRef.current += 1;
    manualStopRef.current = true;
    await cleanupAudioGraph();
    closeSocketImmediately('Session reset');
    seenResultIdsRef.current.clear();
    setFinalSegments([]);
    setPartialText('');
    setError(null);
    setConnectionStatus('disconnected');
  }, [cleanupAudioGraph, closeSocketImmediately]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      manualStopRef.current = true;
      cleanupAudioGraph();
      closeSocketImmediately('Component unmounted');
    };
  }, [cleanupAudioGraph, closeSocketImmediately]);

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
