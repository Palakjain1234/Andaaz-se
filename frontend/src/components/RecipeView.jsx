import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Clock,
  Download,
  ListChecks,
  Loader2,
  Volume2,
} from 'lucide-react';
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

function normalizeQuantityDigits(raw, fallback) {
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
              {recipeName?.trim()
                ? `Recipe loading… (${recipeName.trim()})`
                : 'Identifying dish & loading recipe…'}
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

  const baseApi = (apiBaseUrl || '').replace(/\/$/, '');

  const handleJumpToTime = (step) => {
    const sec =
      typeof step.timestamp_sec === 'number' && Number.isFinite(step.timestamp_sec)
        ? step.timestamp_sec
        : 0;
    const videoEl =
      document.querySelector('.upload-preview-video') ||
      document.querySelector('.camera-video');
    if (videoEl && Number.isFinite(sec)) {
      videoEl.currentTime = sec;
      videoEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      videoEl.play?.().catch(() => {});
    }
  };

  const handleDownloadPdf = () => {
    const prevTitle = document.title;
    document.title = `${displayTitle} - Andaaz Se`;
    window.print();
    setTimeout(() => {
      document.title = prevTitle;
    }, 500);
  };

  return (
    <article
      ref={cardRef}
      className="card recipe-card recipe-editorial-card"
      aria-labelledby="generated-recipe-title"
    >
      <div className="recipe-editorial-shell">
        <header className="recipe-editorial-header">
          <div className="recipe-editorial-meta-row">
            <span className="recipe-editorial-kicker">
              {isHindi ? `${cookName} की रसोई से · अंदाज़ से` : `From ${cookName}'s Kitchen · Andaaz Se`}
            </span>

            <div className="recipe-toolbar-actions">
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

              <button
                type="button"
                className="btn btn-sm btn-pdf-download"
                onClick={handleDownloadPdf}
              >
                <Download size={14} aria-hidden="true" />
                <span>{isHindi ? 'PDF डाउनलोड' : 'Download PDF'}</span>
              </button>
            </div>
          </div>

          <h2 id="generated-recipe-title" className="recipe-editorial-title">
            {displayTitle}
          </h2>

          {activeData?.summary && (
            <p className="recipe-editorial-deck">{activeData.summary}</p>
          )}

          {(activeData?.servings || activeData?.total_time) && (
            <div className="recipe-editorial-stats">
              {activeData.servings && (
                <span className="recipe-stat-pill">
                  {isHindi ? `परोसें: ${activeData.servings}` : `Serves: ${activeData.servings}`}
                </span>
              )}
              {activeData.total_time && (
                <span className="recipe-stat-pill">
                  <Clock size={12} aria-hidden="true" />
                  {activeData.total_time}
                </span>
              )}
            </div>
          )}
        </header>

        {/* 1. Ingredients Checklist */}
        {activeData?.ingredients?.length > 0 && (
          <section className="recipe-editorial-section" aria-labelledby="ingredients-heading">
            <h3 id="ingredients-heading" className="recipe-editorial-h3">
              {isHindi ? 'सामग्री' : 'Ingredients'}
            </h3>
            <div className="recipe-ingredients-card">
              <ul className="recipe-dotted-list">
                {activeData.ingredients.map((item, idx) => (
                  <li key={`ing-${idx}`} className="recipe-dotted-row">
                    <label className="recipe-ing-check-label">
                      <input
                        type="checkbox"
                        className="recipe-ing-checkbox"
                      />
                      <span className="recipe-dotted-name">{item.name}</span>
                    </label>
                    <span className="recipe-dotted-leader" aria-hidden="true" />
                    <span className="recipe-dotted-qty">
                      {normalizeQuantityDigits(
                        item.quantity,
                        isHindi ? 'अंदाज़ से' : 'Approximate'
                      )}
                      {item.clarified && (
                        <span className="recipe-verified-badge">
                          {isHindi ? 'स्पष्ट' : 'Verified'}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {/* 2. Editorial Method Steps */}
        {activeData?.steps?.length > 0 && (
          <section className="recipe-editorial-section" aria-labelledby="method-heading">
            <h3 id="method-heading" className="recipe-editorial-h3">
              {isHindi ? 'बनाने की विधि' : 'Method'}
            </h3>
            <ol className="editorial-steps-list">
              {activeData.steps.map((step, idx) => (
                <li key={`step-${idx}`} className="editorial-step">
                  <div className="editorial-step-head">
                    <span className="editorial-step-num">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    {step.timestamp_formatted && (
                      <button
                        type="button"
                        className="recipe-time-jump"
                        onClick={() => handleJumpToTime(step)}
                        title={isHindi ? 'वीडियो में इस पल पर जाएँ' : 'Jump to this moment in video'}
                      >
                        <Clock size={11} aria-hidden="true" />
                        <span>{step.timestamp_formatted}</span>
                      </button>
                    )}
                  </div>

                  <p className="editorial-step-prose">{step.instruction}</p>

                  {step.visual_cues && (
                    <p className="editorial-visual-cue">
                      <strong>{isHindi ? 'पहचान: ' : 'What to look for: '}</strong>
                      {step.visual_cues}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}

        {activeData?.tips?.length > 0 && (
          <section className="recipe-extra-box">
            <h4 className="recipe-section-heading">
              {isHindi ? 'खास टिप्स' : 'Kitchen Tips & Cues'}
            </h4>
            <ul className="recipe-tips-list">
              {activeData.tips.map((tip, idx) => (
                <li key={`tip-${idx}`}>{tip}</li>
              ))}
            </ul>
          </section>
        )}

        {/* 3. Video Proof, Original Speech & Clarifications (kept below the clean recipe) */}
        {(activeData?.steps?.some(
          (s) => s.original_speech_excerpts?.length > 0 || s.evidence_frames?.length > 0
        ) ||
          activeData?.uncertainties?.length > 0 ||
          followUps?.length > 0) && (
          <section className="recipe-proof-section" aria-labelledby="proof-heading">
            <h3 id="proof-heading" className="recipe-editorial-h3">
              {isHindi ? 'वीडियो प्रमाण और मूल संवाद' : 'Video Proof & Original Speech'}
            </h3>

            {activeData?.steps?.map((step, idx) => {
              const hasQuotes = step.original_speech_excerpts?.length > 0;
              const hasFrames = sessionId && baseApi && step.evidence_frames?.length > 0;
              if (!hasQuotes && !hasFrames) return null;

              return (
                <div key={`proof-${idx}`} className="recipe-proof-item">
                  <div className="editorial-step-head">
                    <span className="editorial-step-num">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    {step.timestamp_formatted && (
                      <button
                        type="button"
                        className="recipe-time-jump"
                        onClick={() => handleJumpToTime(step)}
                        title={isHindi ? 'वीडियो में इस पल पर जाएँ' : 'Jump to this moment in video'}
                      >
                        <Clock size={11} aria-hidden="true" />
                        <span>{step.timestamp_formatted}</span>
                      </button>
                    )}
                  </div>

                  {hasQuotes && (
                    <blockquote className="editorial-quote">
                      <span className="editorial-quote-label">
                        <Volume2 size={13} aria-hidden="true" />
                        {isHindi ? 'मूल संवाद' : `${cookName} says`}
                      </span>
                      <p className="editorial-quote-hi">
                        “{step.original_speech_excerpts.map((e) => e.text).join(' ')}”
                      </p>
                      {step.original_speech_excerpts.some((e) => e.translation) && (
                        <p className="editorial-quote-en">
                          “{step.original_speech_excerpts
                            .map((e) => e.translation)
                            .filter(Boolean)
                            .join(' ')}”
                        </p>
                      )}
                    </blockquote>
                  )}

                  {hasFrames && (
                    <div className="editorial-step-photos">
                      {step.evidence_frames.slice(0, 2).map((ef) => (
                        <img
                          key={ef.frame_id}
                          src={`${baseApi}/api/video-sessions/${encodeURIComponent(
                            sessionId
                          )}/frames/${encodeURIComponent(ef.filename)}`}
                          alt={`Step ${idx + 1} at ${
                            ef.timestamp_formatted || step.timestamp_formatted || ''
                          }`}
                          className="editorial-step-img"
                          loading="lazy"
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {activeData?.uncertainties?.length > 0 && (
              <section className="recipe-extra-box is-uncertainty">
                <h4 className="recipe-section-heading">
                  {isHindi ? 'अनुमानित मात्राएँ' : 'Estimated / Unclear Notes'}
                </h4>
                <ul className="recipe-tips-list">
                  {activeData.uncertainties.map((note, idx) => (
                    <li key={`unc-${idx}`}>{note}</li>
                  ))}
                </ul>
              </section>
            )}

            <FollowUpQueuePanel
              sessionId={sessionId}
              apiBaseUrl={apiBaseUrl}
              cookName={cookName}
              followUps={followUps}
              onFollowUpsChange={onFollowUpsChange}
              onRecipeChange={onRecipeChange}
            />
          </section>
        )}

      </div>
    </article>
  );
}
