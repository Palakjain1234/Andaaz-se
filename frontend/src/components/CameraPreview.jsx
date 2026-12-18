import {
  AlertCircle,
  Camera,
  CameraOff,
  RefreshCw,
  SwitchCamera,
} from 'lucide-react';

export default function CameraPreview({
  videoRef,
  status,
  error,
  canSwitchCamera,
  isRecording,
  isSessionFinished,
  shutterActive,
  onStartCamera,
  onSwitchCamera,
}) {
  const isActive = status === 'active';
  const isRequesting = status === 'requesting';
  const hasError = status === 'denied' || status === 'error' || status === 'unsupported';

  return (
    <section className="card camera-card" aria-labelledby="camera-section-title">
      <div className="card-header">
        <div className="card-title-group">
          <Camera size={18} className="card-icon" aria-hidden="true" />
          <h2 id="camera-section-title" className="card-title">
            Live Kitchen View
          </h2>
        </div>

        <div className="camera-header-actions">
          {canSwitchCamera && !isSessionFinished && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onSwitchCamera}
            >
              <SwitchCamera size={16} aria-hidden="true" />
              <span>Switch Camera</span>
            </button>
          )}

          {!isActive && !isSessionFinished && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onStartCamera()}
              disabled={isRequesting}
            >
              <Camera size={16} aria-hidden="true" />
              <span>{isRequesting ? 'Starting…' : 'Enable Camera'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="camera-viewport">
        <video
          ref={videoRef}
          className={`camera-video ${isActive ? 'is-visible' : 'is-hidden'}`}
          autoPlay
          playsInline
          muted
          aria-label="Live camera preview of the cooking area"
        />

        {shutterActive && <div className="shutter-flash" aria-hidden="true" />}

        {isActive && (
          <div className="camera-overlay-badges">
            <span className="overlay-pill is-live">
              <span className="dot" aria-hidden="true" />
              Camera Live
            </span>
            {isRecording && (
              <span className="overlay-pill is-recording">
                <span className="dot is-pulsing" aria-hidden="true" />
                Recording Audio
              </span>
            )}
          </div>
        )}

        {!isActive && (
          <div className="camera-placeholder">
            {isSessionFinished ? (
              <>
                <div className="placeholder-icon-ring">
                  <CameraOff size={26} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">Camera turned off safely</p>
                <p className="placeholder-copy">
                  Your cooking session has finished and camera resources have been
                  released.
                </p>
              </>
            ) : hasError ? (
              <>
                <div className="placeholder-icon-ring is-warning">
                  <AlertCircle size={26} aria-hidden="true" />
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
                    className="btn btn-primary"
                    onClick={() => onStartCamera()}
                  >
                    <RefreshCw size={16} aria-hidden="true" />
                    <span>Try Again</span>
                  </button>
                )}
              </>
            ) : isRequesting ? (
              <>
                <div className="placeholder-icon-ring">
                  <Camera size={26} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">Requesting camera access…</p>
                <p className="placeholder-copy">
                  Please allow camera permission in your browser prompt to preview
                  the stove or prep counter.
                </p>
              </>
            ) : (
              <>
                <div className="placeholder-icon-ring">
                  <Camera size={26} aria-hidden="true" />
                </div>
                <p className="placeholder-heading">
                  Point the camera at the cooking area
                </p>
                <p className="placeholder-copy">
                  Use one steady view to capture colour, roasting texture, and key
                  moments as the recipe unfolds.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onStartCamera()}
                >
                  <Camera size={16} aria-hidden="true" />
                  <span>Start Camera Preview</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
