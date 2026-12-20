import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';

/**
 * One-at-a-time auto-advancing Needs Confirmation carousel with frame thumbnail,
 * AI estimate, live Hindi/English recipe update, and "1 / N" Prev/Next pagination.
 */
export default function FollowUpQueuePanel({
  sessionId,
  apiBaseUrl,
  followUps = [],
  onFollowUpsChange,
  onRecipeChange,
  onJumpToTimestamp,
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [drafts, setDrafts] = useState({});
  const [submittingId, setSubmittingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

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

  const advanceToNext = (nextList) => {
    const nextAfter = nextList.findIndex(
      (item, idx) => idx > safeIndex && !item.resolved
    );
    if (nextAfter >= 0) {
      setActiveIndex(nextAfter);
      return;
    }
    const anyPending = nextList.findIndex((item) => !item.resolved);
    if (anyPending >= 0) {
      setActiveIndex(anyPending);
    } else if (safeIndex < nextList.length - 1) {
      setActiveIndex(safeIndex + 1);
    }
  };

  const submitAnswer = async (targetTicket, rawAnswer) => {
    const answer = String(rawAnswer || '').trim();
    if (!answer) return;

    // Preview mode (no backend session) resolves locally
    if (String(targetTicket.id || '').startsWith('fu-preview-')) {
      const nextList = followUps.map((item) =>
        item.id === targetTicket.id ? { ...item, resolved: true, answer } : item
      );
      onFollowUpsChange?.(nextList);
      advanceToNext(nextList);
      return;
    }

    if (!sessionId || !base) return;
    setSubmittingId(targetTicket.id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `${base}/api/video-sessions/${encodeURIComponent(
          sessionId
        )}/follow-ups/${encodeURIComponent(targetTicket.id)}/answer`,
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
              item.id === targetTicket.id ? data.ticket : item
            )
          : followUps;

      onFollowUpsChange?.(nextList);
      if (data.recipe && onRecipeChange) {
        onRecipeChange(data.recipe);
      }

      setDrafts((prev) => {
        const next = { ...prev };
        delete next[targetTicket.id];
        return next;
      });

      advanceToNext(nextList);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not save confirmation.');
    } finally {
      setSubmittingId(null);
    }
  };

  const isResolved = Boolean(ticket.resolved);
  const isSaving = submittingId === ticket.id;
  const estimate = ticket.metadata?.predictedEstimate || '';
  const spokenText = ticket.metadata?.spokenText || '';
  const translationText = ticket.metadata?.translationText || '';
  const draftVal = drafts[ticket.id] || '';
  const placeholderText = estimate
    ? `e.g. ${estimate.replace(/^~/, '').split('–')[0]}`
    : 'e.g. 2 tbsp';
  const imgSrc =
    ticket.imageRef && base && sessionId
      ? ticket.imageRef.startsWith('data:') ||
        ticket.imageRef.startsWith('http') ||
        ticket.imageRef.startsWith('/')
        ? ticket.imageRef
        : `${base}/api/video-sessions/${encodeURIComponent(
            sessionId
          )}/frames/${encodeURIComponent(ticket.imageRef)}`
      : null;

  return (
    <article className="stitch-confirm-card" aria-labelledby="confirm-card-heading">
      <header className="stitch-confirm-header">
        <h2 id="confirm-card-heading" className="stitch-confirm-title">
          Needs confirmation
        </h2>
        <span className="stitch-confirm-count">
          {pendingCount === 0
            ? 'All confirmed ✓'
            : `${pendingCount} estimated ${pendingCount === 1 ? 'amount' : 'amounts'}`}
        </span>
      </header>

      {errorMsg && (
        <div className="clean-alert" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Single Active Question Card (auto-advances to next on Confirm) */}
      <div key={ticket.id} className="stitch-confirm-row followup-slide-card">
        <div className="stitch-confirm-layout">
          {imgSrc && (
            <button
              type="button"
              className="stitch-confirm-thumb-btn"
              title="Jump to this moment in video"
              onClick={() =>
                onJumpToTimestamp?.({
                  timestamp_sec: ticket.timestampSeconds,
                  timestamp_formatted: ticket.timestampFormatted,
                })
              }
            >
              <img
                src={imgSrc}
                alt={`Cooking frame at ${ticket.timestampFormatted || '00:00'}`}
                className="stitch-confirm-thumb"
                loading="lazy"
              />
            </button>
          )}

          <div className="stitch-confirm-main">
            <div className="stitch-confirm-top">
              <p className="stitch-confirm-quote">
                {spokenText ? `“${spokenText}”` : ticket.question}{' '}
                {translationText && (
                  <span className="stitch-confirm-trans">(“{translationText}”)</span>
                )}
              </p>
              {ticket.timestampFormatted && (
                <button
                  type="button"
                  className="stitch-confirm-ts"
                  onClick={() =>
                    onJumpToTimestamp?.({
                      timestamp_sec: ticket.timestampSeconds,
                      timestamp_formatted: ticket.timestampFormatted,
                    })
                  }
                >
                  {ticket.timestampFormatted}
                </button>
              )}
            </div>

            <div className="stitch-confirm-bottom">
              <span className="stitch-confirm-est">
                {isResolved ? (
                  <>
                    Confirmed: <strong>{ticket.answer}</strong>
                  </>
                ) : estimate ? (
                  <>
                    Estimate: <strong>{estimate}</strong>
                  </>
                ) : (
                  'Enter amount'
                )}
              </span>

              <div className="stitch-confirm-actions">
                {!isResolved && (
                  <input
                    type="text"
                    className="stitch-confirm-input"
                    value={draftVal}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [ticket.id]: e.target.value,
                      }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        submitAnswer(ticket, draftVal.trim() || estimate);
                      }
                    }}
                    placeholder={placeholderText}
                    aria-label={`Override quantity for ${spokenText || ticket.question}`}
                    disabled={isSaving}
                  />
                )}
                <button
                  type="button"
                  className="stitch-confirm-btn"
                  disabled={isResolved || isSaving || (!draftVal.trim() && !estimate)}
                  onClick={() => submitAnswer(ticket, draftVal.trim() || estimate)}
                >
                  {isSaving ? (
                    <Loader2 size={13} className="spin-icon" aria-hidden="true" />
                  ) : isResolved ? (
                    'Confirmed'
                  ) : (
                    'Confirm'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Pagination Bar: ← Previous | 1 / N + Progress Dots | Next → */}
      <div className="followup-pager" aria-label="Confirmation navigation">
        <button
          type="button"
          className="btn btn-ghost btn-sm followup-nav-btn"
          disabled={safeIndex === 0}
          onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>Previous</span>
        </button>

        <div className="followup-pager-center">
          <span className="followup-counter">
            {safeIndex + 1} / {totalCount}
          </span>
          <div className="followup-dots" role="tablist" aria-label="Estimated items">
            {followUps.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={idx === safeIndex}
                aria-label={`Item ${idx + 1} of ${totalCount}${
                  item.resolved ? ' (confirmed)' : ''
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
    </article>
  );
}
