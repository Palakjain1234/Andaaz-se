import { useRef } from 'react';
import {
  AlertCircle,
  Camera,
  CameraOff,
  Clock,
  Maximize2,
  RefreshCw,
  SwitchCamera,
  Video,
} from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

export default function CameraPreview({
  videoRef,
  status,
  error,
  canSwitchCamera,
  isRecording,
  isPaused = false,
  elapsedSeconds = 0,
  isSessionFinished,
  onStartCamera,
  onSwitchCamera,
}) {
  const viewportRef = useRef(null);
  const isActive = status === 'active';
  const isRequesting = status === 'requesting';
  const hasError =
    status === 'denied' || status === 'error' || status === 'unsupported';

  const handleToggleFullscreen = () => {
    const el = viewportRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      el.requestFullscreen?.().catch(() => {});
    }
  };

  return (
    <section
      className="card camera-card"
      aria-labelledby="camera-section-title"
    >
      <div className="card-header">
        <div className="card-title-group">
          <Video size={18} className="card-icon" aria-hidden="true" />
          <h2 id="camera-section-title" className="card-title">
            Live Kitchen View
          </h2>
        </div>

        <div className="camera-header-actions">
          {canSwitchCamera && !isSessionFinished && (
            <button
              type="button"
              className="btn-icon-subtle"
              onClick={onSwitchCamera}
              aria-label="Switch camera"
              title="Switch camera"
            >
              <SwitchCamera size={16} aria-hidden="true" />
            </button>
          )}

          {isActive ? (
            <span className="status-pill is-camera-live">
              <span className="dot" aria-hidden="true" />
              <span>Camera Live</span>
            </span>
          ) : (
            !isSessionFinished && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onStartCamera()}
                disabled={isRequesting}
              >
                <Camera size={15} aria-hidden="true" />
                <span>{isRequesting ? 'Starting…' : 'Enable Camera'}</span>
              </button>
            )
          )}
        </div>
      </div>

      <div ref={viewportRef} className="camera-viewport">
        <video
          ref={videoRef}
          className={`camera-video ${isActive ? 'is-visible' : 'is-hidden'}`}
          autoPlay
          playsInline
          muted
          aria-label="Live camera preview of the cooking area"
        />

        {isActive && (
          <button
            type="button"
            className="camera-expand-btn"
            onClick={handleToggleFullscreen}
            aria-label="Toggle fullscreen kitchen view"
            title="Fullscreen"
          >
            <Maximize2 size={15} aria-hidden="true" />
          </button>
        )}

        {!isActive && (
          <div className="camera-placeholder">
            {isSessionFinished ? (
              <>
                <div className="placeholder-icon-ring">
                  <CameraOff size={24} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">Camera turned off safely</p>
                <p className="placeholder-copy">
                  Session completed and camera resources have been released.
                </p>
              </>
            ) : hasError ? (
              <>
                <div className="placeholder-icon-ring is-warning">
                  <AlertCircle size={24} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">
                  {status === 'denied'
                    ? 'Camera permission needed'
                    : status === 'unsupported'
                      ? 'Camera not supported'
                      : 'Camera unavailable'}
                </p>
                <p className="placeholder-copy" role="alert">
                  {error}
                </p>
                {status !== 'unsupported' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onStartCamera()}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    <span>Try Again</span>
                  </button>
                )}
              </>
            ) : isRequesting ? (
              <>
                <div className="placeholder-icon-ring">
                  <Camera size={24} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">Requesting camera access…</p>
              </>
            ) : (
              <>
                <div className="placeholder-icon-ring">
                  <Camera size={24} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">
                  Point the camera at the cooking area
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onStartCamera()}
                >
                  <Camera size={15} aria-hidden="true" />
                  <span>Start Camera Preview</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Footer status bar matching the mobile design */}
      <div className="camera-footer-bar">
        <div className="camera-footer-status">
          <span
            className={`dot ${
              isRecording
                ? 'is-pulsing is-red'
                : isPaused
                  ? 'is-amber'
                  : 'is-muted'
            }`}
            aria-hidden="true"
          />
          <span>
            {isRecording
              ? 'Recording...'
              : isPaused
                ? 'Paused (Simmering)'
                : isSessionFinished
                  ? 'Session Completed'
                  : 'Ready to record'}
          </span>
        </div>

        <div
          className="camera-footer-timer"
          aria-label={`Session duration ${formatTimestamp(elapsedSeconds)}`}
        >
          <Clock size={14} aria-hidden="true" />
          <span>{formatTimestamp(elapsedSeconds)}</span>
        </div>
      </div>
    </section>
  );
}
