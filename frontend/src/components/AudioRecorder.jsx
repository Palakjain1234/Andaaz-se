import { AlertCircle, Mic, MicOff, Square, Volume2 } from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

export default function AudioRecorder({
  cookName,
  status,
  error,
  elapsedSeconds,
  isRecording,
  isSessionFinished,
  segments,
  onStartRecording,
  onStopRecording,
}) {
  const displayCook = cookName.trim() || 'the cook';
  const hasError = status === 'denied' || status === 'error' || status === 'unsupported';
  const formattedDuration = formatTimestamp(elapsedSeconds);

  return (
    <section className="card audio-card" aria-labelledby="audio-section-title">
      <div className="card-header">
        <div className="card-title-group">
          {isRecording ? (
            <Mic size={18} className="card-icon is-recording" aria-hidden="true" />
          ) : (
            <MicOff size={18} className="card-icon" aria-hidden="true" />
          )}
          <h2 id="audio-section-title" className="card-title">
            Voice Recording
          </h2>
        </div>

        <span
          className={`status-chip ${
            isRecording
              ? 'is-recording'
              : status === 'stopped' || isSessionFinished
                ? 'is-saved'
                : 'is-idle'
          }`}
        >
          <span
            className={`dot ${isRecording ? 'is-pulsing' : ''}`}
            aria-hidden="true"
          />
          {isRecording
            ? 'Recording'
            : isSessionFinished
              ? 'Session Ended'
              : status === 'stopped'
                ? 'Paused'
                : 'Ready'}
        </span>
      </div>

      <div className="audio-meter-box">
        <div className="timer-block">
          <span className="timer-label">Session Duration</span>
          <span className="timer-value" aria-label={`Recording duration ${formattedDuration}`}>
            {formattedDuration}
          </span>
        </div>

        <div className="audio-quick-controls">
          {!isSessionFinished &&
            (isRecording ? (
              <button
                type="button"
                className="btn btn-stop btn-sm"
                onClick={onStopRecording}
              >
                <Square size={14} fill="currentColor" aria-hidden="true" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onStartRecording}
                disabled={status === 'requesting'}
              >
                <Mic size={15} aria-hidden="true" />
                <span>
                  {status === 'requesting'
                    ? 'Connecting…'
                    : elapsedSeconds > 0
                      ? 'Resume'
                      : 'Record'}
                </span>
              </button>
            ))}
        </div>
      </div>

      <p className="audio-helper-text">
        {isRecording
          ? `Listening to ${displayCook} hands-free. Audio, video, and cooking observations are captured automatically.`
          : `Click Start Cooking Session once to automatically record ${displayCook}'s spoken tips and cooking video with no further interaction.`}
      </p>

      {hasError && (
        <div className="inline-alert" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {segments.length > 0 && (
        <div className="audio-clips">
          <div className="audio-clips-header">
            <Volume2 size={15} aria-hidden="true" />
            <span>
              Recorded Audio ({segments.length}{' '}
              {segments.length === 1 ? 'clip' : 'clips'} stored locally)
            </span>
          </div>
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
        </div>
      )}
    </section>
  );
}
