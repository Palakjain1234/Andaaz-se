import { Camera, CheckCircle2, Mic, RotateCcw, Square } from 'lucide-react';

export default function CookingControls({
  isRecording,
  isCameraActive,
  isAudioRequesting,
  isSessionFinished,
  hasRecordingStarted,
  onStartRecording,
  onStopRecording,
  onCaptureStage,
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
            onClick={onStartRecording}
            disabled={isAudioRequesting}
          >
            <Mic size={17} aria-hidden="true" />
            <span>
              {isAudioRequesting
                ? 'Starting Mic…'
                : hasRecordingStarted
                  ? 'Resume Recording'
                  : 'Start Recording'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-stop"
            onClick={onStopRecording}
          >
            <Square size={15} fill="currentColor" aria-hidden="true" />
            <span>Stop Recording</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-capture"
          onClick={onCaptureStage}
          disabled={!isCameraActive}
        >
          <Camera size={17} aria-hidden="true" />
          <span>Capture Cooking Stage</span>
        </button>
      </div>

      <button
        type="button"
        className="btn btn-outline-finish"
        onClick={onFinishSession}
      >
        <CheckCircle2 size={17} aria-hidden="true" />
        <span>Finish Cooking Session</span>
      </button>
    </div>
  );
}
