import { useState } from 'react';
import { Loader2 } from 'lucide-react';

/**
 * Compact Needs Confirmation card matching Stitch VideoAndTranscriptProof.html.
 * Submitting an item confirms either the typed override or the AI estimate via backend API.
 */
export default function FollowUpQueuePanel({
  sessionId,
  apiBaseUrl,
  followUps = [],
  onFollowUpsChange,
  onRecipeChange,
  onJumpToTimestamp,
}) {
  const [drafts, setDrafts] = useState({});
  const [submittingId, setSubmittingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  if (!Array.isArray(followUps) || followUps.length === 0) {
    return null;
  }

  const base = (apiBaseUrl || '').replace(/\/$/, '');
  const pendingCount = followUps.filter((t) => !t.resolved).length;

  const submitAnswer = async (ticket, rawAnswer) => {
    const answer = String(rawAnswer || '').trim();
    if (!answer) return;

    // Preview mode (no backend session) resolves locally
    if (String(ticket.id || '').startsWith('fu-preview-')) {
      const nextList = followUps.map((item) =>
        item.id === ticket.id ? { ...item, resolved: true, answer } : item
      );
      onFollowUpsChange?.(nextList);
      return;
    }

    if (!sessionId || !base) return;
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
    } catch (err) {
      setErrorMsg(err?.message || 'Could not save confirmation.');
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <article className="stitch-confirm-card" aria-labelledby="confirm-card-heading">
      <header className="stitch-confirm-header">
        <h2 id="confirm-card-heading" className="stitch-confirm-title">
          Needs confirmation
        </h2>
        <span className="stitch-confirm-count">
          {pendingCount === 0
            ? 'All confirmed'
            : `${pendingCount} estimated ${pendingCount === 1 ? 'amount' : 'amounts'}`}
        </span>
      </header>

      {errorMsg && (
        <div className="clean-alert" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      {followUps.map((ticket) => {
        const isResolved = Boolean(ticket.resolved);
        const isSaving = submittingId === ticket.id;
        const estimate = ticket.metadata?.predictedEstimate || '';
        const spokenText = ticket.metadata?.spokenText || '';
        const translationText = ticket.metadata?.translationText || '';
        const draftVal = drafts[ticket.id] || '';
        const placeholderText = estimate
          ? `e.g. ${estimate.replace(/^~/, '').split('–')[0]}`
          : 'e.g. 2 tbsp';

        return (
          <div key={ticket.id} className="stitch-confirm-row">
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
        );
      })}
    </article>
  );
}
