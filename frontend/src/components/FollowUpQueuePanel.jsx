import { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  HelpCircle,
  Loader2,
  Send,
} from 'lucide-react';

/**
 * Post-session interactive Follow-Up Q&A panel (restored from PR #1 / commit 4f3ab77).
 * Surfaces priority-ordered, 5-second deduplicated doubts from ClarificationQueue
 * ONLY after cooking ends, so Dadi is never interrupted while cooking.
 */
export default function FollowUpQueuePanel({
  sessionId,
  apiBaseUrl,
  cookName = 'Dadi',
  followUps = [],
  onFollowUpsChange,
  onRecipeChange,
}) {
  const [drafts, setDrafts] = useState({});
  const [submittingId, setSubmittingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  if (!Array.isArray(followUps) || followUps.length === 0) {
    return null;
  }

  const base = (apiBaseUrl || '').replace(/\/$/, '');
  const pendingCount = followUps.filter((t) => !t.resolved).length;
  const resolvedCount = followUps.length - pendingCount;

  const handleSubmitAnswer = async (e, ticket) => {
    e.preventDefault();
    const answer = (drafts[ticket.id] || '').trim();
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
        throw new Error(data?.error || `Could not save answer (HTTP ${res.status})`);
      }

      if (Array.isArray(data.allFollowUps) && onFollowUpsChange) {
        onFollowUpsChange(data.allFollowUps);
      } else if (data.ticket && onFollowUpsChange) {
        onFollowUpsChange(
          followUps.map((item) => (item.id === ticket.id ? data.ticket : item))
        );
      }
      if (data.recipe && onRecipeChange) {
        onRecipeChange(data.recipe);
      }

      setDrafts((prev) => {
        const next = { ...prev };
        delete next[ticket.id];
        return next;
      });
    } catch (err) {
      setErrorMsg(err?.message || 'Could not save clarification answer.');
    } finally {
      setSubmittingId(null);
    }
  };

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
              Clarify approximate amounts or low-confidence steps after cooking.
              Original speech stays preserved.
            </p>
          </div>
        </div>
        <span
          className={`status-pill ${
            pendingCount === 0 ? 'status-pill-mint' : 'status-pill-blush'
          }`}
        >
          {pendingCount === 0
            ? `All ${resolvedCount} clarified`
            : `${pendingCount} pending`}
        </span>
      </div>

      {errorMsg && (
        <div className="inline-alert" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      <ul className="followup-list">
        {followUps.map((ticket) => {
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
            <li
              key={ticket.id}
              className={`followup-item ${isResolved ? 'is-resolved' : ''}`}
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

                  {isResolved ? (
                    <div className="followup-saved-answer">
                      <span className="followup-answer-label">
                        {cookName}&apos;s clarification:
                      </span>{' '}
                      <span className="followup-answer-text">
                        {ticket.answer}
                      </span>
                    </div>
                  ) : (
                    <form
                      className="followup-answer-form"
                      onSubmit={(e) => handleSubmitAnswer(e, ticket)}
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
                        placeholder="e.g., 2 tablespoons, 1 small katori, 5 minutes..."
                        aria-label={`Answer for: ${ticket.question}`}
                        disabled={isSaving}
                      />
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm followup-save-btn"
                        disabled={isSaving || !(drafts[ticket.id] || '').trim()}
                      >
                        {isSaving ? (
                          <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                        ) : (
                          <Send size={13} aria-hidden="true" />
                        )}
                        <span>{isSaving ? 'Saving...' : 'Save'}</span>
                      </button>
                    </form>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
