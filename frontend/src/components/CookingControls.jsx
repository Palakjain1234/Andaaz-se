import { Flag, Heart, Lightbulb, Mic, RotateCcw } from 'lucide-react';

export default function CookingControls({
  isRecording,
  isPaused,
  isAudioRequesting,
  isSessionFinished,
  onStartSession,
  onFinishSession,
  onStartNewSession,
}) {
  return (
    <div className="session-cta-stack" role="group" aria-label="Cooking session actions">
      {isSessionFinished ? (
        <button
          type="button"
          className="btn-hero-pill"
          onClick={onStartNewSession}
        >
          <RotateCcw size={18} aria-hidden="true" />
          <span>Start New Session</span>
        </button>
      ) : isRecording || isPaused ? (
        <button
          type="button"
          className="btn-hero-pill"
          onClick={onFinishSession}
        >
          <Flag size={18} aria-hidden="true" />
          <span>Finish Cooking Session</span>
        </button>
      ) : (
        <button
          type="button"
          className="btn-hero-pill"
          onClick={onStartSession}
          disabled={isAudioRequesting}
        >
          <Mic size={18} aria-hidden="true" />
          <span>
            {isAudioRequesting ? 'Starting Session…' : 'Start Cooking Session'}
          </span>
        </button>
      )}

      <div className="no-manual-pill">
        <Lightbulb size={15} className="no-manual-bulb" aria-hidden="true" />
        <span>No manual photo capture needed!</span>
        <Heart
          size={13}
          fill="currentColor"
          className="no-manual-heart"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
