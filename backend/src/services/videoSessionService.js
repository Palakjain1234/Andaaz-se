import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config/env.js';
import { createVideoStorageAdapter } from '../adapters/videoStorageAdapter.js';
import {
  applyFollowUpAnswerToRecipe,
  ClarificationQueue,
  extractTicketsFromAutonomousSession,
} from './clarificationQueue.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_DATA_ROOT = path.resolve(__dirname, '../../.local-data');
const DEFAULT_TMP_ROOT = path.join(DEFAULT_DATA_ROOT, 'tmp');
const DEFAULT_SESSIONS_ROOT = path.join(DEFAULT_DATA_ROOT, 'sessions');
const DEFAULT_ABANDONED_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
const SESSION_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
const SAFE_FRAME_FILENAME_RE = /^[A-Za-z0-9_.-]+\.(jpg|jpeg|png)$/i;
const MIME_TO_VIDEO_EXT = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
  'video/x-m4v': '.m4v',
};
const ALLOWED_VIDEO_EXTS = new Set(Object.values(MIME_TO_VIDEO_EXT));

function resolveVideoExtension(mimeType = '', fileName = '') {
  const cleanMime = String(mimeType).split(';')[0].trim().toLowerCase();
  if (MIME_TO_VIDEO_EXT[cleanMime]) {
    return MIME_TO_VIDEO_EXT[cleanMime];
  }
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ALLOWED_VIDEO_EXTS.has(ext)) {
    return ext;
  }
  return '.mp4';
}

function sanitizeSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new Error(
      'Invalid session_id. Use 3-80 alphanumeric, hyphen, or underscore characters.'
    );
  }
  return sessionId;
}

function chunkFileName(sequenceNumber) {
  return `chunk_${String(sequenceNumber).padStart(6, '0')}.webm`;
}

function formatSecondsMmSs(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function normalizeSegmentRecord(seg, fallbackIndex, nowIso) {
  const id =
    seg.id || seg.resultId || `seg-${Date.now()}-${fallbackIndex + 1}`;
  const startTime =
    typeof seg.startTime === 'number' && Number.isFinite(seg.startTime)
      ? seg.startTime
      : null;
  const endTime =
    typeof seg.endTime === 'number' && Number.isFinite(seg.endTime)
      ? seg.endTime
      : null;
  const items = Array.isArray(seg.items) ? seg.items : [];
  const arrivalTimestampSeconds =
    typeof seg.arrivalTimestampSeconds === 'number' &&
    Number.isFinite(seg.arrivalTimestampSeconds)
      ? seg.arrivalTimestampSeconds
      : null;
  const fallbackTs =
    typeof seg.timestampSeconds === 'number' &&
    Number.isFinite(seg.timestampSeconds)
      ? seg.timestampSeconds
      : 0;
  const primarySeconds =
    startTime !== null ? Math.floor(startTime) : fallbackTs;

  return {
    id: String(id),
    text: String(seg.text || ''),
    startTime,
    endTime,
    items,
    arrivalTimestampSeconds,
    timestampSeconds: primarySeconds,
    timestampFormatted:
      startTime !== null
        ? formatSecondsMmSs(primarySeconds)
        : seg.timestampFormatted || formatSecondsMmSs(primarySeconds),
    received_at: seg.received_at || nowIso,
  };
}

/**
 * Merges transcript segments by stable ID without ever overwriting accurate
 * backend AWS startTime/endTime/items with incomplete frontend records,
 * and without creating duplicates.
 */
function mergeTranscriptSegments(existingList, incomingList, nowIso) {
  const byId = new Map();

  for (let i = 0; i < (existingList || []).length; i += 1) {
    const seg = existingList[i];
    if (!seg || !seg.text) continue;
    const norm = normalizeSegmentRecord(seg, i, nowIso);
    byId.set(norm.id, norm);
  }

  for (let i = 0; i < (incomingList || []).length; i += 1) {
    const seg = incomingList[i];
    if (!seg || !seg.text) continue;
    const incoming = normalizeSegmentRecord(seg, byId.size + i, nowIso);
    const existing = byId.get(incoming.id);

    if (!existing) {
      byId.set(incoming.id, incoming);
      continue;
    }

    const mergedStartTime =
      existing.startTime !== null ? existing.startTime : incoming.startTime;
    const mergedEndTime =
      existing.endTime !== null ? existing.endTime : incoming.endTime;
    const mergedItems =
      existing.items.length > 0 ? existing.items : incoming.items;
    const mergedArrival =
      existing.arrivalTimestampSeconds !== null
        ? existing.arrivalTimestampSeconds
        : incoming.arrivalTimestampSeconds;
    const primarySeconds =
      mergedStartTime !== null
        ? Math.floor(mergedStartTime)
        : existing.timestampSeconds ?? incoming.timestampSeconds;

    byId.set(incoming.id, {
      id: existing.id,
      text: existing.text || incoming.text,
      startTime: mergedStartTime,
      endTime: mergedEndTime,
      items: mergedItems,
      arrivalTimestampSeconds: mergedArrival,
      timestampSeconds: primarySeconds,
      timestampFormatted: formatSecondsMmSs(primarySeconds),
      received_at: existing.received_at || incoming.received_at,
    });
  }

  return Array.from(byId.values()).sort((a, b) => {
    const aTime = a.startTime !== null ? a.startTime : a.timestampSeconds;
    const bTime = b.startTime !== null ? b.startTime : b.timestampSeconds;
    return aTime - bTime;
  });
}

function computeMissingSequences(chunksMap, expectedTotal = null) {
  const seqs = Object.keys(chunksMap)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => a - b);

  if (seqs.length === 0) {
    if (Number.isInteger(expectedTotal) && expectedTotal > 0) {
      return Array.from({ length: expectedTotal }, (_, i) => i);
    }
    return [];
  }

  const maxSeq =
    Number.isInteger(expectedTotal) && expectedTotal > 0
      ? Math.max(expectedTotal - 1, seqs[seqs.length - 1])
      : seqs[seqs.length - 1];

  const present = new Set(seqs);
  const missing = [];
  for (let i = 0; i <= maxSeq; i += 1) {
    if (!present.has(i)) {
      missing.push(i);
    }
  }
  return missing;
}

