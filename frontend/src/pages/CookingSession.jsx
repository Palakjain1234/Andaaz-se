import { useCallback, useEffect, useRef, useState } from 'react';
import { ChefHat, CheckCircle2, Sparkles, UtensilsCrossed } from 'lucide-react';
import CameraPreview from '../components/CameraPreview.jsx';
import AudioRecorder from '../components/AudioRecorder.jsx';
import TranscriptPanel from '../components/TranscriptPanel.jsx';
import PhotoTimeline from '../components/PhotoTimeline.jsx';
import CookingControls from '../components/CookingControls.jsx';
import { useCamera } from '../hooks/useCamera.js';
import { useAudioRecorder } from '../hooks/useAudioRecorder.js';
import { useLiveTranscription } from '../hooks/useLiveTranscription.js';
import { formatTimestamp } from '../utils/formatTime.js';

export default function CookingSession() {
  const [recipeName, setRecipeName] = useState('Gajar ka Halwa');
  const [cookName, setCookName] = useState('Dadi');
  const [isSessionFinished, setIsSessionFinished] = useState(false);
  const [photos, setPhotos] = useState([]);
  const [shutterActive, setShutterActive] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const shutterTimerRef = useRef(null);
  const hasAttemptedAutoCameraRef = useRef(false);

  const camera = useCamera();
  const audio = useAudioRecorder();
  const transcription = useLiveTranscription();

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

  useEffect(() => {
    return () => {
      if (shutterTimerRef.current) {
        clearTimeout(shutterTimerRef.current);
      }
    };
  }, []);

  const handleStartRecording = useCallback(async () => {
    const { started, stream } = await audio.startRecording();
    if (started) {
      announce('Audio recording started.');
      if (stream) {
        transcription.startTranscription(
          stream,
          audio.getCurrentTimestampSeconds
        );
      }
    }
  }, [announce, audio, transcription]);

  const handleStopRecording = useCallback(() => {
    transcription.stopTranscription();
    audio.stopRecording();
    announce('Audio recording paused.');
  }, [announce, audio, transcription]);

  const handleCaptureStage = useCallback(async () => {
    if (!camera.isCameraActive || isSessionFinished) return;

    const captured = await camera.capturePhoto(0.88);
    if (!captured) return;

    const timestampSeconds = audio.getCurrentTimestampSeconds();
    const timestampFormatted = formatTimestamp(timestampSeconds);

    const newPhoto = {
      id: `stage-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      dataUrl: captured.dataUrl,
      blob: captured.blob,
      mimeType: captured.mimeType,
      width: captured.width,
      height: captured.height,
      timestampSeconds,
      timestampFormatted,
      description: '',
      capturedAt: new Date().toISOString(),
    };

    setPhotos((prev) => [...prev, newPhoto]);

    setShutterActive(true);
    if (shutterTimerRef.current) {
      clearTimeout(shutterTimerRef.current);
    }
    shutterTimerRef.current = setTimeout(() => {
      setShutterActive(false);
    }, 180);

    announce(`Captured cooking stage at ${timestampFormatted}.`);
  }, [announce, audio, camera, isSessionFinished]);

  const handleUpdatePhotoDescription = useCallback((photoId, nextDescription) => {
    setPhotos((prev) =>
      prev.map((photo) =>
        photo.id === photoId
          ? { ...photo, description: nextDescription }
          : photo
      )
    );
  }, []);

  const handleDeletePhoto = useCallback(
    (photoId) => {
      setPhotos((prev) => prev.filter((photo) => photo.id !== photoId));
      announce('Removed cooking stage photo.');
    },
    [announce]
  );

  const handleFinishSession = useCallback(() => {
    transcription.stopTranscription();
    audio.finishAndRelease();
    camera.stopCamera();
    setIsSessionFinished(true);
    announce(
      'Cooking session finished. Camera and microphone have been turned off.'
    );
  }, [announce, audio, camera, transcription]);

  const handleStartNewSession = useCallback(() => {
    transcription.resetTranscription();
    audio.resetRecording();
    setPhotos([]);
    setIsSessionFinished(false);
    camera.startCamera();
    announce('Started a new cooking session.');
  }, [announce, audio, camera, transcription]);

  const sessionStatus = isSessionFinished
    ? { label: 'Session Finished', tone: 'finished' }
    : audio.isRecording
      ? { label: 'Recording Live', tone: 'recording' }
      : audio.elapsedSeconds > 0
        ? { label: 'Recording Paused', tone: 'paused' }
        : camera.isCameraActive
          ? { label: 'Ready to Record', tone: 'ready' }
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
              Record spoken instructions and capture visual stages as the dish comes together.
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
              disabled={isSessionFinished}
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
              disabled={isSessionFinished}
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
                Saved locally: {recipeName.trim() || 'Untitled Recipe'} by{' '}
                {cookName.trim() || 'Family Cook'}
              </h2>
              <p className="summary-meta">
                Recorded {formatTimestamp(audio.elapsedSeconds)} of audio (
                {audio.segments.length}{' '}
                {audio.segments.length === 1 ? 'clip' : 'clips'}) and captured{' '}
                {photos.length}{' '}
                {photos.length === 1 ? 'cooking stage' : 'cooking stages'}. You
                can still review or add notes to your photos below.
              </p>
            </div>
          </div>
          <div className="summary-future-note">
            <Sparkles size={15} aria-hidden="true" />
            <span>
              Ready for future S3 upload &amp; recipe generation pipeline
            </span>
          </div>
        </section>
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
            shutterActive={shutterActive}
            onStartCamera={camera.startCamera}
            onSwitchCamera={camera.switchCamera}
          />

          <CookingControls
            isRecording={audio.isRecording}
            isCameraActive={camera.isCameraActive}
            isAudioRequesting={audio.status === 'requesting'}
            isSessionFinished={isSessionFinished}
            hasRecordingStarted={audio.elapsedSeconds > 0}
            onStartRecording={handleStartRecording}
            onStopRecording={handleStopRecording}
            onCaptureStage={handleCaptureStage}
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
            onStartRecording={handleStartRecording}
            onStopRecording={handleStopRecording}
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

      {/* Captured Cooking Stages Timeline */}
      <PhotoTimeline
        photos={photos}
        isCameraActive={camera.isCameraActive}
        isSessionFinished={isSessionFinished}
        onUpdateDescription={handleUpdatePhotoDescription}
        onDeletePhoto={handleDeletePhoto}
        onCaptureStage={handleCaptureStage}
      />
    </main>
  );
}
