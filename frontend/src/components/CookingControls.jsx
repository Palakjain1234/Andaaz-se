import { CheckCircle2, Mic, RotateCcw } from 'lucide-react';

export default function CookingControls({
  isRecording,
  isAudioRequesting,
  isSessionFinished,
  onStartSession,
  onFinishSession,
  onStartNewSession,
}) {
  if (isSessionFinished) {
    return (
      <div className="controls-bar is-finished">
        <div className="finished-bar-note">
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>
            Session completed safely. Camera and microphone have been released.
          </span>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={onStartNewSession}
        >
          <RotateCcw size={16} aria-hidden="true" />
          <span>Start New Session</span>
        </button>
      </div>
    );
  }

  return (
    <div className="controls-bar" role="group" aria-label="Cooking session controls">
      <div className="controls-primary-group">
        {!isRecording ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={onStartSession}
            disabled={isAudioRequesting}
          >
            <Mic size={17} aria-hidden="true" />
            <span>
              {isAudioRequesting
                ? 'Starting Session…'
                : 'Start Cooking Session'}
            </span>
          </button>
        ) : (
          <div className="hands-free-indicator" aria-live="polite">
            <span className="dot is-pulsing" aria-hidden="true" />
            <span>
              Hands-free mode active — recording audio, video &amp; observations
              automatically
            </span>
          </div>
        )}
      </div>

      {isRecording && (
        <button
          type="button"
          className="btn btn-stop"
          onClick={onFinishSession}
        >
          <CheckCircle2 size={17} aria-hidden="true" />
          <span>Finish Cooking Session</span>
        </button>
      )}
    </div>
  );
}
