import { useEffect, useRef } from 'react';
import { AlertCircle, Clock, Loader2, Utensils } from 'lucide-react';
import FollowUpQueuePanel from './FollowUpQueuePanel';

const QUANTITY_WORD_TO_DIGIT = [
  [/डे[डड़]़?/gi, '1.5'],
  [/ढाई/gi, '2.5'],
  [/आधा|आधी/gi, '1/2'],
  [/चौथाई/gi, '1/4'],
  [/(^|\s)एक(?=\s|$)/gi, '$11'],
  [/(^|\s)दो(?=\s|$)/gi, '$12'],
  [/(^|\s)तीन(?=\s|$)/gi, '$13'],
  [/(^|\s)चार(?=\s|$)/gi, '$14'],
  [/(^|\s)पा[ंँ]च(?=\s|$)/gi, '$15'],
  [/(^|\s)छह(?=\s|$)/gi, '$16'],
  [/(^|\s)सात(?=\s|$)/gi, '$17'],
  [/(^|\s)आठ(?=\s|$)/gi, '$18'],
  [/(^|\s)नौ(?=\s|$)/gi, '$19'],
  [/(^|\s)दस(?=\s|$)/gi, '$110'],
  [/\bhalf\b/gi, '1/2'],
  [/\bquarter\b/gi, '1/4'],
  [/\bone\b/gi, '1'],
  [/\btwo\b/gi, '2'],
  [/\bthree\b/gi, '3'],
  [/\bfour\b/gi, '4'],
  [/\bfive\b/gi, '5'],
  [/\bsix\b/gi, '6'],
  [/\bseven\b/gi, '7'],
  [/\beight\b/gi, '8'],
  [/\bnine\b/gi, '9'],
  [/\bten\b/gi, '10'],
  [/\s+to\s+/gi, '–'],
];

function normalizeQuantityDigits(raw, fallback = '') {
  let text = String(raw || '').trim();
  if (!text) return fallback;
  for (const [pattern, replacement] of QUANTITY_WORD_TO_DIGIT) {
    text = text.replace(pattern, replacement);
  }
  return text.replace(/\s{2,}/g, ' ').trim();
}

