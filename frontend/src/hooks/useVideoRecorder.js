import { useCallback, useEffect, useRef, useState } from 'react';
import { createVideoChunkUploader } from '../utils/videoChunkUploader.js';

const DEFAULT_API_BASE_URL = 'http://localhost:4000';
const CHUNK_TIMESLICE_MS = 3000; // 3-second continuous video chunks

function getPreferredVideoMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

/**
 * Continuous video recorder attached to the existing camera MediaStream.
 * Runs completely independently of audio recording, live transcription,
 * and manual photo capture. Uploads sequenced 3-second chunks with retries
 * and acknowledgements without ever blocking recording.
 */
export function useVideoRecorder() {
  const recorderRef = useRef(null);
  const isStartingRef = useRef(false);
  const uploaderRef = useRef(null);
  const retryTimerRef = useRef(null);
  const sessionIdRef = useRef(null);
  const sequenceRef = useRef(0);
  const chunkStartSecRef = useRef(0);
  const getTimestampRef = useRef(() => 0);

  const [status, setStatus] = useState('idle'); // 'idle' | 'recording' | 'stopped' | 'error' | 'unsupported'
  const [error, setError] = useState(null);
  const [uploadStats, setUploadStats] = useState({
    uploadedCount: 0,
    duplicateCount: 0,
    pendingCount: 0,
    failedCount: 0,
  });

  const apiBaseUrl =
    import.meta.env.VITE_BACKEND_URL?.trim() || DEFAULT_API_BASE_URL;

  const isSupported = typeof MediaRecorder !== 'undefined';

  const ensureUploader = useCallback(() => {
    if (!uploaderRef.current) {
      uploaderRef.current = createVideoChunkUploader({
        apiBaseUrl,
        onStatusChange: (nextStats) => {
          setUploadStats(nextStats);
        },
      });
    }
    return uploaderRef.current;
  }, [apiBaseUrl]);

  const startVideoRecording = useCallback(
    async ({
      sessionId,
      cameraStream,
      getTimestampSeconds,
      recipeName = '',
      cookName = '',
    }) => {
      if (!isSupported) {
        setStatus('unsupported');
        return false;
      }

      if (isStartingRef.current) {
        return false;
      }

      // Prevent duplicate MediaRecorder instances
      if (recorderRef.current && recorderRef.current.state === 'recording') {
        return true;
      }

      const hasLiveVideoTrack = cameraStream
        ?.getVideoTracks()
        .some((track) => track.readyState === 'live');
      if (!hasLiveVideoTrack) {
        // Camera not active — do not block audio/transcription
        return false;
      }

      isStartingRef.current = true;
      setError(null);

      try {
        sessionIdRef.current = sessionId;
        getTimestampRef.current = getTimestampSeconds || (() => 0);

        const preferredMime = getPreferredVideoMimeType();
        const options = preferredMime
          ? { mimeType: preferredMime, videoBitsPerSecond: 1_200_000 }
          : { videoBitsPerSecond: 1_200_000 };

        const uploader = ensureUploader();

        // Fire-and-forget session init (saveChunk also auto-initializes if needed)
        fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId,
            recipe_name: recipeName,
            cook_name: cookName,
            mime_type: preferredMime || 'video/webm',
          }),
        }).catch(() => {
          // Non-fatal: chunk endpoint creates metadata if init failed
        });

        // Build a video-only MediaStream from the existing camera track so
        // MediaRecorder never interferes with audio tracks or camera preview
        const videoOnlyStream = new MediaStream(cameraStream.getVideoTracks());
        const recorder = new MediaRecorder(videoOnlyStream, options);
        const resolvedMime = recorder.mimeType || preferredMime || 'video/webm';

        chunkStartSecRef.current = getTimestampRef.current();

        recorder.ondataavailable = (event) => {
          if (!event.data || event.data.size === 0) return;

          const startTs = chunkStartSecRef.current;
          const nowTs = Math.max(startTs, getTimestampRef.current());
          const seq = sequenceRef.current;
          sequenceRef.current += 1;
          chunkStartSecRef.current = nowTs;

          uploader.enqueue({
            sessionId: sessionIdRef.current,
            sequenceNumber: seq,
            startTimestamp: startTs,
            endTimestamp: nowTs,
            mimeType: resolvedMime,
            blob: event.data,
          });
        };

        recorder.onerror = () => {
          setStatus('error');
          setError('Continuous video recording encountered an error.');
        };

        recorder.onstop = () => {
          if (recorderRef.current === recorder) {
            recorderRef.current = null;
          }
          setStatus((prev) => (prev === 'recording' ? 'stopped' : prev));
        };

        recorderRef.current = recorder;
        recorder.start(CHUNK_TIMESLICE_MS);
        setStatus('recording');

        // Automatically retry any failed chunks in the background while recording
        if (retryTimerRef.current) {
          clearInterval(retryTimerRef.current);
        }
        retryTimerRef.current = setInterval(() => {
          if (uploaderRef.current?.getStats().failedCount > 0) {
            uploaderRef.current.retryFailed().catch(() => {});
          }
        }, 8000);

        return true;
      } catch (err) {
        setStatus('error');
        setError(err?.message || 'Could not start continuous video recording.');
        return false;
      } finally {
        isStartingRef.current = false;
      }
    },
    [apiBaseUrl, ensureUploader, isSupported]
  );

  const stopVideoRecording = useCallback(() => {
    if (retryTimerRef.current) {
      clearInterval(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore if already inactive
      }
    }
    recorderRef.current = null;
    setStatus((prev) => (prev === 'recording' ? 'stopped' : prev));
  }, []);

  const finalizeVideoSession = useCallback(
    async (transcriptSegments = [], fallbackSessionId = null) => {
      stopVideoRecording();

      const sessionId = sessionIdRef.current || fallbackSessionId;
      if (!sessionId) return null;

      // Wait briefly for in-flight chunks to finish uploading before finalizing
      if (uploaderRef.current) {
        await uploaderRef.current.waitForIdle();
        if (uploaderRef.current.getStats().failedCount > 0) {
          await uploaderRef.current.retryFailed();
        }
      }

      if (sequenceRef.current === 0 && transcriptSegments.length === 0) {
        return null;
      }

      try {
        const res = await fetch(
          `${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions/${encodeURIComponent(
            sessionId
          )}/finalize`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expected_total_chunks: sequenceRef.current,
              transcript_segments: transcriptSegments.map((seg) => ({
                id: seg.id,
                text: seg.text,
                startTime: seg.startTime ?? null,
                endTime: seg.endTime ?? null,
                items: Array.isArray(seg.items) ? seg.items : [],
                arrivalTimestampSeconds: seg.arrivalTimestampSeconds ?? null,
                timestampSeconds: seg.timestampSeconds,
                timestampFormatted: seg.timestampFormatted,
              })),
            }),
          }
        );
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    },
    [apiBaseUrl, stopVideoRecording]
  );

  const resetVideoRecording = useCallback(() => {
    stopVideoRecording();
    uploaderRef.current = null;
    sessionIdRef.current = null;
    sequenceRef.current = 0;
    chunkStartSecRef.current = 0;
    setError(null);
    setUploadStats({
      uploadedCount: 0,
      duplicateCount: 0,
      pendingCount: 0,
      failedCount: 0,
    });
    setStatus(isSupported ? 'idle' : 'unsupported');
  }, [isSupported, stopVideoRecording]);

  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore
        }
      }
      recorderRef.current = null;
    };
  }, []);

  return {
    status,
    error,
    isVideoRecording: status === 'recording',
    uploadStats,
    startVideoRecording,
    stopVideoRecording,
    finalizeVideoSession,
    resetVideoRecording,
  };
}
