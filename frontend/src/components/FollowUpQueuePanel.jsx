import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  HelpCircle,
  Loader2,
  Send,
} from 'lucide-react';

/**
 * Post-session interactive Follow-Up Q&A carousel (one question at a time).
 * Answering a question automatically updates the bilingual recipe above
 * and smoothly advances to the next pending question, with "1 of N" pagination below.
 */
export default function FollowUpQueuePanel({
  sessionId,
  apiBaseUrl,
  cookName = 'Dadi',
  followUps = [],
  onFollowUpsChange,
  onRecipeChange,
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [drafts, setDrafts] = useState({});
  const [submittingId, setSubmittingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  // Keep activeIndex within bounds whenever followUps changes
  useEffect(() => {
    if (!Array.isArray(followUps) || followUps.length === 0) return;
    setActiveIndex((prev) => {
      if (prev >= followUps.length) {
        const firstPending = followUps.findIndex((t) => !t.resolved);
        return firstPending >= 0 ? firstPending : 0;
      }
      return prev;
    });
  }, [followUps]);

  if (!Array.isArray(followUps) || followUps.length === 0) {
    return null;
  }

  const base = (apiBaseUrl || '').replace(/\/$/, '');
  const totalCount = followUps.length;
  const safeIndex = Math.min(Math.max(0, activeIndex), totalCount - 1);
  const ticket = followUps[safeIndex];
  const pendingCount = followUps.filter((t) => !t.resolved).length;
  const resolvedCount = totalCount - pendingCount;

  const submitAnswerValue = async (rawAnswer) => {
    const answer = String(rawAnswer || '').trim();
    if (!answer || !sessionId || !base) return;

    setSubmittingId(ticket.id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `${base}/api/video-sessions/${encodeURIComponent(
          sessionId
        )}/follow-ups/${encodeURIComponent(ticket.id)}/answer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data?.error || `Could not save answer (HTTP ${res.status})`
        );
      }

      const nextList = Array.isArray(data.allFollowUps)
        ? data.allFollowUps
        : data.ticket
          ? followUps.map((item) =>
              item.id === ticket.id ? data.ticket : item
            )
          : followUps;

      onFollowUpsChange?.(nextList);
      if (data.recipe && onRecipeChange) {
        onRecipeChange(data.recipe);
      }

      setDrafts((prev) => {
        const next = { ...prev };
        delete next[ticket.id];
        return next;
      });

      // Automatically swipe/advance to the next unanswered question
      const nextUnresolvedAfter = nextList.findIndex(
        (item, idx) => idx > safeIndex && !item.resolved
      );
      if (nextUnresolvedAfter >= 0) {
        setActiveIndex(nextUnresolvedAfter);
      } else {
        const anyUnresolved = nextList.findIndex((item) => !item.resolved);
        if (anyUnresolved >= 0) {
          setActiveIndex(anyUnresolved);
        } else if (safeIndex < nextList.length - 1) {
          setActiveIndex(safeIndex + 1);
        }
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Could not save clarification answer.');
    } finally {
      setSubmittingId(null);
    }
  };

  const handleSubmitAnswer = async (e) => {
    e.preventDefault();
    await submitAnswerValue(drafts[ticket.id] || '');
  };

  const isResolved = Boolean(ticket.resolved);
  const isSaving = submittingId === ticket.id;
  const imgSrc =
    ticket.imageRef && base && sessionId
      ? ticket.imageRef.startsWith('data:') ||
        ticket.imageRef.startsWith('http')
        ? ticket.imageRef
        : `${base}/api/video-sessions/${encodeURIComponent(
            sessionId
          )}/frames/${encodeURIComponent(ticket.imageRef)}`
      : null;

  return (
    <div className="followup-panel" aria-labelledby="followup-panel-heading">
      <div className="followup-panel-header">
        <div className="followup-title-group">
          <HelpCircle size={17} className="card-icon" aria-hidden="true" />
          <div>
            <h3 id="followup-panel-heading" className="followup-heading">
              Quick Follow-Up Questions for {cookName}
            </h3>
            <p className="followup-subtitle">
              Answer one by one — Hindi &amp; English recipe cards update
              automatically.
            </p>
          </div>
        </div>
        <span
          className={`status-pill ${
            pendingCount === 0 ? 'status-pill-mint' : 'status-pill-blush'
          }`}
        >
          {pendingCount === 0
            ? `All ${resolvedCount} clarified ✓`
            : `${pendingCount} pending`}
        </span>
      </div>

      {errorMsg && (
        <div className="inline-alert" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Single Active Question Card (auto-slides to next after Save) */}
      <div
        key={ticket.id}
        className={`followup-item followup-slide-card ${
          isResolved ? 'is-resolved' : ''
        }`}
      >
        <div className="followup-item-top">
          {imgSrc && (
            <img
              src={imgSrc}
              alt={`Moment at ${ticket.timestampFormatted || '00:00'}`}
              className="followup-thumb"
              loading="lazy"
            />
          )}
          <div className="followup-item-body">
            <div className="followup-meta-row">
              {ticket.timestampFormatted && (
                <span className="recipe-step-time">
                  <Clock size={11} aria-hidden="true" />
                  <span>{ticket.timestampFormatted}</span>
                </span>
              )}
              <span
                className={`followup-priority-tag is-${
                  ticket.priority || 'medium'
                }`}
              >
                {ticket.priority || 'medium'} priority
              </span>
              {isResolved && (
                <span className="followup-answered-tag">
                  <CheckCircle2 size={12} aria-hidden="true" />
                  <span>Answered</span>
                </span>
              )}
            </div>

            <p className="followup-question">{ticket.question}</p>

            {ticket.metadata?.spokenText && (
              <p className="followup-spoken-quote">
                “{ticket.metadata.spokenText}”
              </p>
            )}

            {ticket.metadata?.predictedEstimate && !isResolved && (
              <div className="followup-estimate-row">
                <span className="followup-estimate-pill">
                  AI estimate: <strong>{ticket.metadata.predictedEstimate}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-sm followup-confirm-btn"
                  disabled={isSaving}
                  onClick={() =>
                    submitAnswerValue(ticket.metadata.predictedEstimate)
                  }
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>Confirm</span>
                </button>
              </div>
            )}

            {isResolved ? (
              <div className="followup-saved-answer">
                <span className="followup-answer-label">
                  {cookName}&apos;s clarification:
                </span>{' '}
                <span className="followup-answer-text">{ticket.answer}</span>
              </div>
            ) : (
              <form
                className="followup-answer-form"
                onSubmit={handleSubmitAnswer}
              >
                <input
                  type="text"
                  className="followup-answer-input"
                  value={drafts[ticket.id] || ''}
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [ticket.id]: e.target.value,
                    }))
                  }
                  placeholder="e.g., 2 tablespoons, 1 cup, a little..."
                  aria-label={`Answer for: ${ticket.question}`}
                  disabled={isSaving}
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm followup-save-btn"
                  disabled={isSaving || !(drafts[ticket.id] || '').trim()}
                >
                  {isSaving ? (
                    <Loader2
                      size={14}
                      className="spin-icon"
                      aria-hidden="true"
                    />
                  ) : (
                    <Send size={13} aria-hidden="true" />
                  )}
                  <span>{isSaving ? 'Saving...' : 'Save'}</span>
                </button>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Pagination Footer: ← Prev | 1 of N + Dots | Next → */}
      <div className="followup-pager" aria-label="Follow-up question navigation">
        <button
          type="button"
          className="btn btn-ghost btn-sm followup-nav-btn"
          disabled={safeIndex === 0}
          onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>Prev</span>
        </button>

        <div className="followup-pager-center">
          <span className="followup-counter">
            {safeIndex + 1} of {totalCount}
          </span>
          <div className="followup-dots" role="tablist" aria-label="Questions">
            {followUps.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={idx === safeIndex}
                aria-label={`Question ${idx + 1} of ${totalCount}${
                  item.resolved ? ' (answered)' : ''
                }`}
                className={`followup-dot ${
                  idx === safeIndex ? 'is-active' : ''
                } ${item.resolved ? 'is-done' : ''}`}
                onClick={() => setActiveIndex(idx)}
              />
            ))}
          </div>
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-sm followup-nav-btn"
          disabled={safeIndex >= totalCount - 1}
          onClick={() => setActiveIndex((i) => Math.min(totalCount - 1, i + 1))}
        >
          <span>Next</span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