export default function RecipeView({
  sessionId,
  apiBaseUrl,
  recipeName = '',
  cookName = '',
  lang = 'english',
  recipe,
  observations = [],
  onRecipeChange,
  followUps = [],
  onFollowUpsChange,
  analysisStatus,
  analysisError,
  onJumpToTimestamp,
  autoScroll = false,
}) {
  const cardRef = useRef(null);

  useEffect(() => {
    if (!autoScroll) return;
    if (analysisStatus === 'processing' || recipe) {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [analysisStatus, autoScroll, recipe]);

  if (analysisStatus === 'processing') {
    return (
      <section ref={cardRef} className="clean-recipe-loading" aria-live="polite">
        <div className="clean-loading-head">
          <Loader2 size={18} className="spin-icon" aria-hidden="true" />
          <h2 className="clean-loading-title">
            {recipeName?.trim()
              ? `Writing recipe for ${recipeName.trim()}…`
              : 'Writing your recipe…'}
          </h2>
        </div>
        <p className="clean-loading-sub">
          Organizing Hindi and English ingredients, quantities, and cooking steps from the video.
        </p>
        <div className="clean-skeleton-stack" aria-hidden="true">
          <span className="shimmer-line is-wide" />
          <span className="shimmer-line is-med" />
          <span className="shimmer-line is-wide" />
          <span className="shimmer-line is-med" />
        </div>
      </section>
    );
  }

  if (analysisStatus === 'failed') {
    return (
      <section ref={cardRef} className="clean-recipe-doc" aria-live="polite">
        <div className="clean-alert" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <span>
            Automatic recipe generation could not complete:{' '}
            {analysisError || 'Ensure the Python agent service is running on port 8001.'}{' '}
            Your original recording and transcript are preserved in Video &amp; Proof.
          </span>
        </div>
        {followUps.length > 0 && (
          <FollowUpQueuePanel
            sessionId={sessionId}
            apiBaseUrl={apiBaseUrl}
            cookName={cookName}
            followUps={followUps}
            onFollowUpsChange={onFollowUpsChange}
            onRecipeChange={onRecipeChange}
            onJumpToTimestamp={onJumpToTimestamp}
          />
        )}
      </section>
    );
  }

  if (!recipe) {
    return null;
  }

  const isHindi = lang === 'hindi';
  const activeData =
    (isHindi ? recipe.hindi : recipe.english) ||
    recipe.hindi ||
    recipe.english;

  const displayTitle =
    activeData?.title ||
    recipeName ||
    (isHindi ? 'पारिवारिक रेसिपी' : 'Homemade Recipe');

  const tagLabel =
    activeData?.cuisine_tag ||
    (cookName?.trim()
      ? isHindi
        ? `${cookName.trim()} की रेसिपी`
        : `${cookName.trim()}'s Recipe`
      : isHindi
        ? 'घरेलू रेसिपी'
        : 'Homemade');

  const baseApi = (apiBaseUrl || '').replace(/\/$/, '');

  // Resolve final dish hero photo: explicit recipe.hero_frame -> last observation frame -> last step frame
  let heroImageUrl = null;
  const explicitHero = activeData?.hero_frame || recipe?.hero_frame;
  if (explicitHero && sessionId && baseApi) {
    heroImageUrl =
      explicitHero.startsWith('http') || explicitHero.startsWith('data:')
        ? explicitHero
        : `${baseApi}/api/video-sessions/${encodeURIComponent(
            sessionId
          )}/frames/${encodeURIComponent(explicitHero)}`;
  } else if (observations?.length > 0) {
    for (let i = observations.length - 1; i >= 0; i -= 1) {
      const frames = observations[i]?.evidence_frames || [];
      const lastFrame = frames[frames.length - 1];
      if (lastFrame?.directUrl) {
        heroImageUrl = lastFrame.directUrl;
        break;
      }
      if (lastFrame?.filename && sessionId && baseApi) {
        heroImageUrl = `${baseApi}/api/video-sessions/${encodeURIComponent(
          sessionId
        )}/frames/${encodeURIComponent(lastFrame.filename)}`;
        break;
      }
    }
  } else if (activeData?.steps?.length > 0 && sessionId && baseApi) {
    for (let i = activeData.steps.length - 1; i >= 0; i -= 1) {
      const frames = activeData.steps[i]?.evidence_frames || [];
      const lastFrame = frames[frames.length - 1];
      if (lastFrame?.filename) {
        heroImageUrl = `${baseApi}/api/video-sessions/${encodeURIComponent(
          sessionId
        )}/frames/${encodeURIComponent(lastFrame.filename)}`;
        break;
      }
    }
  }

  return (
    <article
      ref={cardRef}
      className="clean-recipe-doc editorial-recipe-sheet"
      aria-labelledby="generated-recipe-title"
    >
      {/* Compact Editorial Top Header: Small Square Dish Icon + Title/Summary + Right Meta */}
      <header className="editorial-recipe-top">
        <div className="editorial-top-left">
          {heroImageUrl && (
            <img
              src={heroImageUrl}
              alt={displayTitle}
              className="editorial-square-thumb"
              loading="lazy"
            />
          )}
          <div className="editorial-title-stack">
            <h1 id="generated-recipe-title" className="clean-recipe-title">
              {displayTitle}
            </h1>
            {activeData?.summary && (
              <p className="editorial-recipe-sub">{activeData.summary}</p>
            )}
          </div>
        </div>

        <div className="editorial-top-meta">
          {activeData?.servings && (
            <span className="clean-meta-item">
              <Utensils size={15} aria-hidden="true" />
              <span>{activeData.servings}</span>
            </span>
          )}
          {activeData?.total_time && (
            <span className="clean-meta-item">
              <Clock size={15} aria-hidden="true" />
              <span>{activeData.total_time}</span>
            </span>
          )}
          <span className="clean-meta-pill">{tagLabel}</span>
        </div>
      </header>

      {/* 2-Column Editorial Body (Ingredients Card on Left | Directions on Right) */}
      <div className="editorial-two-col">
        {activeData?.ingredients?.length > 0 && (
          <section
            className="editorial-ingredients-box"
            aria-labelledby="ingredients-heading"
          >
            <h2 id="ingredients-heading" className="editorial-col-heading">
              {isHindi ? 'सामग्री' : 'INGREDIENTS'}
            </h2>
            <ul className="clean-ingredients-list">
              {activeData.ingredients.map((item, idx) => {
                const qty = normalizeQuantityDigits(item.quantity, '');
                const isEstimated =
                  !item.clarified &&
                  (item.confidence === 'low' ||
                    /approx|estimated|अनुमान|स्वादानुसार|अंदाज़/i.test(qty));

                return (
                  <li key={`ing-${idx}`} className="clean-ingredient-item">
                    <span>
                      {qty ? <strong>{qty} </strong> : null}
                      {item.name}
                    </span>
                    {isEstimated && !/estimated|अनुमान/i.test(qty) && (
                      <span className="clean-estimated-tag">
                        {isHindi ? ' (अनुमानित)' : ' (estimated)'}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {activeData?.steps?.length > 0 && (
          <section
            className="editorial-directions-col"
            aria-labelledby="preparation-heading"
          >
            <h2 id="preparation-heading" className="editorial-col-heading">
              {isHindi ? 'बनाने की विधि' : 'DIRECTIONS'}
            </h2>
            <ol className="clean-prep-list">
              {activeData.steps.map((step, idx) => (
                <li key={`step-${idx}`} className="clean-prep-item">
                  <span className="clean-prep-num">{idx + 1}.</span>
                  <p className="clean-prep-body">
                    {step.instruction}
                    {step.timestamp_formatted && (
                      <button
                        type="button"
                        className="recipe-time-pill is-inline"
                        onClick={() => onJumpToTimestamp?.(step)}
                        title={
                          isHindi
                            ? 'वीडियो और प्रमाण में इस पल को देखें'
                            : 'View this moment in Video & Proof'
                        }
                      >
                        {step.timestamp_formatted}
                      </button>
                    )}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      {activeData?.tips?.length > 0 && (
        <>
          <hr className="clean-hr" />
          <section className="clean-recipe-section" aria-labelledby="tips-heading">
            <h2 id="tips-heading" className="clean-section-label">
              {isHindi ? 'खास सुझाव' : 'NOTES & TIPS'}
            </h2>
            <ul className="clean-ingredients-list">
              {activeData.tips.map((tip, idx) => (
                <li key={`tip-${idx}`} className="clean-ingredient-item">
                  {tip}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </article>
  );
}
