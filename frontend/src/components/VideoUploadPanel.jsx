import { useId, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  FileVideo,
  Loader2,
  Video,
  X,
} from 'lucide-react';
import { formatTimestamp } from '../utils/formatTime.js';

const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
const ACCEPTED_TYPES =
  'video/mp4,video/webm,video/quicktime,video/x-matroska,video/x-m4v,video/x-msvideo,.mp4,.webm,.mov,.mkv,.m4v,.avi';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export default function VideoUploadPanel({
  sessionId,
  apiBaseUrl,
  recipeName,
  onRecipeNameChange,
  cookName,
  onUploadStarted,
  onPhaseChange,
  onUploadComplete,
  onVideoUrlChange,
  onSwitchToLive,
  transcriptSegments = [],
}) {
  const headingId = useId();
  const dishInputId = useId();
  const fileInputId = useId();
  const hintId = useId();
  const errorId = useId();
  const fileInputRef = useRef(null);

  const [selectedFile, setSelectedFile] = useState(null);
  const [languageCode, setLanguageCode] = useState('hi-IN');
  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState('idle'); // 'idle' | 'uploading' | 'transcribing' | 'done' | 'error'
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);

  const updatePhase = (next) => {
    setPhase(next);
    onPhaseChange?.(next);
  };

  const applyFile = (file) => {
    setErrorMsg(null);
    updatePhase('idle');
    setProgress(0);
    setStatusMessage('');

    if (!file) return;
    if (file.size === 0) {
      setErrorMsg('The selected file is empty. Choose a valid cooking video.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMsg(
        `File is too large (${formatBytes(file.size)}). Maximum allowed size is 150 MB.`
      );
      return;
    }

    setSelectedFile(file);
    onVideoUrlChange?.(URL.createObjectURL(file));
  };

  const handleClearFile = (e) => {
    e.stopPropagation();
    setSelectedFile(null);
    onVideoUrlChange?.(null);
    setErrorMsg(null);
    updatePhase('idle');
    setProgress(0);
    setStatusMessage('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isBusy) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) applyFile(file);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('Choose a cooking video file before generating the recipe.');
      fileInputRef.current?.focus();
      return;
    }

    const base = (apiBaseUrl || '').replace(/\/$/, '');
    const url = `${base}/api/video-sessions/${encodeURIComponent(sessionId)}/upload`;

    setErrorMsg(null);
    updatePhase('uploading');
    setProgress(0);
    setStatusMessage(`Uploading ${selectedFile.name}...`);
    onUploadStarted?.();

    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', selectedFile.type || 'video/mp4');
    xhr.setRequestHeader('x-mime-type', selectedFile.type || 'video/mp4');
    xhr.setRequestHeader('x-file-name', selectedFile.name);
    xhr.setRequestHeader('x-language-code', languageCode);
    if (recipeName?.trim()) xhr.setRequestHeader('x-recipe-name', recipeName.trim());
    if (cookName?.trim()) xhr.setRequestHeader('x-cook-name', cookName.trim());

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        setProgress(pct);
        if (pct >= 100) {
          updatePhase('transcribing');
          setStatusMessage('Transcribing speech and analyzing frames...');
        }
      }
    };

    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        updatePhase('error');
        setErrorMsg(data.error || `Upload failed (HTTP ${xhr.status}).`);
        setStatusMessage('');
        return;
      }

      updatePhase('done');
      setProgress(100);
      setStatusMessage('Video uploaded. Writing recipe...');
      onUploadComplete?.(data);
    };

    xhr.onerror = () => {
      updatePhase('error');
      setErrorMsg('Network error while uploading video. Check that the backend is running.');
      setStatusMessage('');
    };

    xhr.send(selectedFile);
  };

  const isBusy = phase === 'uploading' || phase === 'transcribing';
  const showProgress = isBusy || phase === 'done';
  const activeStep =
    phase === 'uploading'
      ? 0
      : phase === 'transcribing'
        ? transcriptSegments.length > 0
          ? 2
          : 1
        : phase === 'done'
          ? 3
          : -1;

  const progressPercent =
    phase === 'uploading'
      ? Math.max(8, Math.round(progress * 0.35))
      : phase === 'transcribing'
        ? transcriptSegments.length > 0
          ? 68
          : 45
        : phase === 'done'
          ? 92
          : 0;

  return (
    <section className="upload-workspace" aria-labelledby={headingId}>
      <div className="upload-hero-copy">
        <h1 id={headingId} className="upload-hero-title">
          Turn any cooking video into a written recipe
        </h1>
        <p className="upload-hero-subtitle">
          Upload a clip in Hindi or English. Get clean measurements, steps, and video timestamps.
        </p>
      </div>

      <form className="clean-upload-form" onSubmit={handleSubmit} noValidate>
        <div className="clean-field-group">
          <div className="clean-field-label-row">
            <label htmlFor={dishInputId} className="clean-field-label">
              Dish name <span className="clean-field-opt">(optional)</span>
            </label>
            <div className="segmented-pill is-compact" role="group" aria-label="Spoken language">
              <button
                type="button"
                className={`segmented-item ${languageCode === 'hi-IN' ? 'is-active' : ''}`}
                aria-pressed={languageCode === 'hi-IN'}
                disabled={isBusy}
                onClick={() => setLanguageCode('hi-IN')}
              >
                हिन्दी
              </button>
              <button
                type="button"
                className={`segmented-item ${languageCode === 'en-IN' ? 'is-active' : ''}`}
                aria-pressed={languageCode === 'en-IN'}
                disabled={isBusy}
                onClick={() => setLanguageCode('en-IN')}
              >
                English
              </button>
            </div>
          </div>
          <input
            id={dishInputId}
            type="text"
            className="clean-text-input"
            value={recipeName}
            onChange={(e) => onRecipeNameChange?.(e.target.value)}
            placeholder="e.g. Aloo Gobhi Masala"
            disabled={isBusy}
          />
        </div>

        <div>
          <input
            ref={fileInputRef}
            id={fileInputId}
            name="videoFile"
            type="file"
            accept={ACCEPTED_TYPES}
            className="visually-hidden"
            aria-describedby={errorMsg ? `${hintId} ${errorId}` : hintId}
            aria-invalid={errorMsg ? 'true' : undefined}
            disabled={isBusy}
            onChange={(e) => applyFile(e.target.files?.[0] || null)}
          />

          <label
            htmlFor={fileInputId}
            className={`clean-dropzone ${isDragging ? 'is-dragging' : ''} ${selectedFile ? 'has-file' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isBusy) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <span className="clean-dropzone-icon" aria-hidden="true">
              {selectedFile ? <FileVideo size={26} /> : <Video size={26} />}
            </span>

            <span className="clean-dropzone-title">
              {selectedFile ? selectedFile.name : 'Drop a cooking video here, or browse'}
            </span>

            <span id={hintId} className="clean-dropzone-hint">
              {selectedFile
                ? `${formatBytes(selectedFile.size)} · Ready to extract recipe`
                : 'MP4, MOV, or WebM · Up to 150 MB'}
            </span>

            {selectedFile && !isBusy && (
              <button
                type="button"
                className="clean-clear-file"
                onClick={handleClearFile}
              >
                <X size={13} aria-hidden="true" />
                <span>Remove</span>
              </button>
            )}
          </label>
        </div>

        {errorMsg && (
          <div id={errorId} className="clean-alert" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="clean-cta-stack">
          <button
            type="submit"
            className="btn-clean-primary"
            disabled={isBusy}
          >
            {isBusy ? (
              <>
                <Loader2 size={16} className="spin-icon" aria-hidden="true" />
                <span>
                  {phase === 'uploading'
                    ? `Uploading (${progress}%)...`
                    : 'Processing video...'}
                </span>
              </>
            ) : (
              <span>Generate Recipe</span>
            )}
          </button>

          {onSwitchToLive && !isBusy && (
            <button
              type="button"
              className="btn-text-link"
              onClick={onSwitchToLive}
            >
              or record live
            </button>
          )}
        </div>
      </form>

      {showProgress && (
        <section className="clean-progress-section" aria-label="Recipe processing status">
          <div className="clean-progress-head">
            <span className="clean-progress-status">
              {phase === 'uploading'
                ? 'Uploading video'
                : phase === 'transcribing'
                  ? transcriptSegments.length > 0
                    ? 'Analyzing frames'
                    : 'Transcribing speech'
                  : 'Writing recipe'}
            </span>
            <span className="clean-progress-pct">{progressPercent}%</span>
          </div>

          <div className="clean-progress-track">
            <div
              className="clean-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <div className="clean-steps-grid">
            {['1. Uploading', '2. Transcribing', '3. Analyzing frames', '4. Writing recipe'].map(
              (label, idx) => (
                <span
                  key={label}
                  className={`clean-step-label ${
                    idx === activeStep
                      ? 'is-active'
                      : idx < activeStep
                        ? 'is-done'
                        : ''
                  }`}
                >
                  {label}
                </span>
              )
            )}
          </div>

          <div className="clean-accordion">
            <button
              type="button"
              className="clean-accordion-btn"
              aria-expanded={transcriptOpen}
              onClick={() => setTranscriptOpen((prev) => !prev)}
            >
              <span>Timestamped transcript</span>
              <span className="clean-accordion-meta">
                <span>
                  {transcriptSegments.length} {transcriptSegments.length === 1 ? 'line' : 'lines'}
                </span>
                {transcriptOpen ? (
                  <ChevronUp size={16} aria-hidden="true" />
                ) : (
                  <ChevronDown size={16} aria-hidden="true" />
                )}
              </span>
            </button>

            {transcriptOpen && (
              <div className="clean-accordion-body">
                {transcriptSegments.length === 0 ? (
                  <p className="clean-empty-note">Waiting for spoken audio segments...</p>
                ) : (
                  transcriptSegments.map((seg, i) => (
                    <div key={seg.id || i} className="clean-transcript-line">
                      <span className="clean-ts-mono">
                        {seg.timestampFormatted ||
                          formatTimestamp(seg.timestampSeconds ?? seg.startTime ?? 0)}
                      </span>
                      <p className="clean-line-text">“{seg.text}”</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <p className="visually-hidden" role="status" aria-live="polite">
            {statusMessage}
          </p>
        </section>
      )}
    </section>
  );
}
