import { useCallback, useEffect, useRef, useState } from 'react';
import { Video } from 'lucide-react';
import CameraPreview from '../components/CameraPreview.jsx';
import AudioRecorder from '../components/AudioRecorder.jsx';
import TranscriptPanel from '../components/TranscriptPanel.jsx';
import AutonomousTimeline from '../components/AutonomousTimeline.jsx';
import RecipeView from '../components/RecipeView.jsx';
import CookingControls from '../components/CookingControls.jsx';
import VideoUploadPanel from '../components/VideoUploadPanel.jsx';
import { useCamera } from '../hooks/useCamera.js';
import { useAudioRecorder } from '../hooks/useAudioRecorder.js';
import { useLiveTranscription } from '../hooks/useLiveTranscription.js';
import { useVideoRecorder } from '../hooks/useVideoRecorder.js';

const DEFAULT_API_BASE_URL = 'http://localhost:4000';

function createSessionId() {
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function CookingSession() {
  const [sessionId, setSessionId] = useState(createSessionId);
  const [recipeName, setRecipeName] = useState('Gajar ka Halwa');
  const [cookName, setCookName] = useState('Dadi');
  const [isSessionFinished, setIsSessionFinished] = useState(false);
  const [inputMode, setInputMode] = useState('live'); // 'live' | 'upload'
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [observations, setObservations] = useState([]);
  const [recipe, setRecipe] = useState(null);
  const [followUps, setFollowUps] = useState([]);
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

  // Request camera permission automatically when in live mode
  useEffect(() => {
    if (inputMode === 'live' && !hasAttemptedAutoCameraRef.current) {
      hasAttemptedAutoCameraRef.current = true;
      camera.startCamera();
    }
  }, [camera.startCamera, inputMode]);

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
        if (Array.isArray(data.follow_ups)) {
          setFollowUps(data.follow_ups);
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

  const handlePauseSession = useCallback(() => {
    videoRecorder.stopVideoRecording();
    transcription.stopTranscription();
    audio.stopRecording();
    announce(
      'Recording paused while dish simmers or boils. Click Resume Recording whenever you are ready.'
    );
  }, [announce, audio, transcription, videoRecorder]);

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

  const handleSwitchMode = useCallback(
    (nextMode) => {
      if (nextMode === inputMode || audio.isRecording) return;
      setInputMode(nextMode);
      if (nextMode === 'upload') {
        camera.stopCamera();
        announce('Switched to Upload Video mode.');
      } else {
        camera.startCamera();
        announce('Switched to Live Recording mode.');
      }
    },
    [announce, audio.isRecording, camera, inputMode]
  );

  const handleUploadComplete = useCallback(
    (result) => {
      setIsSessionFinished(true);
      setAnalysisError(null);
      setAnalysisStatus(result?.analysis_status || 'processing');
      announce('Video uploaded. Automatically generating your recipe below.');
    },
    [announce]
  );

  const handleStartNewSession = useCallback(() => {
    videoRecorder.resetVideoRecording();
    transcription.resetTranscription();
    audio.resetRecording();
    setSessionId(createSessionId());
    setObservations([]);
    setRecipe(null);
    setFollowUps([]);
    setAnalysisStatus('idle');
    setAnalysisError(null);
    setIsSessionFinished(false);
    if (inputMode === 'live') {
      camera.startCamera();
    }
    announce('Started a new cooking session.');
  }, [announce, audio, camera, inputMode, transcription, videoRecorder]);

  const isPaused =
    !isSessionFinished && !audio.isRecording && audio.elapsedSeconds > 0;

  const sessionSubtitle = isSessionFinished
    ? 'Session finished — recipe ready below'
    : audio.isRecording
      ? 'Hands-free documentation in progress...'
      : isPaused
        ? 'Paused while dish simmers or boils...'
        : 'Ready for hands-free cooking documentation';

  return (
    <main className="session-main">
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Blush Cooking Session Banner matching the mobile mockup */}
      <section
        className="session-banner-card"
        aria-labelledby="cooking-session-heading"
      >
        <div className="session-banner-left">
          <div className="session-banner-icon" aria-hidden="true">
            <Video size={20} />
          </div>
          <div className="session-banner-copy">
            <h1
              id="cooking-session-heading"
              tabIndex={-1}
              className="session-banner-title"
            >
              Cooking Session
            </h1>
            <p className="session-banner-subtitle">{sessionSubtitle}</p>
          </div>
        </div>

        {/* Compact inline dish & cook fields on desktop, tidy row below on mobile */}
        <div className="session-banner-fields">
          <input
            id="recipe-name-input"
            type="text"
            className="banner-mini-input"
            aria-label="Recipe Name"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            placeholder="Recipe name"
            disabled={isSessionFinished || audio.isRecording}
          />
          <input
            id="cook-name-input"
            type="text"
            className="banner-mini-input is-cook"
            aria-label="Cook's Name"
            value={cookName}
            onChange={(e) => setCookName(e.target.value)}
            placeholder="Cook"
            disabled={isSessionFinished || audio.isRecording}
          />
        </div>

        <svg
          className="session-banner-rays"
          viewBox="0 0 36 44"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M8 8L18 15M4 22H16M8 36L18 29M18 4L24 12M18 40L24 32"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      </section>

      {/* Input Mode Switch (Native radio controls for 2 mutually exclusive modes) */}
      {!isSessionFinished && !audio.isRecording && (
        <fieldset className="mode-switch">
          <legend className="visually-hidden">Choose how to provide the cooking video</legend>
          <div className="mode-switch-options">
            <label className="mode-option">
              <input
                type="radio"
                name="inputMode"
                value="live"
                className="visually-hidden"
                checked={inputMode === 'live'}
                onChange={() => handleSwitchMode('live')}
              />
              <span className="mode-option-label">Live Recording</span>
            </label>
            <label className="mode-option">
              <input
                type="radio"
                name="inputMode"
                value="upload"
                className="visually-hidden"
                checked={inputMode === 'upload'}
                onChange={() => handleSwitchMode('upload')}
              />
              <span className="mode-option-label">Upload Video</span>
            </label>
          </div>
        </fieldset>
      )}

      {/* Automatically Generated Bilingual Recipe + Post-Session Follow-Up Q&A */}
      {isSessionFinished && (
        <RecipeView
          sessionId={sessionId}
          apiBaseUrl={apiBaseUrl}
          recipeName={recipeName}
          cookName={cookName}
          recipe={recipe}
          followUps={followUps}
          onFollowUpsChange={setFollowUps}
          analysisStatus={analysisStatus}
          analysisError={analysisError}
        />
      )}

      {inputMode === 'upload' && !isSessionFinished ? (
        <VideoUploadPanel
          sessionId={sessionId}
          apiBaseUrl={apiBaseUrl}
          recipeName={recipeName}
          cookName={cookName}
          onUploadComplete={handleUploadComplete}
        />
      ) : inputMode === 'live' ? (
        /* Mobile: exact vertical stack; Desktop: 2-column studio grid */
        <div className="studio-grid">
          <div className="studio-primary-col">
            <CameraPreview
              videoRef={camera.videoRef}
              status={camera.status}
              error={camera.error}
              canSwitchCamera={camera.canSwitchCamera}
              isRecording={audio.isRecording}
              isPaused={isPaused}
              elapsedSeconds={audio.elapsedSeconds}
              isSessionFinished={isSessionFinished}
              onStartCamera={camera.startCamera}
              onSwitchCamera={camera.switchCamera}
            />
          </div>

          <div className="studio-secondary-col">
            <AudioRecorder
              status={audio.status}
              error={audio.error}
              elapsedSeconds={audio.elapsedSeconds}
              isRecording={audio.isRecording}
              isPaused={isPaused}
              isSessionFinished={isSessionFinished}
              segments={audio.segments}
              onStartRecording={handleStartSession}
              onPauseRecording={handlePauseSession}
              onStopSession={handleFinishSession}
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
      ) : null}

      {/* Curated Key Cooking Moments Strip / Grid */}
      <AutonomousTimeline
        sessionId={sessionId}
        apiBaseUrl={apiBaseUrl}
        observations={observations}
        analysisStatus={analysisStatus}
        isRecording={audio.isRecording}
      />

      {/* Bottom Hero CTA + No Manual Photo Capture Note */}
      {(inputMode === 'live' || isSessionFinished) && (
        <CookingControls
          isRecording={audio.isRecording}
          isPaused={isPaused}
          isAudioRequesting={audio.status === 'requesting'}
          isSessionFinished={isSessionFinished}
          onStartSession={handleStartSession}
          onFinishSession={handleFinishSession}
          onStartNewSession={handleStartNewSession}
        />
      )}
    </main>
  );
}
