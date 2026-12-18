import { useEffect, useRef } from 'react';
import { AlertCircle, MessageSquare } from 'lucide-react';
import {
  detectVaguePhrases,
  splitTextWithVaguePhrases,
} from '../utils/vaguePhraseDetector.js';

const STATUS_META = {
  connecting: { label: 'Connecting', className: 'is-connecting' },
  connected: { label: 'Live', className: 'is-live' },
  recording: { label: 'Live', className: 'is-live' },
  disconnected: { label: 'Standby', className: 'is-disconnected' },
  error: { label: 'Error', className: 'is-error' },
};

export default function TranscriptPanel({
  cookName,
  isRecording,
  connectionStatus = 'disconnected',
  error = null,
  finalSegments = [],
  partialText = '',
}) {
  const scrollContainerRef = useRef(null);
  const displayCook = cookName.trim() || 'Dadi';
  const statusInfo = STATUS_META[connectionStatus] || STATUS_META.disconnected;
  const isLive =
    connectionStatus === 'recording' || connectionStatus === 'connected';
  const hasTranscript = finalSegments.length > 0 || Boolean(partialText);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [finalSegments.length, partialText]);

  return (
    <section
      className="card transcript-card"
      aria-labelledby="transcript-section-title"
    >
      <div className="card-header">
        <div className="card-title-group">
          <MessageSquare
            size={18}
            className="card-icon"
            aria-hidden="true"
          />
          <h2 id="transcript-section-title" className="card-title">
            Live Transcript
          </h2>
        </div>

        <span
          className={`transcript-status-pill ${statusInfo.className}`}
          aria-live="polite"
        >
          <span
            className={`dot ${isLive && isRecording ? 'is-pulsing' : ''}`}
            aria-hidden="true"
          />
          <span>{statusInfo.label}</span>
        </span>
      </div>

      {error && (
        <div className="inline-alert transcript-alert" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        className={`transcript-body ${hasTranscript ? 'has-content' : ''}`}
        aria-live="polite"
        aria-relevant="additions text"
      >
        {!hasTranscript ? (
          <p className="transcript-placeholder-line">
            {isLive
              ? `Listening for ${displayCook}'s instructions…`
              : connectionStatus === 'connecting'
                ? 'Connecting to live speech recognition…'
                : `${displayCook}'s spoken instructions will appear live here…`}
          </p>
        ) : (
          <div className="transcript-stream">
            {finalSegments.length > 0 && (
              <ol className="transcript-list" role="list">
                {finalSegments.map((segment) => {
                  const matches = detectVaguePhrases(segment.text);
                  const tokens = splitTextWithVaguePhrases(
                    segment.text,
                    matches
                  );

                  return (
                    <li key={segment.id} className="transcript-item">
                      <span className="transcript-time">
                        {segment.timestampFormatted}
                      </span>
                      <p className="transcript-text">
                        {tokens.map((token, tokenIndex) =>
                          token.type !== 'phrase' ? (
                            <span key={`${segment.id}-t-${tokenIndex}`}>
                              {token.text}
                            </span>
                          ) : (
                            <mark
                              key={`${segment.id}-p-${tokenIndex}`}
                              className="vague-phrase-mark"
                              title="Approximate cooking cue — visually estimated automatically"
                            >
                              {token.text}
                            </mark>
                          )
                        )}
                      </p>
                    </li>
                  );
                })}
              </ol>
            )}

            {partialText && (
              <div className="transcript-partial">
                <p className="transcript-partial-text">{partialText}…</p>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
