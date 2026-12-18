import { useEffect, useRef } from 'react';
import { AlertCircle, MessageSquareQuote } from 'lucide-react';
import {
  detectVaguePhrases,
  splitTextWithVaguePhrases,
} from '../utils/vaguePhraseDetector.js';

const STATUS_META = {
  connecting: { label: 'Connecting', className: 'is-connecting' },
  connected: { label: 'Connected', className: 'is-connected' },
  recording: { label: 'Recording', className: 'is-recording' },
  disconnected: { label: 'Disconnected', className: 'is-disconnected' },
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
          <MessageSquareQuote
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
            className={`dot ${
              connectionStatus === 'recording' ||
              (connectionStatus === 'connected' && isRecording)
                ? 'is-pulsing'
                : ''
            }`}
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
          <div className="transcript-placeholder">
            <p className="transcript-placeholder-main">
              {isLive
                ? `Listening for ${displayCook}'s instructions…`
                : connectionStatus === 'connecting'
                  ? 'Connecting to live speech recognition…'
                  : `${displayCook}'s instructions will appear here once speech recognition is connected.`}
            </p>
            <p className="transcript-placeholder-sub">
              {isLive
                ? 'Speak naturally in Hindi (hi-IN). Live partial text and finalized sentences will appear here.'
                : 'Start recording to stream microphone audio to Amazon Transcribe Streaming (hi-IN).'}
            </p>
          </div>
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
                      <div className="transcript-item-content">
                        <p className="transcript-text">
                          {tokens.map((token, tokenIndex) => {
                            if (token.type !== 'phrase') {
                              return (
                                <span key={`${segment.id}-t-${tokenIndex}`}>
                                  {token.text}
                                </span>
                              );
                            }

                            return (
                              <mark
                                key={`${segment.id}-p-${tokenIndex}`}
                                className="vague-phrase-mark"
                                title="Approximate cooking cue — tracked automatically with visual evidence"
                              >
                                {token.text}
                              </mark>
                            );
                          })}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {partialText && (
              <div className="transcript-partial">
                <span className="transcript-partial-tag">Live</span>
                <p className="transcript-partial-text" lang="hi">
                  {partialText}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
