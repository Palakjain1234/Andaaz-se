import { Clock, Eye, Sparkles } from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

/**
 * Read-only chronological timeline of cooking observations generated
 * automatically by local frame extraction + Qwen3-VL visual analysis.
 * Requires zero manual photo capture or user input.
 */
export default function AutonomousTimeline({
  sessionId,
  apiBaseUrl,
  observations = [],
  analysisStatus = 'idle',
  isRecording = false,
}) {
  const base = apiBaseUrl.replace(/\/$/, '');

  return (
    <section
      className="card timeline-card"
      aria-labelledby="autonomous-timeline-title"
    >
      <div className="card-header">
        <div className="card-title-group">
          <Eye size={18} className="card-icon" aria-hidden="true" />
          <div>
            <h2 id="autonomous-timeline-title" className="card-title">
              Autonomous Cooking Observations
            </h2>
            <p className="card-subtitle">
              Automatically extracted visual moments, ingredients, textures &amp;
              speech alignment
            </p>
          </div>
        </div>

        <span className="count-pill">
          {analysisStatus === 'observing' || analysisStatus === 'processing'
            ? 'Analyzing…'
            : `${observations.length} ${
                observations.length === 1 ? 'observation' : 'observations'
              }`}
        </span>
      </div>

      {observations.length === 0 ? (
        <div className="timeline-empty">
          <p className="timeline-empty-title">
            {isRecording
              ? 'Watching & listening automatically…'
              : 'Observations will appear automatically'}
          </p>
          <p className="timeline-empty-copy">
            No manual photo capture needed. Andaaz Se continuously records the
            cooking session, extracts key moments, and analyzes ingredients,
            actions, colour, and texture automatically in the background.
          </p>
        </div>
      ) : (
        <ol className="observation-grid" role="list">
          {observations.map((obs, index) => {
            const startLabel = formatTimestamp(
              Math.floor(obs.timestamp_start || 0)
            );
            const endLabel = formatTimestamp(Math.floor(obs.timestamp_end || 0));
            const primaryFrame = obs.evidence_frames?.[0];
            const frameUrl = primaryFrame?.filename
              ? `${base}/api/video-sessions/${encodeURIComponent(
                  sessionId
                )}/frames/${encodeURIComponent(primaryFrame.filename)}`
              : null;

            return (
              <li
                key={obs.observation_id || `obs-${index}`}
                className="observation-card"
              >
                {frameUrl && (
                  <div className="photo-frame">
                    <img
                      src={frameUrl}
                      alt={
                        obs.summary ||
                        `Automatic cooking observation at ${startLabel}`
                      }
                      className="photo-img"
                      loading="lazy"
                    />
                    <span className="photo-timestamp">
                      <Clock size={12} aria-hidden="true" />
                      <span>
                        {startLabel}–{endLabel}
                      </span>
                    </span>
                  </div>
                )}

                <div className="observation-body">
                  <div className="observation-meta-row">
                    <span className="stage-index">
                      Moment {index + 1} · {obs.cooking_state || 'cooking'}
                    </span>
                    <span className="observation-evidence-count">
                      {obs.evidence_frame_ids?.length || 0} frames
                    </span>
                  </div>

                  {obs.summary && (
                    <p className="observation-summary">{obs.summary}</p>
                  )}

                  {obs.original_transcripts?.length > 0 && (
                    <blockquote className="observation-speech">
                      “{obs.original_transcripts.map((t) => t.text).join(' ')}”
                    </blockquote>
                  )}

                  <div className="observation-tags">
                    {(obs.ingredients || []).map((item) => (
                      <span key={`ing-${item}`} className="obs-tag is-ingredient">
                        {item}
                      </span>
                    ))}
                    {(obs.actions || []).map((act) => (
                      <span key={`act-${act}`} className="obs-tag is-action">
                        {act}
                      </span>
                    ))}
                    {obs.colour && (
                      <span className="obs-tag is-cue">Colour: {obs.colour}</span>
                    )}
                    {obs.texture && (
                      <span className="obs-tag is-cue">
                        Texture: {obs.texture}
                      </span>
                    )}
                  </div>

                  {obs.quantities?.length > 0 && (
                    <ul className="observation-quantities">
                      {obs.quantities.map((q, qIdx) => (
                        <li key={`q-${qIdx}`}>
                          <strong>{q.ingredient}:</strong>{' '}
                          {q.approximate_estimate || q.raw_phrase || 'Approximate'}
                          {q.confidence && (
                            <span className="obs-confidence">
                              {' '}
                              ({q.confidence} confidence)
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {obs.uncertainty_notes?.length > 0 && (
                    <p className="observation-uncertainty">
                      <Sparkles size={12} aria-hidden="true" />
                      <span>{obs.uncertainty_notes[0]}</span>
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
