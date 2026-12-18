import { useCallback, useEffect, useRef, useState } from 'react';

function getPreferredAudioMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function getMicErrorMessage(err) {
  if (!err) return 'Unable to access the microphone.';
  switch (err.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Microphone permission was denied. Allow microphone access in your browser settings to record cooking instructions.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was detected on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Your microphone is in use by another application.';
    case 'SecurityError':
      return 'Microphone recording requires a secure connection (HTTPS or localhost).';
    default:
      return err.message || 'Could not start audio recording.';
  }
}

/**
 * Manages microphone permission, MediaRecorder audio capture, and session-relative
 * elapsed duration. Independent of the camera stream so photo capture never
 * interrupts audio recording.
 */
export function useAudioRecorder({ onClipSaved } = {}) {
  const onClipSavedRef = useRef(onClipSaved);
  onClipSavedRef.current = onClipSaved;
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const currentChunksRef = useRef([]);
  const timerRef = useRef(null);
  const activeStartMsRef = useRef(null);
  const segmentStartSecondsRef = useRef(0);
  const accumulatedMsRef = useRef(0);
  const segmentUrlsRef = useRef([]);
  const clipCountRef = useRef(0);
  const isStartingRef = useRef(false);

  const [status, setStatus] = useState('idle'); // 'idle' | 'requesting' | 'recording' | 'stopped' | 'denied' | 'error' | 'unsupported'
  const [error, setError] = useState(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [segments, setSegments] = useState([]);
  const [mimeType, setMimeType] = useState('');

  const isSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const revokeAllSegmentUrls = useCallback(() => {
    segmentUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    segmentUrlsRef.current = [];
  }, []);

  const releaseMicrophone = useCallback(() => {
    clearTimer();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // Ignore if already stopped
      }
    }
    recorderRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, [clearTimer]);

  const startRecording = useCallback(async () => {
    if (!isSupported) {
      setStatus('unsupported');
      setError(
        'Audio recording via MediaRecorder is not supported in this browser.'
      );
      return { started: false, stream: null };
    }

    if (isStartingRef.current) {
      return { started: false, stream: null };
    }

    if (recorderRef.current && recorderRef.current.state === 'recording') {
      return { started: true, stream: streamRef.current };
    }

    isStartingRef.current = true;
    setStatus('requesting');
    setError(null);

    try {
      let stream = streamRef.current;
      const hasLiveTrack = stream
        ?.getAudioTracks()
        .some((track) => track.readyState === 'live');

      if (!hasLiveTrack) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        streamRef.current = stream;
      }

      const preferredType = getPreferredAudioMimeType();
      const options = preferredType ? { mimeType: preferredType } : undefined;
      const recorder = new MediaRecorder(stream, options);

      const resolvedMime = recorder.mimeType || preferredType || 'audio/webm';
      setMimeType(resolvedMime);

      currentChunksRef.current = [];
      segmentStartSecondsRef.current = Math.floor(accumulatedMsRef.current / 1000);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          currentChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const chunks = currentChunksRef.current;
        if (chunks.length > 0) {
          const blob = new Blob(chunks, { type: resolvedMime });
          const url = URL.createObjectURL(blob);
          segmentUrlsRef.current.push(url);

          const endedAtSeconds = Math.floor(accumulatedMsRef.current / 1000);
          const startedAtSeconds = segmentStartSecondsRef.current;

          const clipIndex = clipCountRef.current;
          clipCountRef.current += 1;
          const nextSegment = {
            id: `audio-${Date.now()}-${clipIndex + 1}`,
            clipIndex,
            blob,
            url,
            mimeType: resolvedMime,
            startedAtSeconds,
            endedAtSeconds,
            sizeBytes: blob.size,
          };

          setSegments((prev) => [...prev, nextSegment]);
          // Side effect strictly outside React state updater so StrictMode never uploads twice
          onClipSavedRef.current?.(nextSegment);
        }
        currentChunksRef.current = [];
      };

      recorder.onerror = () => {
        clearTimer();
        setStatus('error');
        setError('An error occurred while recording audio.');
      };

      recorderRef.current = recorder;
      recorder.start(1000);

      activeStartMsRef.current = Date.now();
      clearTimer();
      timerRef.current = setInterval(() => {
        if (activeStartMsRef.current !== null) {
          const totalMs =
            accumulatedMsRef.current + (Date.now() - activeStartMsRef.current);
          setElapsedSeconds(Math.floor(totalMs / 1000));
        }
      }, 250);

      setStatus('recording');
      return { started: true, stream };
    } catch (err) {
      const isPermissionDenied =
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      setStatus(isPermissionDenied ? 'denied' : 'error');
      setError(getMicErrorMessage(err));
      return { started: false, stream: null };
    } finally {
      isStartingRef.current = false;
    }
  }, [clearTimer, isSupported]);

  const stopRecording = useCallback(() => {
    clearTimer();

    if (activeStartMsRef.current !== null) {
      accumulatedMsRef.current += Date.now() - activeStartMsRef.current;
      activeStartMsRef.current = null;
      setElapsedSeconds(Math.floor(accumulatedMsRef.current / 1000));
    }

    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // Ignore if already inactive
      }
    }

    setStatus((prev) => (prev === 'recording' ? 'stopped' : prev));
  }, [clearTimer]);

  const finishAndRelease = useCallback(() => {
    stopRecording();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
  }, [stopRecording]);

  const resetRecording = useCallback(() => {
    releaseMicrophone();
    revokeAllSegmentUrls();
    currentChunksRef.current = [];
    accumulatedMsRef.current = 0;
    activeStartMsRef.current = null;
    clipCountRef.current = 0;
    setElapsedSeconds(0);
    setSegments([]);
    setError(null);
    setStatus(isSupported ? 'idle' : 'unsupported');
  }, [isSupported, releaseMicrophone, revokeAllSegmentUrls]);

  const getCurrentTimestampSeconds = useCallback(() => {
    if (activeStartMsRef.current !== null) {
      const totalMs =
        accumulatedMsRef.current + (Date.now() - activeStartMsRef.current);
      return Math.floor(totalMs / 1000);
    }
    return Math.floor(accumulatedMsRef.current / 1000);
  }, []);

  useEffect(() => {
    return () => {
      clearTimer();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      revokeAllSegmentUrls();
    };
  }, [clearTimer, revokeAllSegmentUrls]);

  const latestSegment = segments.length > 0 ? segments[segments.length - 1] : null;

  return {
    status,
    error,
    elapsedSeconds,
    segments,
    latestSegment,
    audioBlob: latestSegment?.blob ?? null,
    audioUrl: latestSegment?.url ?? null,
    mimeType,
    isRecording: status === 'recording',
    isSupported,
    startRecording,
    stopRecording,
    finishAndRelease,
    resetRecording,
    getCurrentTimestampSeconds,
  };
}
