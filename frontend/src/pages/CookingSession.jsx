import { useCallback, useEffect, useRef, useState } from 'react';
import { ChefHat, CheckCircle2, Sparkles, UtensilsCrossed } from 'lucide-react';
import CameraPreview from '../components/CameraPreview.jsx';
import AudioRecorder from '../components/AudioRecorder.jsx';
import TranscriptPanel from '../components/TranscriptPanel.jsx';
import AutonomousTimeline from '../components/AutonomousTimeline.jsx';
import RecipeView from '../components/RecipeView.jsx';
import CookingControls from '../components/CookingControls.jsx';
import { useCamera } from '../hooks/useCamera.js';
import { useAudioRecorder } from '../hooks/useAudioRecorder.js';
import { useLiveTranscription } from '../hooks/useLiveTranscription.js';
import { useVideoRecorder } from '../hooks/useVideoRecorder.js';
import { formatTimestamp } from '../utils/formatTime.js';

const DEFAULT_API_BASE_URL = 'http://localhost:4000';

function createSessionId() {
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function CookingSession() {
  const [sessionId, setSessionId] = useState(createSessionId);
  const [recipeName, setRecipeName] = useState('Gajar ka Halwa');
  const [cookName, setCookName] = useState('Dadi');
  const [isSessionFinished, setIsSessionFinished] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [observations, setObservations] = useState([]);
  const [recipe, setRecipe] = useState(null);
  const [analysisStatus, setAnalysisStatus] = useState('idle'); // 'idle' | 'observing' | 'processing' | 'completed' | 'failed'
  const [analysisError, setAnalysisError] = useState(null);

  const hasAttemptedAutoCameraRef = useRef(false);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const apiBaseUrl =
    import.meta.env.VITE_BACKEND_URL?.trim() || DEFAULT_API_BASE_URL;

  const handleAudioClipSaved = useCallback(
    (clip) => {
      const currentSessionId = sessionIdRef.current;
      if (!currentSessionId || !clip?.blob) return;

      // Automatically preserve original recorded audio on backend as evidence
      fetch(
        `${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions/${encodeURIComponent(
          currentSessionId
        )}/audio`,
        {
          method: 'POST',
          headers: {
            'Content-Type': clip.mimeType || 'audio/webm',
            'x-clip-index': String(clip.clipIndex ?? 0),
            'x-mime-type': clip.mimeType || 'audio/webm',
          },
          body: clip.blob,
        }
      ).catch(() => {
        // Non-fatal: clip remains available locally in browser memory
      });
    },
    [apiBaseUrl]
  );

  const camera = useCamera();
  const audio = useAudioRecorder({ onClipSaved: handleAudioClipSaved });
  const transcription = useLiveTranscription();
  const videoRecorder = useVideoRecorder();

  const announce = useCallback((message) => {
    setLiveAnnouncement('');
    requestAnimationFrame(() => {
      setLiveAnnouncement(message);
    });
  }, []);

  // Request camera permission automatically when the session opens
  useEffect(() => {
    if (!hasAttemptedAutoCameraRef.current) {
      hasAttemptedAutoCameraRef.current = true;
      camera.startCamera();
    }
  }, [camera.startCamera]);

  // Automatically poll backend for live autonomous observations & final bilingual recipe
  useEffect(() => {
    const shouldPoll =
      audio.isRecording ||
      (isSessionFinished &&
        (analysisStatus === 'processing' || analysisStatus === 'observing'));
    if (!shouldPoll) return undefined;

    let cancelled = false;
    const pollIntervalMs = isSessionFinished ? 2500 : 6000;

    const pollResults = async () => {
      try {
        const res = await fetch(
          `${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions/${encodeURIComponent(
            sessionId
          )}/results`
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;

        if (Array.isArray(data.observations)) {
          setObservations(data.observations);
        }
        if (data.recipe) {
          setRecipe(data.recipe);
        }
        if (data.analysis_status) {
          setAnalysisStatus(data.analysis_status);
        }
        if (data.analysis_error) {
          setAnalysisError(data.analysis_error);
        }
      } catch {
        // Non-fatal: never interrupt live cooking session
      }
    };

    pollResults();
    const timer = setInterval(pollResults, pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [analysisStatus, apiBaseUrl, audio.isRecording, isSessionFinished, sessionId]);

  const handleStartSession = useCallback(async () => {
    // Ensure camera is active as part of unified session setup
    if (!camera.isCameraActive) {
      await camera.startCamera();
    }

    const { started, stream } = await audio.startRecording();
    if (started) {
      announce(
        'Cooking session started. Audio, video, transcription, and visual observations are running automatically.'
      );
      if (stream) {
        transcription.startTranscription(
          stream,
          audio.getCurrentTimestampSeconds,
          sessionId
        );
      }
      const cameraStream = camera.getStream();
      if (cameraStream) {
        videoRecorder.startVideoRecording({
          sessionId,
          cameraStream,
          getTimestampSeconds: audio.getCurrentTimestampSeconds,
          recipeName,
          cookName,
        });
      }
    }
  }, [
    announce,
    audio,
    camera,
    cookName,
    recipeName,
    sessionId,
    transcription,
    videoRecorder,
  ]);

  const handleFinishSession = useCallback(async () => {
    setIsSessionFinished(true);
    setAnalysisStatus('processing');
    setAnalysisError(null);

    transcription.stopTranscription();
    audio.finishAndRelease();
    camera.stopCamera();

    announce(
      'Cooking session finished. Automatically generating Hindi and English recipe from your recording.'
    );

    const finalized = await videoRecorder.finalizeVideoSession(
      transcription.finalSegments,
      sessionId
    );
    if (!finalized) {
      setAnalysisStatus('idle');
    }
  }, [announce, audio, camera, sessionId, transcription, videoRecorder]);

  const handleStartNewSession = useCallback(() => {
    videoRecorder.resetVideoRecording();
    transcription.resetTranscription();
    audio.resetRecording();
    setSessionId(createSessionId());
    setObservations([]);
    setRecipe(null);
    setAnalysisStatus('idle');
    setAnalysisError(null);
    setIsSessionFinished(false);
    camera.startCamera();
    announce('Started a new cooking session.');
  }, [announce, audio, camera, transcription, videoRecorder]);

  const sessionStatus = isSessionFinished
    ? { label: 'Session Finished', tone: 'finished' }
    : audio.isRecording
      ? { label: 'Autonomous Recording Live', tone: 'recording' }
      : camera.isCameraActive
        ? { label: 'Ready to Start', tone: 'ready' }
        : { label: 'Setting Up Kitchen', tone: 'idle' };

  return (
    <main className="session-main">
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Session Details Header Card */}
      <section className="card session-details-card" aria-labelledby="cooking-session-heading">
        <div className="session-intro-row">
          <div>
            <h1 id="cooking-session-heading" tabIndex={-1} className="page-title">
              Cooking Session
            </h1>
            <p className="page-subtitle">
              Hands-free autonomous documentation — start once and cook naturally while audio, video, observations, and bilingual recipes are captured automatically.
            </p>
          </div>

          <div className={`session-status-badge tone-${sessionStatus.tone}`}>
            <span
              className={`dot ${sessionStatus.tone === 'recording' ? 'is-pulsing' : ''}`}
              aria-hidden="true"
            />
            <span>{sessionStatus.label}</span>
          </div>
        </div>

        <div className="session-fields-grid">
          <div className="field-group">
            <label htmlFor="recipe-name-input" className="field-label">
              <UtensilsCrossed size={14} aria-hidden="true" />
              <span>Recipe Name</span>
            </label>
            <input
              id="recipe-name-input"
              type="text"
              className="text-input"
              value={recipeName}
              onChange={(e) => setRecipeName(e.target.value)}
              placeholder="e.g., Gajar ka Halwa"
              disabled={isSessionFinished || audio.isRecording}
            />
          </div>

          <div className="field-group">
            <label htmlFor="cook-name-input" className="field-label">
              <ChefHat size={14} aria-hidden="true" />
              <span>Cook&apos;s Name</span>
            </label>
            <input
              id="cook-name-input"
              type="text"
              className="text-input"
              value={cookName}
              onChange={(e) => setCookName(e.target.value)}
              placeholder="e.g., Dadi"
              disabled={isSessionFinished || audio.isRecording}
            />
          </div>
        </div>
      </section>

      {/* Finished Session Summary */}
      {isSessionFinished && (
        <section className="card summary-banner" aria-labelledby="summary-heading">
          <div className="summary-content">
            <div className="summary-icon" aria-hidden="true">
              <CheckCircle2 size={24} />
            </div>
            <div>
              <h2 id="summary-heading" className="summary-title">
                Session Recorded: {recipeName.trim() || 'Untitled Recipe'} by{' '}
                {cookName.trim() || 'Family Cook'}
              </h2>
              <p className="summary-meta">
                Recorded {formatTimestamp(audio.elapsedSeconds)} of continuous
                audio &amp; video ({videoRecorder.uploadStats.uploadedCount}{' '}
                video chunks uploaded, {observations.length} autonomous
                observations). Original audio, video, and verbatim transcripts
                are preserved as evidence.
              </p>
            </div>
          </div>
          <div className="summary-future-note">
            <Sparkles size={15} aria-hidden="true" />
            <span>
              {analysisStatus === 'completed'
                ? 'Hindi & English recipe ready below'
                : analysisStatus === 'processing'
                  ? 'Autonomous Qwen3-VL recipe pipeline running…'
                  : 'Original session evidence saved locally'}
            </span>
          </div>
        </section>
      )}

      {/* Automatically Generated Bilingual Recipe */}
      {isSessionFinished && (
        <RecipeView
          sessionId={sessionId}
          apiBaseUrl={apiBaseUrl}
          recipe={recipe}
          analysisStatus={analysisStatus}
          analysisError={analysisError}
        />
      )}

      {/* Primary Two-Column Studio Grid */}
      <div className="studio-grid">
        <div className="studio-primary-col">
          <CameraPreview
            videoRef={camera.videoRef}
            status={camera.status}
            error={camera.error}
            canSwitchCamera={camera.canSwitchCamera}
            isRecording={audio.isRecording}
            isSessionFinished={isSessionFinished}
            shutterActive={false}
            onStartCamera={camera.startCamera}
            onSwitchCamera={camera.switchCamera}
          />

          <CookingControls
            isRecording={audio.isRecording}
            isAudioRequesting={audio.status === 'requesting'}
            isSessionFinished={isSessionFinished}
            onStartSession={handleStartSession}
            onFinishSession={handleFinishSession}
            onStartNewSession={handleStartNewSession}
          />
        </div>

        <div className="studio-secondary-col">
          <AudioRecorder
            cookName={cookName}
            status={audio.status}
            error={audio.error}
            elapsedSeconds={audio.elapsedSeconds}
            isRecording={audio.isRecording}
            isSessionFinished={isSessionFinished}
            segments={audio.segments}
            onStartRecording={handleStartSession}
            onStopRecording={handleFinishSession}
          />

          <TranscriptPanel
            cookName={cookName}
            isRecording={audio.isRecording}
            connectionStatus={transcription.connectionStatus}
            error={transcription.error}
            finalSegments={transcription.finalSegments}
            partialText={transcription.partialText}
          />
        </div>
      </div>

      {/* Autonomous Chronological Observations Timeline */}
      <AutonomousTimeline
        sessionId={sessionId}
        apiBaseUrl={apiBaseUrl}
        observations={observations}
        analysisStatus={analysisStatus}
        isRecording={audio.isRecording}
      />
    </main>
  );
}
