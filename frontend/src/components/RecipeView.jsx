import { useState } from 'react';
import { AlertCircle, BookOpen, Clock, Loader2, Sparkles } from 'lucide-react';
import FollowUpQueuePanel from './FollowUpQueuePanel';

function RecipeColumn({ langLabel, data, sessionId, apiBaseUrl }) {
  if (!data) return null;
  const base = (apiBaseUrl || '').replace(/\/$/, '');

  return (
    <div className="recipe-column">
      <div className="recipe-lang-header">
        <span className="recipe-lang-badge">{langLabel}</span>
        <h3 className="recipe-doc-title">{data.title || 'Untitled Recipe'}</h3>
      </div>

      {data.summary && <p className="recipe-doc-summary">{data.summary}</p>}

      {data.ingredients?.length > 0 && (
        <div className="recipe-section">
          <h4 className="recipe-section-heading">Ingredients</h4>
          <ul className="recipe-ingredients-list">
            {data.ingredients.map((item, idx) => (
              <li key={`ing-${idx}`} className="recipe-ingredient-item">
                <span className="recipe-ing-name">{item.name}</span>
                <span className="recipe-ing-qty">
                  {item.quantity || 'Approximate'}
                  {item.confidence ? ` · ${item.confidence}` : ''}
                </span>
                {item.note && (
                  <span className="recipe-ing-note">{item.note}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {data.steps?.length > 0 && (
        <div className="recipe-section">
          <h4 className="recipe-section-heading">Method</h4>
          <ol className="recipe-steps-list">
            {data.steps.map((step, idx) => {
              const bestFrame = step.evidence_frames?.[0];
              return (
                <li key={`step-${idx}`} className="recipe-step-item">
                  <div className="recipe-step-meta">
                    {step.timestamp_formatted && (
                      <span className="recipe-step-time">
                        <Clock size={11} aria-hidden="true" />
                        <span>{step.timestamp_formatted}</span>
                      </span>
                    )}
                  </div>
                  <p className="recipe-step-text">{step.instruction}</p>
                  {sessionId && base && bestFrame?.filename && (
                    <div className="recipe-step-thumbs">
                      <img
                        src={`${base}/api/video-sessions/${encodeURIComponent(
                          sessionId
                        )}/frames/${encodeURIComponent(bestFrame.filename)}`}
                        alt={`Step ${step.step_number} at ${
                          bestFrame.timestamp_formatted ||
                          step.timestamp_formatted ||
                          ''
                        }`}
                        className="recipe-step-thumb"
                        loading="lazy"
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {data.tips?.length > 0 && (
        <div className="recipe-section">
          <h4 className="recipe-section-heading">Implicit Tips &amp; Cues</h4>
          <ul className="recipe-tips-list">
            {data.tips.map((tip, idx) => (
              <li key={`tip-${idx}`}>{tip}</li>
            ))}
          </ul>
        </div>
      )}

      {data.uncertainties?.length > 0 && (
        <div className="recipe-section recipe-uncertainties">
          <h4 className="recipe-section-heading">Tracked Uncertainties</h4>
          <ul className="recipe-tips-list">
            {data.uncertainties.map((note, idx) => (
              <li key={`unc-${idx}`}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function RecipeView({
  sessionId,
  apiBaseUrl,
  cookName,
  recipe,
  followUps = [],
  onFollowUpsChange,
  analysisStatus,
  analysisError,
}) {
  const [viewMode, setViewMode] = useState('both'); // 'both' | 'hindi' | 'english'

  if (analysisStatus === 'processing') {
    return (
      <section className="card recipe-card" aria-live="polite">
        <div className="recipe-loading-state">
          <Loader2 size={22} className="spin-icon" aria-hidden="true" />
          <div>
            <h2 className="card-title">
              Automatically preparing Hindi &amp; English recipe…
            </h2>
            <p className="card-subtitle">
              Analyzing extracted cooking frames with Qwen3-VL and aligning with
              verbatim speech. Original audio, video, and transcript are
              preserved as evidence.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (analysisStatus === 'failed') {
    return (
      <section className="card recipe-card" aria-live="polite">
        <div className="inline-alert" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          <span>
            Automatic recipe generation could not complete:{' '}
            {analysisError || 'Ensure the Python agent service is running on port 8001.'}{' '}
            Your original recording and transcript are safely preserved.
          </span>
        </div>
        <FollowUpQueuePanel
          sessionId={sessionId}
          apiBaseUrl={apiBaseUrl}
          cookName={cookName}
          followUps={followUps}
          onFollowUpsChange={onFollowUpsChange}
        />
      </section>
    );
  }

  if (!recipe) {
    if (followUps.length === 0) return null;
    return (
      <section className="card recipe-card" aria-live="polite">
        <FollowUpQueuePanel
          sessionId={sessionId}
          apiBaseUrl={apiBaseUrl}
          cookName={cookName}
          followUps={followUps}
          onFollowUpsChange={onFollowUpsChange}
        />
      </section>
    );
  }

  return (
    <section className="card recipe-card" aria-labelledby="generated-recipe-title">
      <div className="card-header">
        <div className="card-title-group">
          <BookOpen size={18} className="card-icon" aria-hidden="true" />
          <div>
            <h2 id="generated-recipe-title" className="card-title">
              Generated Heirloom Recipe
            </h2>
            <p className="card-subtitle">
              Synthesized automatically from visual observations &amp; original
              speech (no invented quantities)
            </p>
          </div>
        </div>

        <div className="recipe-lang-toggle" role="group" aria-label="Recipe language view">
          <button
            type="button"
            className={`btn btn-sm ${viewMode === 'both' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setViewMode('both')}
          >
            Both
          </button>
          <button
            type="button"
            className={`btn btn-sm ${viewMode === 'hindi' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setViewMode('hindi')}
          >
            हिन्दी
          </button>
          <button
            type="button"
            className={`btn btn-sm ${viewMode === 'english' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setViewMode('english')}
          >
            English
          </button>
        </div>
      </div>

      <div
        className={`recipe-columns ${viewMode === 'both' ? 'is-split' : 'is-single'}`}
      >
        {(viewMode === 'both' || viewMode === 'hindi') && (
          <RecipeColumn
            langLabel="हिन्दी (Hindi)"
            data={recipe.hindi}
            sessionId={sessionId}
            apiBaseUrl={apiBaseUrl}
          />
        )}
        {(viewMode === 'both' || viewMode === 'english') && (
          <RecipeColumn
            langLabel="English"
            data={recipe.english}
            sessionId={sessionId}
            apiBaseUrl={apiBaseUrl}
          />
        )}
      </div>

      <FollowUpQueuePanel
        sessionId={sessionId}
        apiBaseUrl={apiBaseUrl}
        cookName={cookName}
        followUps={followUps}
        onFollowUpsChange={onFollowUpsChange}
      />

      <div className="summary-future-note">
        <Sparkles size={15} aria-hidden="true" />
        <span>
          Selected keyframe pictures, verbatim transcripts, and structured
          observations are saved permanently; temporary full video is purged
          only after verification.
        </span>
      </div>
    </section>
  );
}
