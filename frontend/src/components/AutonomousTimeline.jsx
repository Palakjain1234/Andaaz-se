import { useState } from 'react';
import { ArrowRight, Image as ImageIcon } from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

/**
 * Compact, visual-first Key Cooking Moments card matching the mobile design:
 * - Shows a crisp 3-column thumbnail strip (timestamp + short label)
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

  const curatedObservations = observations.filter(
    (obs) => obs.is_useful_recipe_stage !== false
  );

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
        <div className="timeline-empty">
          <p className="timeline-empty-copy">
            {isRecording
              ? 'Capturing key cooking stages automatically…'
              : 'Key moments like grating, stirring, and adding milk will appear here automatically.'}
          </p>
        </div>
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

            const stageHeading =
              obs.stage_label?.trim() ||
              (obs.cooking_state && obs.cooking_state !== 'unknown'
                ? obs.cooking_state
                : `Stage ${index + 1}`);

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
