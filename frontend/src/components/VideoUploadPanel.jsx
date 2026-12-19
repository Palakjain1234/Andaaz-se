import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileVideo,
  Loader2,
  Upload,
  X,
} from 'lucide-react';

const MAX_UPLOAD_BYTES = 150 * 1024 * 1024; // Matches backend 150mb limit
const ACCEPTED_TYPES = 'video/mp4,video/webm,video/quicktime,video/x-matroska,video/x-m4v,video/x-msvideo,.mp4,.webm,.mov,.mkv,.m4v,.avi';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/**
 * Pre-recorded video upload form wired to POST /api/video-sessions/:sessionId/upload.
 * Uses native <input type="file">, <progress>, and polite status announcements.
 */
export default function VideoUploadPanel({
  sessionId,
  apiBaseUrl,
  recipeName,
  cookName,
  onUploadStarted,
  onPhaseChange,
  onUploadComplete,
}) {
  const headingId = useId();
  const fileInputId = useId();
  const hintId = useId();
  const errorId = useId();
  const fileInputRef = useRef(null);

  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [languageCode, setLanguageCode] = useState('hi-IN'); // 'hi-IN' | 'en-IN'
  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState('idle'); // 'idle' | 'uploading' | 'transcribing' | 'done' | 'error'
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState(null);
  const [transcriptionNote, setTranscriptionNote] = useState(null);

  const updatePhase = (next) => {
    setPhase(next);
    onPhaseChange?.(next);
  };

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const applyFile = (file) => {
    setErrorMsg(null);
    setTranscriptionNote(null);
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

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const handleClearFile = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(null);
    setPreviewUrl(null);
    setErrorMsg(null);
    setTranscriptionNote(null);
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
    const file = e.dataTransfer?.files?.[0];
    if (file) applyFile(file);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('Please choose a cooking video file before uploading.');
      fileInputRef.current?.focus();
      return;
    }

    const base = (apiBaseUrl || '').replace(/\/$/, '');
    const url = `${base}/api/video-sessions/${encodeURIComponent(sessionId)}/upload`;

    setErrorMsg(null);
    setTranscriptionNote(null);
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
          setStatusMessage('Extracting audio & transcribing speech...');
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
      const txStatus = data?.transcription?.status;
      if (txStatus === 'failed') {
        setTranscriptionNote(
          data?.transcription?.error?.message ||
            'Audio transcription was skipped; continuing with visual frame analysis.'
        );
      } else if (txStatus === 'no_audio') {
        setTranscriptionNote(
          'No audio track detected in this video; continuing with visual frame analysis.'
        );
      } else if (txStatus === 'completed') {
        setTranscriptionNote(
          `Transcribed ${data.transcription.segment_count} spoken segment(s).`
        );
      }

      setStatusMessage('Video uploaded. Generating bilingual recipe above...');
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
  const pillLabel =
    phase === 'uploading'
      ? `Uploading ${progress}%`
      : phase === 'transcribing'
        ? 'Transcribing...'
        : phase === 'done'
          ? 'Uploaded'
          : selectedFile
            ? 'Video Ready'
            : 'Ready';

  return (
    <section className="card camera-card upload-card" aria-labelledby={headingId}>
      <div className="card-header">
        <div className="card-title-group">
          <Upload size={18} className="card-icon" aria-hidden="true" />
          <h2 id={headingId} className="card-title">
            Upload Cooking Video
          </h2>
        </div>

        <span
          className={`status-pill ${
            phase === 'transcribing' || phase === 'uploading'
              ? 'is-blush-live'
              : phase === 'done' || selectedFile
                ? 'is-mint'
                : 'is-neutral'
          }`}
        >
          <span
            className={`dot ${
              phase === 'transcribing' || phase === 'uploading' ? 'is-pulsing' : ''
            }`}
            aria-hidden="true"
          />
          <span>{pillLabel}</span>
        </span>
      </div>

      <form
        className="upload-form"
        aria-labelledby={headingId}
        onSubmit={handleSubmit}
        noValidate
      >
        <div className="upload-lang-row" role="group" aria-label="Spoken language in video">
          <span className="upload-lang-label">Video speech:</span>
          <div className="upload-lang-pills">
            <button
              type="button"
              className={`btn btn-sm ${languageCode === 'hi-IN' ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={languageCode === 'hi-IN'}
              disabled={isBusy}
              onClick={() => setLanguageCode('hi-IN')}
            >
              हिन्दी / Hinglish
            </button>
            <button
              type="button"
              className={`btn btn-sm ${languageCode === 'en-IN' ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={languageCode === 'en-IN'}
              disabled={isBusy}
              onClick={() => setLanguageCode('en-IN')}
            >
              English
            </button>
          </div>
        </div>

        <div className="upload-field">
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
            className={`upload-dropzone ${isDragging ? 'is-dragging' : ''} ${
              selectedFile ? 'has-file' : ''
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isBusy) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <div className="upload-icon-ring" aria-hidden="true">
              {selectedFile ? <FileVideo size={26} /> : <Upload size={26} />}
            </div>
            <span className="upload-dropzone-title">
              {selectedFile
                ? selectedFile.name
                : 'Choose a cooking video or drag it here'}
            </span>
            <span id={hintId} className="upload-dropzone-hint">
              {selectedFile
                ? `${formatBytes(selectedFile.size)} · Click to choose a different file`
                : 'MP4, WebM, MOV, MKV, or AVI up to 150 MB'}
            </span>
          </label>
        </div>

        {previewUrl && (
          <div className="upload-preview-wrap">
            <video
              controls
              src={previewUrl}
              className="upload-preview-video"
              aria-label="Preview of selected cooking video"
            />
            {!isBusy && (
              <button
                type="button"
                className="btn-upload-clear"
                onClick={handleClearFile}
              >
                <X size={15} aria-hidden="true" />
                <span>Remove video</span>
              </button>
            )}
          </div>
        )}

        {isBusy && (
          <div className="upload-progress-block">
            <label htmlFor={`${fileInputId}-progress`} className="upload-progress-label">
              {phase === 'uploading' ? `Uploading… ${progress}%` : 'Processing audio & frames…'}
            </label>
            <progress
              id={`${fileInputId}-progress`}
              className="upload-progress-bar"
              max={100}
              value={phase === 'uploading' ? progress : undefined}
            />
          </div>
        )}

        {errorMsg && (
          <div id={errorId} className="inline-alert" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {transcriptionNote && (
          <div className="upload-note" role="status" aria-live="polite">
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>{transcriptionNote}</span>
          </div>
        )}

        <div className="upload-actions">
          <button
            type="submit"
            className="btn-hero-pill"
            disabled={isBusy || !selectedFile}
          >
            {isBusy ? (
              <>
                <Loader2 size={18} className="spin-icon" aria-hidden="true" />
                <span>
                  {phase === 'uploading'
                    ? `Uploading ${progress}%…`
                    : 'Transcribing & Analyzing…'}
                </span>
              </>
            ) : (
              <>
                <Upload size={18} aria-hidden="true" />
                <span>Upload &amp; Generate Recipe</span>
              </>
            )}
          </button>
          <p className="visually-hidden" role="status" aria-live="polite">
            {statusMessage}
          </p>
        </div>
      </form>
    </section>
  );
}
