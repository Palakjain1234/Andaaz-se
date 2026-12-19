import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Clock,
  ListChecks,
  Loader2,
  Sparkles,
} from 'lucide-react';
import FollowUpQueuePanel from './FollowUpQueuePanel';

export default function RecipeView({
  sessionId,
  apiBaseUrl,
  recipeName = '',
  cookName = 'Dadi',
  recipe,
  onRecipeChange,
  followUps = [],
  onFollowUpsChange,
  analysisStatus,
  analysisError,
  autoScroll = true,
}) {
  // Default to Hindi; toggle cleanly between Hindi and English
  const [lang, setLang] = useState('hindi'); // 'hindi' | 'english'
  const cardRef = useRef(null);

  useEffect(() => {
    if (!autoScroll) return;
    if (analysisStatus === 'processing' || recipe) {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [analysisStatus, autoScroll, recipe]);

  if (analysisStatus === 'processing') {
    return (
      <section
        ref={cardRef}
        className="card recipe-card recipe-card-hero"
        aria-live="polite"
      >
        <div className="recipe-loading-hero">
          <div className="recipe-loading-badge" aria-hidden="true">
            <Loader2 size={22} className="spin-icon" />
          </div>
          <div className="recipe-loading-copy">
            <h2 className="recipe-hero-title">
              Recipe loading… ({recipeName || `${cookName}'s Dish`})
            </h2>
            <p className="card-subtitle">
              Preparing Hindi &amp; English ingredients with measurements and
              step-by-step method…
            </p>
            <div className="recipe-loading-pills">
              <span className="recipe-meta-chip">
                <BookOpen size={12} aria-hidden="true" />
                <span>हिन्दी &amp; English</span>
              </span>
              <span className="recipe-meta-chip">
                <ListChecks size={12} aria-hidden="true" />
                <span>Ingredients &amp; Method</span>
              </span>
            </div>
          </div>
        </div>

        {/* Shimmer skeleton preview matching Ingredients-first -> Recipe-second layout */}
        <div className="recipe-skeleton-stack" aria-hidden="true">
          <div className="recipe-ingredients-card is-skeleton">
            <span className="shimmer-line is-light is-wide" />
            <span className="shimmer-line is-light is-med" />
            <span className="shimmer-line is-light is-wide" />
          </div>
          <div className="recipe-steps-card is-skeleton">
            <span className="shimmer-line is-wide" />
            <span className="shimmer-line is-med" />
            <span className="shimmer-line is-wide" />
          </div>
        </div>
      </section>
    );
  }

  if (analysisStatus === 'failed') {
    return (
      <section ref={cardRef} className="card recipe-card" aria-live="polite">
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
      <section ref={cardRef} className="card recipe-card" aria-live="polite">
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

  const isHindi = lang === 'hindi';
  const activeData =
    (isHindi ? recipe.hindi : recipe.english) ||
    recipe.hindi ||
    recipe.english;

  const displayTitle =
    activeData?.title || recipeName || (isHindi ? 'पारिवारिक रेसिपी' : 'Heirloom Recipe');

  return (
    <section
      ref={cardRef}
      className="card recipe-card recipe-card-hero"
      aria-labelledby="generated-recipe-title"
    >
      {/* Clean text-only Recipe Card Header + Hindi/English Toggle (Default: Hindi) */}
      <div className="recipe-card-intro">
        <div className="recipe-hero-top-row">
          <div>
            <h2 id="generated-recipe-title" className="recipe-hero-title">
              {displayTitle}
            </h2>
            <p className="recipe-hero-subtitle">
              {isHindi ? `${cookName} की रसोई से` : `From ${cookName}'s Kitchen`}
            </p>
          </div>

          <div
            className="recipe-lang-toggle"
            role="group"
            aria-label="Recipe language"
          >
            <button
              type="button"
              className={`btn btn-sm ${isHindi ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={isHindi}
              onClick={() => setLang('hindi')}
            >
              हिन्दी
            </button>
            <button
              type="button"
              className={`btn btn-sm ${!isHindi ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={!isHindi}
              onClick={() => setLang('english')}
            >
              English
            </button>
          </div>
        </div>
      </div>

      {/* 1. FIRST: Ingredients with Measurements (Rose Dotted-Leader Card, No Images) */}
      {activeData?.ingredients?.length > 0 && (
        <div className="recipe-ingredients-block">
          <h3 className="recipe-ingredients-heading">
            {isHindi ? 'सामग्री:' : 'Ingredients:'}
          </h3>
          <div className="recipe-ingredients-card">
            <ul className="recipe-dotted-list">
              {activeData.ingredients.map((item, idx) => (
                <li key={`ing-${idx}`} className="recipe-dotted-row">
                  <span className="recipe-dotted-name">{item.name}</span>
                  <span className="recipe-dotted-leader" aria-hidden="true" />
                  <span className="recipe-dotted-qty">
                    {item.quantity || (isHindi ? 'अंदाज़ से' : 'Approximate')}
                    {item.clarified ? ' ✓' : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* 2. SECOND: Recipe / Method Steps (Rounded Text Card, No Images) */}
      {activeData?.steps?.length > 0 && (
        <div className="recipe-ingredients-block" style={{ marginTop: '1.15rem' }}>
          <h3 className="recipe-ingredients-heading">
            {isHindi ? 'बनाने की विधि:' : 'Recipe:'}
          </h3>
          <div className="recipe-steps-card">
            <ol className="recipe-numbered-steps">
              {activeData.steps.map((step, idx) => (
                <li key={`step-${idx}`} className="recipe-numbered-step">
                  <div className="recipe-numbered-row">
                    <span className="recipe-step-index">{idx + 1}.</span>
                    <div className="recipe-step-content">
                      <p className="recipe-step-text">
                        {step.instruction}
                        {step.timestamp_formatted && (
                          <span className="recipe-inline-time">
                            <Clock size={10} aria-hidden="true" />
                            {step.timestamp_formatted}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {activeData?.tips?.length > 0 && (
        <div className="recipe-extra-box" style={{ marginTop: '1rem' }}>
          <h4 className="recipe-section-heading">
            {isHindi ? 'खास टिप्स' : 'Implicit Tips & Cues'}
          </h4>
          <ul className="recipe-tips-list">
            {activeData.tips.map((tip, idx) => (
              <li key={`tip-${idx}`}>{tip}</li>
            ))}
          </ul>
        </div>
      )}

      {activeData?.uncertainties?.length > 0 && (
        <div
          className="recipe-extra-box is-uncertainty"
          style={{ marginTop: '0.75rem' }}
        >
          <h4 className="recipe-section-heading">
            {isHindi ? 'अनुमानित मात्राएँ' : 'Tracked Uncertainties'}
          </h4>
          <ul className="recipe-tips-list">
            {activeData.uncertainties.map((note, idx) => (
              <li key={`unc-${idx}`}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      <FollowUpQueuePanel
        sessionId={sessionId}
        apiBaseUrl={apiBaseUrl}
        cookName={cookName}
        followUps={followUps}
        onFollowUpsChange={onFollowUpsChange}
        onRecipeChange={onRecipeChange}
      />

      <div className="summary-future-note">
        <Sparkles size={15} aria-hidden="true" />
        <span>
          Key cooking frames appear below under Key Cooking Moments; original
          speech and timestamps are preserved.
        </span>
      </div>
    </section>
  );
}
