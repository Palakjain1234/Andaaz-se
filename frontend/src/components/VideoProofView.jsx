import { useEffect, useMemo, useRef, useState } from 'react';
import { Film, Pause, Play } from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';
import FollowUpQueuePanel from './FollowUpQueuePanel';

export default function VideoProofView({
  sessionId,
  apiBaseUrl,
  cookName = '',
  lang = 'english',
  videoUrl = null,
  recipe,
  observations = [],
  transcriptSegments = [],
  followUps = [],
  onFollowUpsChange,
  onRecipeChange,
  activeTimestampSec = null,
  onSelectTimestamp,
}) {
  const videoRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(activeTimestampSec || 0);
  const [durationSec, setDurationSec] = useState(0);

  const baseApi = (apiBaseUrl || '').replace(/\/$/, '');
  const isHindi = lang === 'hindi';
  const activeData =
    (isHindi ? recipe?.hindi : recipe?.english) ||
    recipe?.hindi ||
    recipe?.english;

  // Build unified list of extracted frames (observations first, fallback to step evidence_frames)
  const frames = useMemo(() => {
    const items = [];
    const seen = new Set();

    for (const obs of observations || []) {
      const obsFrames = obs.evidence_frames || [];
      if (obsFrames.length === 0) continue;

      // Pick before + after (or before + during) when available so users see the visual progression
      const beforeFrame = obsFrames.find((f) => f.role === 'before');
      const afterOrDuring =
        obsFrames.find((f) => f.role === 'after') ||
        obsFrames.find((f) => f.role === 'during_peak') ||
        obsFrames.find((f) => f.role === 'during');
      const chosen = [beforeFrame, afterOrDuring]
        .filter(Boolean)
        .filter((f, idx, arr) => arr.findIndex((x) => x.filename === f.filename) === idx);
      const listToUse = chosen.length > 0 ? chosen : [obsFrames[0]];

      for (const ef of listToUse) {
        if (!ef?.filename && !ef?.directUrl) continue;
        const key = ef.filename || ef.frame_id || ef.directUrl;
        if (seen.has(key)) continue;
        seen.add(key);
        const rawRole = String(ef.role || '').toLowerCase();
        const roleLabel =
          rawRole === 'before'
            ? 'Before'
            : rawRole === 'after'
              ? 'After'
              : rawRole === 'during' || rawRole === 'during_peak'
                ? 'During'
                : 'Stage';
        items.push({
          id: ef.frame_id || key,
          filename: ef.filename || key,
          url:
            ef.directUrl ||
            `${baseApi}/api/video-sessions/${encodeURIComponent(
              sessionId
            )}/frames/${encodeURIComponent(ef.filename)}`,
          timestampSec: Number(ef.timestamp ?? obs.timestamp_start ?? 0),
          timestampFormatted:
            ef.timestamp_formatted ||
            obs.timestamp_formatted ||
            formatTimestamp(ef.timestamp ?? obs.timestamp_start ?? 0),
          role: rawRole || 'during',
          roleLabel,
          label: obs.stage_label || obs.summary || 'Cooking moment',
          cue: obs.doneness_cue || obs.summary || '',
        });
      }
    }

    if (items.length === 0 && activeData?.steps) {
      for (const step of activeData.steps) {
        for (const ef of step.evidence_frames || []) {
          if (!ef?.filename || seen.has(ef.filename)) continue;
          seen.add(ef.filename);
          items.push({
            id: ef.frame_id || ef.filename,
            filename: ef.filename,
            url: `${baseApi}/api/video-sessions/${encodeURIComponent(
              sessionId
            )}/frames/${encodeURIComponent(ef.filename)}`,
            timestampSec: Number(ef.timestamp ?? step.timestamp_sec ?? 0),
            timestampFormatted:
              ef.timestamp_formatted ||
              step.timestamp_formatted ||
              formatTimestamp(ef.timestamp ?? step.timestamp_sec ?? 0),
            label: `Step ${step.step_number || ''}`,
          });
        }
      }
    }

    return items.slice(0, 14);
  }, [activeData, baseApi, observations, sessionId]);

  // Build detected ingredients timeline from observations
  const ingredientsTimeline = useMemo(() => {
    const rows = [];
    for (const obs of observations || []) {
      const names = (obs.ingredients || [])
        .map((ing) => (typeof ing === 'string' ? ing : ing?.name))
        .filter(Boolean);
      if (names.length === 0) continue;

      const qtyList = (obs.quantities || [])
        .map((q) => {
          if (typeof q === 'string') return q;
          return q?.approximate_estimate || q?.spoken || q?.value || q?.quantity || '';
        })
        .filter(Boolean);

      const tsSec = Number(obs.timestamp_start ?? 0);
      rows.push({
        id: obs.moment_id || obs.observation_id || `ing-tl-${tsSec}-${rows.length}`,
        timestampSec: tsSec,
        timestampFormatted: obs.timestamp_formatted || formatTimestamp(tsSec),
        label: names.join(', '),
        quantityText: qtyList.join(' · '),
      });
    }
    return rows;
  }, [observations]);

  // Build speaker quotes from steps (prefer English excerpts if available for translations)
  const speakerQuotes = useMemo(() => {
    const steps = recipe?.english?.steps || recipe?.hindi?.steps || [];
    const quotes = [];
    for (const step of steps) {
      const excerpts = step.original_speech_excerpts || [];
      if (excerpts.length === 0) continue;
      quotes.push({
        id: `q-${step.step_number}-${step.timestamp_formatted}`,
        title: step.stage_label || `Step ${step.step_number}`,
        timestampSec: Number(step.timestamp_sec ?? 0),
        timestampFormatted:
          step.timestamp_formatted || formatTimestamp(step.timestamp_sec ?? 0),
        originalText: excerpts.map((e) => e.text).filter(Boolean).join(' '),
        translationText: excerpts
          .map((e) => e.translation)
          .filter(Boolean)
          .join(' '),
      });
    }
    return quotes;
  }, [recipe]);

  // Seek HTML5 video whenever external timestamp target changes
  useEffect(() => {
    if (typeof activeTimestampSec !== 'number' || !Number.isFinite(activeTimestampSec)) {
      return;
    }
    setCurrentTimeSec(activeTimestampSec);
    if (videoRef.current) {
      videoRef.current.currentTime = activeTimestampSec;
    }
  }, [activeTimestampSec]);

  const handleJump = (sec) => {
    const safeSec = Number.isFinite(sec) ? sec : 0;
    setCurrentTimeSec(safeSec);
    onSelectTimestamp?.(safeSec);
    if (videoRef.current) {
      videoRef.current.currentTime = safeSec;
      videoRef.current.play?.().catch(() => {});
    }
  };

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play?.().catch(() => {});
    } else {
      videoRef.current.pause?.();
    }
  };

  // Pick closest frame to currentTimeSec when no live video blob is loaded
  const activeFrame = useMemo(() => {
    if (frames.length === 0) return null;
    return frames.reduce((best, item) => {
      if (!best) return item;
      return Math.abs(item.timestampSec - currentTimeSec) <
        Math.abs(best.timestampSec - currentTimeSec)
        ? item
        : best;
    }, null);
  }, [currentTimeSec, frames]);

  const progressPct =
    durationSec > 0 ? Math.min(100, Math.round((currentTimeSec / durationSec) * 100)) : 0;

  return (
    <div className="proof-grid">
      {/* LEFT COLUMN: Video & Extracted Frames */}
      <section className="proof-left-col" aria-label="Video and visual evidence">
        <div className="proof-player-card">
          <div className="proof-player-frame">
            {videoUrl ? (
              <video
                ref={videoRef}
                src={videoUrl}
                controls
                className="proof-video-el"
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration || 0)}
              />
            ) : activeFrame ? (
              <img
                src={activeFrame.url}
                alt={`${activeFrame.label} at ${activeFrame.timestampFormatted}`}
                className="proof-video-el"
              />
            ) : (
              <div className="proof-video-empty">
                <Film size={28} aria-hidden="true" />
                <span>Source video preview unavailable in sample mode</span>
              </div>
            )}
          </div>

          <div className="proof-player-bar">
            <button
              type="button"
              className="proof-play-btn"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause video' : 'Play video'}
            >
              {isPlaying ? (
                <Pause size={15} aria-hidden="true" />
              ) : (
                <Play size={15} aria-hidden="true" />
              )}
            </button>
            <span className="clean-ts-mono">
              {formatTimestamp(currentTimeSec)} /{' '}
              {durationSec > 0 ? formatTimestamp(durationSec) : '02:30'}
            </span>
            <div className="proof-scrubber-track">
              <div
                className="proof-scrubber-fill"
                style={{
                  width: `${
                    durationSec > 0
                      ? progressPct
                      : Math.min(100, Math.round((currentTimeSec / 150) * 100))
                  }%`,
                }}
              />
            </div>
          </div>
        </div>

        {frames.length > 0 && (
          <div className="proof-frames-block">
            <h2 className="proof-section-title">Extracted frames</h2>

            <div className="proof-frames-grid">
              {frames.map((frame) => {
                const isSelected = activeFrame?.id === frame.id;
                return (
                  <button
                    key={frame.id}
                    type="button"
                    className={`proof-frame-thumb ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => handleJump(frame.timestampSec)}
                  >
                    <img
                      src={frame.url}
                      alt={`${frame.label} at ${frame.timestampFormatted}`}
                      className="proof-frame-img"
                      loading="lazy"
                    />
                    <div className="proof-frame-meta">
                      <div className="proof-frame-top-row">
                        <span
                          className={`clean-ts-mono ${
                            isSelected ? 'is-accent' : 'is-muted'
                          }`}
                        >
                          {frame.timestampFormatted}
                        </span>
                        {frame.roleLabel && (
                          <span className={`proof-role-pill is-${frame.role || 'during'}`}>
                            {frame.roleLabel}
                          </span>
                        )}
                      </div>
                      <span className="proof-frame-label">{frame.label}</span>
                      {frame.cue && frame.cue !== frame.label && (
                        <span className="proof-frame-cue">{frame.cue}</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {ingredientsTimeline.length > 0 && (
          <div className="proof-ingredients-block">
            <h2 className="proof-section-title">Ingredients detected</h2>

            <div className="proof-hairline-list">
              {ingredientsTimeline.map((row) => {
                const isActive = Math.abs(row.timestampSec - currentTimeSec) <= 3;
                return (
                  <div
                    key={row.id}
                    className={`proof-ing-timeline-row ${isActive ? 'is-active' : ''}`}
                  >
                    <div className="proof-ing-timeline-left">
                      <button
                        type="button"
                        className={`proof-ts-link ${isActive ? 'is-active' : ''}`}
                        onClick={() => handleJump(row.timestampSec)}
                      >
                        {row.timestampFormatted}
                      </button>
                      <span className="proof-ing-timeline-names">{row.label}</span>
                    </div>
                    {row.quantityText && (
                      <span className="proof-ing-timeline-qty">{row.quantityText}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* RIGHT COLUMN: Clarifications & Transcript */}
      <aside className="proof-right-col" aria-label="Transcript and clarifications">
        {followUps.length > 0 && (
          <FollowUpQueuePanel
            sessionId={sessionId}
            apiBaseUrl={apiBaseUrl}
            cookName={cookName}
            followUps={followUps}
            onFollowUpsChange={onFollowUpsChange}
            onRecipeChange={onRecipeChange}
            onJumpToTimestamp={(item) => handleJump(item.timestamp_sec)}
          />
        )}

        <div className="proof-transcript-block">
          <h2 className="proof-section-title">Transcript</h2>
          <div className="proof-hairline-list proof-transcript-scroll">
            {transcriptSegments.length === 0 ? (
              <p className="clean-empty-note proof-empty-pad">
                No spoken transcript lines recorded for this session.
              </p>
            ) : (
              transcriptSegments.map((seg, idx) => {
                const segSec = Number(seg.timestampSeconds ?? seg.startTime ?? 0);
                const tsLabel = seg.timestampFormatted || formatTimestamp(segSec);
                const isActive = Math.abs(segSec - currentTimeSec) <= 3;

                return (
                  <div
                    key={seg.id || idx}
                    className={`proof-transcript-row ${isActive ? 'is-active' : ''}`}
                  >
                    <button
                      type="button"
                      className={`proof-ts-link ${isActive ? 'is-active' : ''}`}
                      onClick={() => handleJump(segSec)}
                    >
                      {tsLabel}
                    </button>
                    <div className="proof-transcript-copy">
                      <p className="proof-transcript-text">{seg.text}</p>
                      {seg.translation && (
                        <p className="proof-transcript-sub">{seg.translation}</p>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