/**
 * Manages temporary local video chunk storage under backend/.local-data/tmp/<session_id>/.
 * Guarantees ordered chunk storage, idempotent duplicate handling, upload status tracking,
 * incomplete-upload detection, and abandoned session cleanup.
 */
export function createVideoSessionStore({
  tmpRoot = DEFAULT_TMP_ROOT,
  sessionsRoot = DEFAULT_SESSIONS_ROOT,
  agentServiceUrl = config.agentServiceUrl,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  enableAutoAnalysis = true,
  storageAdapter = createVideoStorageAdapter(),
} = {}) {
  // Per-session write locks to prevent race conditions when concurrent chunks arrive
  const sessionLocks = new Map();
  // Per-session autonomous AI pipeline state (never blocks recording)
  const analysisState = new Map();
  const inFlightBackgroundJobs = new Set();

  function getAnalysisEntry(sessionId) {
    if (!analysisState.has(sessionId)) {
      analysisState.set(sessionId, {
        status: 'idle', // 'idle' | 'observing' | 'processing' | 'completed' | 'failed'
        error: null,
        observations: [],
        extracted_frames: [],
        recipe: null,
        temp_video_deleted: false,
        updated_at: null,
      });
    }
    return analysisState.get(sessionId);
  }

  // Per-session ClarificationQueue cache (hydrated from session.json / observations)
  const followUpQueues = new Map();
  const seededObservationCounts = new Map();

  async function readPersistedSessionJson(safeId) {
    const sessionDir = path.join(sessionsRoot, safeId);
    for (const fname of ['session.json', 'observations.json']) {
      try {
        const raw = await fsp.readFile(path.join(sessionDir, fname), 'utf8');
        return { data: JSON.parse(raw), path: path.join(sessionDir, fname), isFinal: fname === 'session.json' };
      } catch {
        // Not written yet
      }
    }
    return null;
  }

  async function persistFollowUpsToDisk(safeId, queue, updatedRecipe = undefined) {
    const sessionDir = path.join(sessionsRoot, safeId);
    const sessionJsonPath = path.join(sessionDir, 'session.json');
    let persisted = null;
    try {
      const raw = await fsp.readFile(sessionJsonPath, 'utf8');
      persisted = JSON.parse(raw);
    } catch {
      // Only create/update session.json if directory or file already exists, or create minimal store
      await fsp.mkdir(sessionDir, { recursive: true });
      persisted = { session_id: safeId };
    }

    persisted.follow_ups = queue.toArray();
    persisted.follow_ups_updated_at = new Date().toISOString();
    if (updatedRecipe !== undefined) {
      persisted.recipe = updatedRecipe;
    }
    const tmpPath = `${sessionJsonPath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmpPath, JSON.stringify(persisted, null, 2), 'utf8');
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await fsp.rename(tmpPath, sessionJsonPath);
        return;
      } catch (err) {
        if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && attempt < 5) {
          await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
          continue;
        }
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
        throw err;
      }
    }
  }

  async function getOrHydrateFollowUpQueue(
    safeId,
    { observations = null, recipe = null, transcriptSegments = null } = {}
  ) {
    let queue = followUpQueues.get(safeId);
    const persistedWrap = await readPersistedSessionJson(safeId);
    const persisted = persistedWrap?.data || null;

    if (!queue) {
      if (Array.isArray(persisted?.follow_ups)) {
        queue = ClarificationQueue.fromArray(persisted.follow_ups);
      } else {
        queue = new ClarificationQueue();
      }
      followUpQueues.set(safeId, queue);
    }

    const entry = analysisState.get(safeId);
    const obsList =
      observations ??
      (entry?.observations?.length > 0 ? entry.observations : persisted?.observations || []);
    const recipeObj = recipe ?? entry?.recipe ?? persisted?.recipe ?? null;
    const segList =
      transcriptSegments ??
      persisted?.original_transcripts ??
      (await readMetadata(safeId))?.transcript_segments ??
      [];

    const fingerprint = `${obsList.length}:${recipeObj ? 1 : 0}:${segList.length}`;
    const alreadyPersistedTickets = Array.isArray(persisted?.follow_ups) && persisted.follow_ups.length > 0;

    if (
      seededObservationCounts.get(safeId) !== fingerprint &&
      (obsList.length > 0 || recipeObj || segList.length > 0)
    ) {
      // If session.json already has saved follow_ups (possibly with answers), don't duplicate them
      if (!alreadyPersistedTickets || queue.toArray().length === 0) {
        const candidates = extractTicketsFromAutonomousSession({
          observations: obsList,
          recipe: recipeObj,
          transcriptSegments: segList,
        });
        for (const ticket of candidates) {
          queue.enqueue(ticket);
        }
      }
      seededObservationCounts.set(safeId, fingerprint);
    }

    return queue;
  }

  async function sessionExists(safeId) {
    if (followUpQueues.has(safeId) || analysisState.has(safeId)) return true;
    const meta = await readMetadata(safeId);
    if (meta) return true;
    const persistedWrap = await readPersistedSessionJson(safeId);
    return Boolean(persistedWrap);
  }

  async function enqueueSessionDoubt(sessionId, ticketInput = {}) {
    const safeId = sanitizeSessionId(sessionId);
    return withSessionLock(safeId, async () => {
      const queue = await getOrHydrateFollowUpQueue(safeId);
      const ticket = queue.enqueue(ticketInput);
      if (ticket) {
        await persistFollowUpsToDisk(safeId, queue);
      }
      return {
        ticket,
        pendingCount: queue.pendingCount(),
        followUps: queue.toArray(),
      };
    });
  }

  async function getSessionFollowUps(sessionId, limit = 4) {
    const safeId = sanitizeSessionId(sessionId);
    const exists = await sessionExists(safeId);
    if (!exists) return null;

    const queue = await getOrHydrateFollowUpQueue(safeId);
    return {
      sessionId: safeId,
      pendingCount: queue.pendingCount(),
      followUps: queue.getTopK(limit),
      allFollowUps: queue.toArray(),
    };
  }

  async function answerSessionFollowUp(sessionId, ticketId, answer) {
    const safeId = sanitizeSessionId(sessionId);
    const exists = await sessionExists(safeId);
    if (!exists) {
      return { found: 'session_missing', ticket: null };
    }

    return withSessionLock(safeId, async () => {
      const queue = await getOrHydrateFollowUpQueue(safeId);
      const ticket = queue.resolve(ticketId, answer);
      if (!ticket) {
        return { found: 'ticket_invalid', ticket: null };
      }

      // Immediately adjust the bilingual recipe card (ingredients + uncertainties) with the confirmed answer
      const entry = getAnalysisEntry(safeId);
      const persistedWrap = await readPersistedSessionJson(safeId);
      const currentRecipe = entry.recipe || persistedWrap?.data?.recipe || null;
      const updatedRecipe = currentRecipe
        ? applyFollowUpAnswerToRecipe(currentRecipe, ticket, ticket.answer)
        : null;

      if (updatedRecipe) {
        entry.recipe = updatedRecipe;
        entry.updated_at = new Date().toISOString();
      }

      await persistFollowUpsToDisk(
        safeId,
        queue,
        updatedRecipe || undefined
      );
      return {
        found: 'ok',
        ticket,
        pendingCount: queue.pendingCount(),
        followUps: queue.getTopK(4),
        allFollowUps: queue.toArray(),
        recipe: updatedRecipe,
      };
    });
  }

  async function withSessionLock(sessionId, fn) {
    const prev = sessionLocks.get(sessionId) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    sessionLocks.set(sessionId, chained);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (sessionLocks.get(sessionId) === chained) {
        sessionLocks.delete(sessionId);
      }
    }
  }

  function getSessionDir(sessionId) {
    const safeId = sanitizeSessionId(sessionId);
    return path.join(tmpRoot, safeId);
  }

  function getMetadataPath(sessionId) {
    return path.join(getSessionDir(sessionId), 'metadata.json');
  }

  async function readMetadata(sessionId) {
    const metaPath = getMetadataPath(sessionId);
    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function writeMetadata(sessionId, metadata) {
    const sessionDir = getSessionDir(sessionId);
    await fsp.mkdir(path.join(sessionDir, 'chunks'), { recursive: true });
    const metaPath = getMetadataPath(sessionId);
    const tmpPath = `${metaPath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmpPath, JSON.stringify(metadata, null, 2), 'utf8');

    // Retry atomic rename briefly on Windows EPERM/EBUSY when Python is reading metadata.json
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await fsp.rename(tmpPath, metaPath);
        return;
      } catch (err) {
        if (
          (err?.code === 'EPERM' || err?.code === 'EBUSY') &&
          attempt < 5
        ) {
          await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
          continue;
        }
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
        throw err;
      }
    }
  }

  async function initSession({
    sessionId,
    recipeName = '',
    cookName = '',
    mimeType = 'video/webm',
  }) {
    const safeId = sanitizeSessionId(sessionId);

    return withSessionLock(safeId, async () => {
      const existing = await readMetadata(safeId);
      if (existing) {
        return existing;
      }

      const now = new Date().toISOString();
      const metadata = {
        session_id: safeId,
        recipe_name: recipeName,
        cook_name: cookName,
        mime_type: mimeType,
        status: 'recording',
        created_at: now,
        updated_at: now,
        expected_total_chunks: null,
        chunks: {},
        ordered_chunk_count: 0,
        missing_sequences: [],
        assembled_video_path: null,
        transcript_segments: [],
      };

      await writeMetadata(safeId, metadata);
      return metadata;
    });
  }

  async function saveChunk({
    sessionId,
    sequenceNumber,
    startTimestamp,
    endTimestamp,
    mimeType = 'video/webm',
    buffer,
  }) {
    const safeId = sanitizeSessionId(sessionId);
    if (!Number.isInteger(sequenceNumber) || sequenceNumber < 0) {
      throw new Error('sequence_number must be a non-negative integer.');
    }
    if (!Number.isFinite(startTimestamp) || startTimestamp < 0) {
      throw new Error('start_timestamp must be a non-negative number.');
    }
    if (!Number.isFinite(endTimestamp) || endTimestamp < startTimestamp) {
      throw new Error('end_timestamp must be >= start_timestamp.');
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Chunk video data must be a non-empty binary payload.');
    }

    return withSessionLock(safeId, async () => {
      let metadata = await readMetadata(safeId);
      const now = new Date().toISOString();

      if (!metadata) {
        metadata = {
          session_id: safeId,
          recipe_name: '',
          cook_name: '',
          mime_type: mimeType,
          status: 'recording',
          created_at: now,
          updated_at: now,
          expected_total_chunks: null,
          chunks: {},
          ordered_chunk_count: 0,
          missing_sequences: [],
          assembled_video_path: null,
          transcript_segments: [],
        };
      }

      const seqKey = String(sequenceNumber);
      if (metadata.chunks[seqKey]) {
        // Idempotent duplicate handling: acknowledge without overwriting or duplicating
        return {
          acknowledged: true,
          duplicate: true,
          session_id: safeId,
          sequence_number: sequenceNumber,
          received_count: Object.keys(metadata.chunks).length,
          missing_sequences: metadata.missing_sequences,
        };
      }

      const chunksDir = path.join(getSessionDir(safeId), 'chunks');
      await fsp.mkdir(chunksDir, { recursive: true });

      const filename = chunkFileName(sequenceNumber);
      const chunkPath = path.join(chunksDir, filename);
      const tmpChunkPath = `${chunkPath}.part`;

      // Atomic write prevents partial/corrupted chunk files on disk
      await fsp.writeFile(tmpChunkPath, buffer);
      await fsp.rename(tmpChunkPath, chunkPath);

      metadata.chunks[seqKey] = {
        sequence_number: sequenceNumber,
        start_timestamp: startTimestamp,
        end_timestamp: endTimestamp,
        size_bytes: buffer.length,
        filename,
        relative_path: path.join('chunks', filename),
        received_at: now,
      };
      metadata.updated_at = now;
      if (mimeType && !metadata.mime_type) {
        metadata.mime_type = mimeType;
      }
      metadata.ordered_chunk_count = Object.keys(metadata.chunks).length;
      metadata.missing_sequences = computeMissingSequences(
        metadata.chunks,
        metadata.expected_total_chunks
      );

      await writeMetadata(safeId, metadata);

      return {
        acknowledged: true,
        duplicate: false,
        session_id: safeId,
        sequence_number: sequenceNumber,
        size_bytes: buffer.length,
        received_count: metadata.ordered_chunk_count,
        missing_sequences: metadata.missing_sequences,
      };
    });
  }

  /**
   * Saves a pre-recorded full video file via the configured storage adapter
   * (local disk by default, swappable to S3) and registers it for frame extraction.
   */
  async function saveUploadedVideo({
    sessionId,
    recipeName = '',
    cookName = '',
    mimeType = 'video/mp4',
    fileName = '',
    buffer,
  }) {
    const safeId = sanitizeSessionId(sessionId);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Uploaded video must be a non-empty binary payload.');
    }

    const ext = resolveVideoExtension(mimeType, fileName);
    const storedName = `uploaded${ext}`;
    const sessionDir = getSessionDir(safeId);

    return withSessionLock(safeId, async () => {
      const saved = await storageAdapter.saveVideo({
        sessionDir,
        sessionId: safeId,
        filename: storedName,
        mimeType,
        buffer,
      });

      const now = new Date().toISOString();
      const existing = await readMetadata(safeId);
      const metadata = existing || {
        session_id: safeId,
        recipe_name: '',
        cook_name: '',
        mime_type: mimeType,
        status: 'uploaded',
        created_at: now,
        updated_at: now,
        expected_total_chunks: 1,
        chunks: {},
        ordered_chunk_count: 0,
        missing_sequences: [],
        assembled_video_path: null,
        transcript_segments: [],
      };

      if (recipeName) metadata.recipe_name = recipeName;
      if (cookName) metadata.cook_name = cookName;
      if (mimeType) metadata.mime_type = mimeType;
      metadata.upload_mode = 'file_upload';
      metadata.status = 'uploaded';
      metadata.expected_total_chunks = 1;
      metadata.assembled_video_path = saved.localPath;
      metadata.video_storage = saved;
      metadata.chunks = {
        0: {
          sequence_number: 0,
          start_timestamp: 0,
          end_timestamp: 0,
          size_bytes: buffer.length,
          filename: storedName,
          relative_path: storedName,
          received_at: now,
        },
      };
      metadata.ordered_chunk_count = 1;
      metadata.missing_sequences = [];
      metadata.updated_at = now;

      await writeMetadata(safeId, metadata);

      return {
        session_id: safeId,
        local_path: saved.localPath,
        storage: saved,
        work_dir: sessionDir,
        metadata,
      };
    });
  }

  async function assembleOrderedVideo(sessionId, metadata) {
    const orderedChunks = Object.values(metadata.chunks).sort(
      (a, b) => a.sequence_number - b.sequence_number
    );
    if (orderedChunks.length === 0) return null;

    const sessionDir = getSessionDir(sessionId);
    const assembledPath = path.join(sessionDir, 'assembled.webm');
    const tmpAssembledPath = `${assembledPath}.part`;

    const writeStream = fs.createWriteStream(tmpAssembledPath);
    try {
      for (const chunk of orderedChunks) {
        const chunkPath = path.join(sessionDir, chunk.relative_path);
        const data = await fsp.readFile(chunkPath);
        await new Promise((resolve, reject) => {
          writeStream.write(data, (err) => (err ? reject(err) : resolve()));
        });
      }
      await new Promise((resolve, reject) => {
        writeStream.end((err) => (err ? reject(err) : resolve()));
      });
      await fsp.rename(tmpAssembledPath, assembledPath);
      return assembledPath;
    } catch (err) {
      writeStream.destroy();
      await fsp.rm(tmpAssembledPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function finalizeSession({
    sessionId,
    expectedTotalChunks = null,
    transcriptSegments = null,
  }) {
    const safeId = sanitizeSessionId(sessionId);

    return withSessionLock(safeId, async () => {
      const metadata = await readMetadata(safeId);
      if (!metadata) {
        return null;
      }

      if (Number.isInteger(expectedTotalChunks) && expectedTotalChunks >= 0) {
        metadata.expected_total_chunks = expectedTotalChunks;
      }
      if (Array.isArray(transcriptSegments)) {
        metadata.transcript_segments = mergeTranscriptSegments(
          metadata.transcript_segments,
          transcriptSegments,
          new Date().toISOString()
        );
      }

      const missing = computeMissingSequences(
        metadata.chunks,
        metadata.expected_total_chunks
      );
      metadata.missing_sequences = missing;
      metadata.ordered_chunk_count = Object.keys(metadata.chunks).length;

      if (missing.length === 0 && metadata.ordered_chunk_count > 0) {
        const assembledPath = await assembleOrderedVideo(safeId, metadata);
        metadata.assembled_video_path = assembledPath;
        metadata.status = 'finalized';
      } else {
        // Do not silently corrupt assembled video if chunks are missing
        metadata.assembled_video_path = null;
        metadata.status =
          metadata.ordered_chunk_count === 0 ? 'empty' : 'incomplete';
      }

      metadata.updated_at = new Date().toISOString();
      await writeMetadata(safeId, metadata);
      return metadata;
    });
  }

  async function getSession(sessionId) {
    const safeId = sanitizeSessionId(sessionId);
    const metadata = await readMetadata(safeId);
    if (!metadata) return null;

    const orderedChunks = Object.values(metadata.chunks).sort(
      (a, b) => a.sequence_number - b.sequence_number
    );
    return {
      ...metadata,
      ordered_chunks: orderedChunks,
    };
  }

  async function cleanupAbandonedSessions({
    maxAgeMs = DEFAULT_ABANDONED_MAX_AGE_MS,
    nowMs = Date.now(),
  } = {}) {
    const removed = [];
    let entries;
    try {
      entries = await fsp.readdir(tmpRoot, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return removed;
      throw err;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(tmpRoot, entry.name);
      const metaPath = path.join(dirPath, 'metadata.json');

      let lastTouchedMs = 0;
      try {
        const raw = await fsp.readFile(metaPath, 'utf8');
        const meta = JSON.parse(raw);
        lastTouchedMs = Date.parse(meta.updated_at || meta.created_at || '');
      } catch {
        const stat = await fsp.stat(dirPath);
        lastTouchedMs = stat.mtimeMs;
      }

      if (!Number.isFinite(lastTouchedMs) || nowMs - lastTouchedMs >= maxAgeMs) {
        await fsp.rm(dirPath, { recursive: true, force: true });
        removed.push(entry.name);
      }
    }

    return removed;
  }

  async function appendTranscriptSegment(sessionId, segment) {
    const safeId = sanitizeSessionId(sessionId);
    if (!segment || !segment.text) return null;

    return withSessionLock(safeId, async () => {
      let metadata = await readMetadata(safeId);
      const now = new Date().toISOString();

      if (!metadata) {
        metadata = {
          session_id: safeId,
          recipe_name: '',
          cook_name: '',
          mime_type: 'video/webm',
          status: 'recording',
          created_at: now,
          updated_at: now,
          expected_total_chunks: null,
          chunks: {},
          ordered_chunk_count: 0,
          missing_sequences: [],
          assembled_video_path: null,
          transcript_segments: [],
          audio_clips: [],
        };
      }

      metadata.transcript_segments = mergeTranscriptSegments(
        metadata.transcript_segments,
        [segment],
        now
      );
      metadata.updated_at = now;
      await writeMetadata(safeId, metadata);

      return metadata;
    });
  }

  async function saveAudioClip({
    sessionId,
    clipIndex = 0,
    mimeType = 'audio/webm',
    buffer,
  }) {
    const safeId = sanitizeSessionId(sessionId);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Audio clip payload must be non-empty.');
    }

    return withSessionLock(safeId, async () => {
      let metadata = await readMetadata(safeId);
      const now = new Date().toISOString();
      if (!metadata) {
        metadata = {
          session_id: safeId,
          recipe_name: '',
          cook_name: '',
          mime_type: 'video/webm',
          status: 'recording',
          created_at: now,
          updated_at: now,
          expected_total_chunks: null,
          chunks: {},
          ordered_chunk_count: 0,
          missing_sequences: [],
          assembled_video_path: null,
          transcript_segments: [],
          audio_clips: [],
        };
      }

      const ext = mimeType.includes('mp4')
        ? 'm4a'
        : mimeType.includes('ogg')
          ? 'ogg'
          : 'webm';
      const audioDir = path.join(sessionsRoot, safeId, 'audio');
      await fsp.mkdir(audioDir, { recursive: true });
      const filename = `clip_${String(clipIndex).padStart(4, '0')}.${ext}`;
      const filePath = path.join(audioDir, filename);
      await fsp.writeFile(filePath, buffer);

      if (!Array.isArray(metadata.audio_clips)) {
        metadata.audio_clips = [];
      }
      metadata.audio_clips.push({
        clip_index: clipIndex,
        filename,
        mime_type: mimeType,
        size_bytes: buffer.length,
        saved_at: now,
      });
      metadata.updated_at = now;
      await writeMetadata(safeId, metadata);

      return { saved: true, session_id: safeId, filename, size_bytes: buffer.length };
    });
  }

  function triggerBackgroundObservations(sessionId) {
    if (!enableAutoAnalysis || !fetchImpl) return;
    const safeId = sanitizeSessionId(sessionId);
    if (inFlightBackgroundJobs.has(safeId)) return;

    const entry = getAnalysisEntry(safeId);
    if (entry.status === 'processing' || entry.status === 'completed') return;

    inFlightBackgroundJobs.add(safeId);
    entry.status = 'observing';

    (async () => {
      try {
        const meta = await readMetadata(safeId);
        if (!meta || Object.keys(meta.chunks || {}).length === 0) return;

        const url = `${agentServiceUrl.replace(/\/$/, '')}/v1/sessions/${encodeURIComponent(
          safeId
        )}/process-observations`;

        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipe_name: meta.recipe_name || '',
            cook_name: meta.cook_name || 'Dadi',
            transcript_segments: meta.transcript_segments || [],
            max_moment_groups: 6,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          entry.observations = data.observations || [];
          entry.extracted_frames = data.extracted_frames || [];
          entry.error = null;
          entry.updated_at = new Date().toISOString();
        }
      } catch (err) {
        // Non-fatal: live recording continues uninterrupted even if agent-service is busy/offline
        console.warn(
          `[autonomous] Background observation skipped for ${safeId}:`,
          err?.message || err
        );
      } finally {
        if (entry.status === 'observing') {
          entry.status = 'idle';
        }
        inFlightBackgroundJobs.delete(safeId);
      }
    })();
  }

  /**
   * Strict verification gate before deleting temporary full video files.
   * Deletes backend/.local-data/tmp/<sessionId>/ ONLY when permanent session.json
   * (with Hindi & English recipe) and every referenced evidence frame JPEG are
   * verified on disk. Never deletes unprocessed evidence.
   */
  async function verifyAndCleanupTempVideo(sessionId) {
    const safeId = sanitizeSessionId(sessionId);
    const sessionDir = path.join(sessionsRoot, safeId);
    const sessionJsonPath = path.join(sessionDir, 'session.json');

    let persisted;
    try {
      const raw = await fsp.readFile(sessionJsonPath, 'utf8');
      persisted = JSON.parse(raw);
    } catch {
      return { deleted: false, reason: 'session_json_missing_or_invalid' };
    }

    const hasRecipe =
      Boolean(persisted?.recipe?.hindi) && Boolean(persisted?.recipe?.english);
    if (!hasRecipe) {
      return { deleted: false, reason: 'bilingual_recipe_incomplete' };
    }

    // Verify every referenced evidence frame JPEG exists and is non-empty
    const framesDir = path.join(sessionDir, 'frames');
    const referencedFilenames = new Set();
    for (const obs of persisted.observations || []) {
      for (const ef of obs.evidence_frames || []) {
        if (ef?.filename) referencedFilenames.add(ef.filename);
      }
    }
    for (const fname of referencedFilenames) {
      try {
        const stat = await fsp.stat(path.join(framesDir, fname));
        if (!stat.isFile() || stat.size === 0) {
          return { deleted: false, reason: `empty_evidence_frame:${fname}` };
        }
      } catch {
        return { deleted: false, reason: `missing_evidence_frame:${fname}` };
      }
    }

    // All permanent outputs verified — safe to delete temporary full video directory
    const tmpDir = getSessionDir(safeId);
    await fsp.rm(tmpDir, { recursive: true, force: true });

    persisted.temp_video_deleted = true;
    persisted.temp_video_deleted_at = new Date().toISOString();
    const tmpWrite = `${sessionJsonPath}.tmp`;
    await fsp.writeFile(tmpWrite, JSON.stringify(persisted, null, 2), 'utf8');
    await fsp.rename(tmpWrite, sessionJsonPath);

    return { deleted: true, reason: 'verified_and_deleted' };
  }

  function triggerFinalRecipeGeneration(sessionId) {
    if (!enableAutoAnalysis || !fetchImpl) return;
    const safeId = sanitizeSessionId(sessionId);
    const entry = getAnalysisEntry(safeId);
    entry.status = 'processing';
    entry.error = null;

    (async () => {
      try {
        const meta = await readMetadata(safeId);
        const url = `${agentServiceUrl.replace(/\/$/, '')}/v1/sessions/${encodeURIComponent(
          safeId
        )}/finalize-recipe`;

        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipe_name: meta?.recipe_name || '',
            cook_name: meta?.cook_name || 'Dadi',
            transcript_segments: meta?.transcript_segments || [],
          }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            data?.detail || `Agent service returned HTTP ${res.status}`
          );
        }

        entry.observations = data.observations || entry.observations;
        entry.extracted_frames = data.extracted_frames || entry.extracted_frames;
        entry.recipe = data.recipe || null;
        entry.status = 'completed';
        entry.error = null;

        // Populate & persist follow-up clarification queue from observations + speech + recipe
        const queue = await getOrHydrateFollowUpQueue(safeId, {
          observations: entry.observations,
          recipe: entry.recipe,
          transcriptSegments: meta?.transcript_segments || [],
        });
        if (queue.toArray().length > 0) {
          await persistFollowUpsToDisk(safeId, queue);
        }

        // Only delete temporary full video after verifying permanent outputs on disk
        const cleanup = await verifyAndCleanupTempVideo(safeId);
        entry.temp_video_deleted = cleanup.deleted;
        entry.updated_at = new Date().toISOString();
      } catch (err) {
        entry.status = 'failed';
        entry.temp_video_deleted = false;
        entry.error =
          err?.message || 'Autonomous recipe generation could not complete.';
        entry.updated_at = new Date().toISOString();
      }
    })();
  }

  async function getSessionResults(sessionId) {
    const safeId = sanitizeSessionId(sessionId);
    const entry = getAnalysisEntry(safeId);
    const meta = await readMetadata(safeId);

    // Hydrate from persisted session.json / observations.json if memory state is empty
    const sessionDir = path.join(sessionsRoot, safeId);
    let persisted = null;
    for (const fname of ['session.json', 'observations.json']) {
      try {
        const raw = await fsp.readFile(path.join(sessionDir, fname), 'utf8');
        persisted = JSON.parse(raw);
        break;
      } catch {
        // Not written yet
      }
    }

    const observations =
      entry.observations.length > 0
        ? entry.observations
        : persisted?.observations || [];
    const extractedFrames =
      entry.extracted_frames.length > 0
        ? entry.extracted_frames
        : persisted?.extracted_frames || [];
    const recipe = entry.recipe || persisted?.recipe || null;
    const transcriptSegments =
      meta?.transcript_segments || persisted?.original_transcripts || [];
    const queue = await getOrHydrateFollowUpQueue(safeId, {
      observations,
      recipe,
      transcriptSegments,
    });

    return {
      session_id: safeId,
      session_status: meta?.status || (recipe ? 'finalized' : 'unknown'),
      analysis_status:
        recipe && entry.status === 'idle' ? 'completed' : entry.status,
      analysis_error: entry.error,
      temp_video_deleted:
        entry.temp_video_deleted || Boolean(persisted?.temp_video_deleted),
      observations,
      extracted_frames: extractedFrames,
      recipe,
      follow_ups: queue.toArray(),
      pending_follow_ups_count: queue.pendingCount(),
      transcript_segments:
        meta?.transcript_segments || persisted?.original_transcripts || [],
      audio_clips: meta?.audio_clips || [],
      updated_at: entry.updated_at || persisted?.completed_at || persisted?.updated_at || null,
    };
  }

  function getSessionFramePath(sessionId, filename) {
    const safeId = sanitizeSessionId(sessionId);
    if (!SAFE_FRAME_FILENAME_RE.test(filename || '')) {
      throw new Error('Invalid frame filename.');
    }
    return path.join(sessionsRoot, safeId, 'frames', filename);
  }

  return {
    tmpRoot,
    sessionsRoot,
    initSession,
    saveChunk,
    saveUploadedVideo,
    appendTranscriptSegment,
    saveAudioClip,
    finalizeSession,
    getSession,
    getSessionResults,
    getSessionFramePath,
    enqueueSessionDoubt,
    getSessionFollowUps,
    answerSessionFollowUp,
    triggerBackgroundObservations,
    triggerFinalRecipeGeneration,
    verifyAndCleanupTempVideo,
    cleanupAbandonedSessions,
  };
}

export const defaultVideoSessionStore = createVideoSessionStore();
