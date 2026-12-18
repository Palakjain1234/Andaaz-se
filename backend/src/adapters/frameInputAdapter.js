import { VisualAnalysisError } from '../services/visualAnalysisService.js';

const DATA_URL_PATTERN = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i;

function decodeBase64(base64String) {
  const compact = base64String.replace(/\s+/g, '');
  if (!compact) {
    throw new VisualAnalysisError(
      'EMPTY_IMAGE_DATA',
      'Image base64 payload is empty.'
    );
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.byteLength === 0) {
    throw new VisualAnalysisError(
      'INVALID_IMAGE_BASE64',
      'Image base64 payload could not be decoded.'
    );
  }
  return new Uint8Array(buffer);
}

function extractContext(payload) {
  const rawContext =
    payload.context && typeof payload.context === 'object'
      ? payload.context
      : payload;

  const spokenText =
    rawContext.spokenText ?? rawContext.transcriptText ?? rawContext.text;
  const gesture = rawContext.gesture ?? rawContext.detectedGesture;
  const stageNote = rawContext.stageNote ?? rawContext.description;
  const rawTimestamp = rawContext.timestampSeconds;
  const timestampSeconds =
    typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)
      ? rawTimestamp
      : undefined;

  return {
    ...(typeof rawContext.recipeName === 'string' && rawContext.recipeName.trim()
      ? { recipeName: rawContext.recipeName.trim() }
      : {}),
    ...(typeof spokenText === 'string' && spokenText.trim()
      ? { spokenText: spokenText.trim() }
      : {}),
    ...(typeof gesture === 'string' && gesture.trim()
      ? { gesture: gesture.trim() }
      : {}),
    ...(typeof stageNote === 'string' && stageNote.trim()
      ? { stageNote: stageNote.trim() }
      : {}),
    ...(timestampSeconds !== undefined ? { timestampSeconds } : {}),
  };
}

/**
 * Swappable input adapter ("Head").
 * Normalizes evolving client payloads (dataUrl, base64, or binary buffer)
 * into the stable `{ imageBytes, mimeType, context }` contract expected by the core service.
 */
export function parseFrameInput(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new VisualAnalysisError(
      'INVALID_PAYLOAD',
      'Request body must be a JSON object containing an image.'
    );
  }

  const context = extractContext(payload);

  if (payload.buffer instanceof Uint8Array) {
    return {
      imageBytes: payload.buffer,
      mimeType: payload.mimeType || 'image/jpeg',
      context,
    };
  }

  const dataUrlCandidate =
    payload.dataUrl ??
    payload.imageDataUrl ??
    (typeof payload.image === 'string' && payload.image.startsWith('data:')
      ? payload.image
      : null);

  if (typeof dataUrlCandidate === 'string') {
    const match = dataUrlCandidate.trim().match(DATA_URL_PATTERN);
    if (!match) {
      throw new VisualAnalysisError(
        'INVALID_DATA_URL',
        'Image dataUrl must use the format data:<mimeType>;base64,<data>.'
      );
    }
    return {
      imageBytes: decodeBase64(match[2]),
      mimeType: match[1].toLowerCase(),
      context,
    };
  }

  const rawBase64 =
    payload.imageBase64 ??
    (typeof payload.image === 'string' ? payload.image : null);

  if (typeof rawBase64 === 'string') {
    return {
      imageBytes: decodeBase64(rawBase64),
      mimeType: payload.mimeType || 'image/jpeg',
      context,
    };
  }

  throw new VisualAnalysisError(
    'MISSING_IMAGE',
    'No supported image field found. Provide dataUrl, imageDataUrl, or imageBase64.'
  );
}
