import { useState } from 'react';
import { ArrowRight, Image as ImageIcon, Loader2 } from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

const META_DEVICE_RE = /\b(phone|smartphone|screen|video|youtube|holding|watching|device|displaying)\b/i;

function getCleanFramePurpose(obs, index) {
  const rawLabel = (obs.stage_label || '').trim();
  if (rawLabel && !META_DEVICE_RE.test(rawLabel) && rawLabel.toLowerCase() !== 'ignored') {
    return rawLabel;
  }

  const action = (obs.actions?.[0] || obs.cooking_state || '').trim();
  const ingredient = (obs.ingredients?.[0] || '').trim();
  if (action && action.toLowerCase() !== 'unknown' && ingredient) {
    const capAction = action.charAt(0).toUpperCase() + action.slice(1);
    return `${capAction} ${ingredient}`;
  }
  if (ingredient) {
    return `Adding ${ingredient}`;
  }
  if (action && action.toLowerCase() !== 'unknown') {
    return action.charAt(0).toUpperCase() + action.slice(1);
  }
  return `Cooking stage ${index + 1}`;
}

/**
 * Compact, visual-first Key Cooking Moments card matching the mobile design:
 * - Shows a crisp 3-column thumbnail strip (timestamp + concise English cooking purpose)
 * - "View All →" toggles the full curated grid on mobile or desktop
 * - Automatically hides waste frames (empty gas burners, paused screens)
 */
export default function AutonomousTimeline({
  sessionId,
  apiBaseUrl,
  observations = [],
  analysisStatus = 'idle',
  isRecording = false,
}) {
  const [showAll, setShowAll] = useState(false);
  const base = apiBaseUrl.replace(/\/$/, '');

  const strictlyUseful = observations.filter(
    (obs) => obs.is_useful_recipe_stage !== false
  );
  // Fallback: if the model over-filtered every frame (e.g., when filming a phone screen),
  // still show observations that have captured frames so Key Cooking Moments is not blank.
  const curatedObservations =
    strictlyUseful.length > 0
      ? strictlyUseful
      : observations.filter((obs) => (obs.evidence_frames?.length || 0) > 0);

  const visibleObservations = showAll
    ? curatedObservations
    : curatedObservations.slice(0, 6);

  return (
    <section
      className="card timeline-card"
      aria-labelledby="autonomous-timeline-title"
    >
      <div className="card-header">
        <div className="card-title-group">
          <ImageIcon size={18} className="card-icon" aria-hidden="true" />
          <h2 id="autonomous-timeline-title" className="card-title">
            Key Cooking Moments
          </h2>
        </div>

        {curatedObservations.length > 3 ? (
          <button
            type="button"
            className="moments-view-all-btn"
            onClick={() => setShowAll((prev) => !prev)}
          >
            <span>{showAll ? 'Show Less' : 'View All'}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        ) : (
          <span className="moments-status-hint">
            {analysisStatus === 'observing' || analysisStatus === 'processing'
              ? 'Analyzing…'
              : curatedObservations.length > 0
                ? `${curatedObservations.length} captured`
                : 'Auto'}
          </span>
        )}
      </div>

      {curatedObservations.length === 0 ? (
        analysisStatus === 'processing' || analysisStatus === 'observing' ? (
          <div className="moments-loading-wrap" aria-live="polite">
            <div className="moments-loading-status">
              <Loader2 size={15} className="spin-icon" aria-hidden="true" />
              <span>Loading key cooking moments…</span>
            </div>
            <div className="moments-strip" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <div key={`skel-${i}`} className="moment-mini-card is-skeleton">
                  <div className="moment-thumb-wrap shimmer-block" />
                  <div className="moment-mini-meta">
                    <span className="shimmer-line is-short" />
                    <span className="shimmer-line is-med" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="timeline-empty">
            <p className="timeline-empty-copy">
              {isRecording
                ? 'Capturing key cooking stages automatically…'
                : 'Key moments like grating, stirring, and adding milk will appear here automatically.'}
            </p>
          </div>
        )
      ) : (
        <ol
          className={`moments-strip ${showAll ? 'is-expanded' : ''}`}
          role="list"
        >
          {visibleObservations.map((obs, index) => {
            const startLabel = formatTimestamp(
              Math.floor(obs.timestamp_start || 0)
            );
            const preferredFrame =
              obs.evidence_frames?.find((f) => f.role === 'during') ||
              obs.evidence_frames?.find((f) => f.role === 'after') ||
              obs.evidence_frames?.[0];
            const frameUrl = preferredFrame?.filename
              ? `${base}/api/video-sessions/${encodeURIComponent(
                  sessionId
                )}/frames/${encodeURIComponent(preferredFrame.filename)}`
              : null;

            const stageHeading = getCleanFramePurpose(obs, index);

            return (
              <li
                key={obs.observation_id || `obs-${index}`}
                className="moment-mini-card"
              >
                <div className="moment-thumb-wrap">
                  {frameUrl ? (
                    <img
                      src={frameUrl}
                      alt={stageHeading}
                      className="moment-thumb-img"
                      loading="lazy"
                    />
                  ) : (
                    <div className="moment-thumb-fallback" aria-hidden="true" />
                  )}
                </div>
                <div className="moment-mini-meta">
                  <span className="moment-mini-time">{startLabel}</span>
                  <span className="moment-mini-label">{stageHeading}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
