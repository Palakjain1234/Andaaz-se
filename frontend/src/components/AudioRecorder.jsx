import { AlertCircle, Mic, Pause, Play, Square, Volume2 } from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

const WAVEFORM_BAR_HEIGHTS = [
  16, 22, 30, 18, 42, 60, 34, 24, 52, 74, 88, 66, 44, 78, 94, 62, 48, 84, 56,
  36, 68, 42, 28, 38, 22, 16,
];

export default function AudioRecorder({
  status,
  error,
  elapsedSeconds,
  isRecording,
  isPaused = false,
  isSessionFinished,
  segments,
  onStartRecording,
  onPauseRecording,
  onStopSession,
}) {
  const hasError =
    status === 'denied' || status === 'error' || status === 'unsupported';
  const formattedDuration = formatTimestamp(elapsedSeconds);

  const pillLabel = isRecording
    ? 'Transcribing...'
    : isPaused
      ? 'Paused'
      : isSessionFinished
        ? 'Saved'
        : 'Ready';

  return (
    <section className="card audio-card" aria-labelledby="audio-section-title">
      <div className="card-header">
        <div className="card-title-group">
          <Mic size={18} className="card-icon" aria-hidden="true" />
          <h2 id="audio-section-title" className="card-title">
            Voice Recording
          </h2>
        </div>

        <span
          className={`status-pill ${
            isRecording
              ? 'is-blush-live'
              : isPaused
                ? 'is-paused'
                : 'is-neutral'
          }`}
        >
          {pillLabel}
        </span>
      </div>

      <div className="voice-wave-row">
        <div className="voice-control-cluster">
          {!isSessionFinished ? (
            isRecording ? (
              <button
                type="button"
                className="voice-circle-btn"
                onClick={onPauseRecording}
                aria-label="Pause recording"
                title="Pause while simmering or boiling"
              >
                <Pause size={21} fill="currentColor" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="voice-circle-btn"
                onClick={onStartRecording}
                disabled={status === 'requesting'}
                aria-label={isPaused ? 'Resume recording' : 'Start recording'}
                title={isPaused ? 'Resume recording' : 'Start cooking session'}
              >
                <Play size={21} fill="currentColor" aria-hidden="true" />
              </button>
            )
          ) : (
            <div className="voice-circle-btn is-done" aria-hidden="true">
              <Mic size={20} />
            </div>
          )}

          {!isSessionFinished && (isRecording || isPaused) && onStopSession && (
            <button
              type="button"
              className="voice-stop-btn"
              onClick={onStopSession}
              aria-label="Stop recording and finish session"
              title="Stop recording and generate recipe"
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
              <span>Stop</span>
            </button>
          )}
        </div>

        <div
          className={`voice-waveform ${isRecording ? 'is-active' : ''}`}
          aria-hidden="true"
        >
          {WAVEFORM_BAR_HEIGHTS.map((height, idx) => (
            <span
              key={idx}
              className="wave-bar"
              style={{
                '--bar-h': `${height}%`,
                '--bar-delay': `${(idx % 7) * 90}ms`,
              }}
            />
          ))}
        </div>

        <span
          className="voice-duration-text"
          aria-label={`Recording duration ${formattedDuration}`}
        >
          {formattedDuration}
        </span>
      </div>

      {hasError && (
        <div className="inline-alert" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {segments.length > 0 && isSessionFinished && (
        <details className="audio-clips-details">
          <summary className="audio-clips-summary">
            <Volume2 size={14} aria-hidden="true" />
            <span>
              Recorded Audio ({segments.length}{' '}
              {segments.length === 1 ? 'clip' : 'clips'})
            </span>
          </summary>
          <ol className="audio-clip-list" role="list">
            {segments.map((segment, index) => (
              <li key={segment.id} className="audio-clip-item">
                <span className="clip-meta">
                  Clip {index + 1} · {formatTimestamp(segment.startedAtSeconds)}–
                  {formatTimestamp(segment.endedAtSeconds)}
                </span>
                <audio
                  controls
                  src={segment.url}
                  className="clip-player"
                  aria-label={`Recorded audio clip ${index + 1}`}
                />
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
