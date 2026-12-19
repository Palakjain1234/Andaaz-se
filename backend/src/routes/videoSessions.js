import express from 'express';
import { config } from '../config/env.js';
import { defaultVideoSessionStore } from '../services/videoSessionService.js';
import { transcribeUploadedVideo } from '../services/videoUploadTranscriber.js';

export function createVideoSessionsRouter(
  store = defaultVideoSessionStore,
  { transcribeVideoFn = transcribeUploadedVideo } = {}
) {
  const router = express.Router();

  // Initialize a temporary local video recording session
  router.post('/', async (req, res) => {
    try {
      const { session_id, recipe_name, cook_name, mime_type } = req.body || {};
      const sessionId =
        session_id || `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const metadata = await store.initSession({
        sessionId,
        recipeName: recipe_name || '',
        cookName: cook_name || '',
        mimeType: mime_type || 'video/webm',
      });

      res.status(201).json(metadata);
    } catch (err) {
      res.status(400).json({ error: err.message || 'Could not create video session.' });
    }
  });

  // Upload a complete pre-recorded video file (local disk by default, swappable to S3),
  // extract + transcribe its audio via Transcribe Streaming, and trigger recipe generation.
  router.post(
    '/:sessionId/upload',
    express.raw({ type: '*/*', limit: '150mb' }),
    async (req, res) => {
      try {
        const { sessionId } = req.params;
        const recipeName = String(
          req.headers['x-recipe-name'] ?? req.query.recipe_name ?? ''
        ).trim();
        const cookName = String(
          req.headers['x-cook-name'] ?? req.query.cook_name ?? ''
        ).trim();
        const fileName = String(
          req.headers['x-file-name'] ?? req.query.file_name ?? ''
        ).trim();
        const mimeType = String(
          req.headers['x-mime-type'] ||
            req.headers['content-type'] ||
            'video/mp4'
        );
        const languageCode = String(
          req.headers['x-language-code'] ?? req.query.language_code ?? 'hi-IN'
        ).trim();
        const autoTranscribe =
          String(req.query.auto_transcribe ?? 'true').toLowerCase() !== 'false';
        const autoFinalize =
          String(req.query.auto_finalize ?? 'true').toLowerCase() !== 'false';

        const saved = await store.saveUploadedVideo({
          sessionId,
          recipeName,
          cookName,
          mimeType,
          fileName,
          buffer: req.body,
        });

        let transcription = {
          status: 'skipped',
          duration_seconds: 0,
          segment_count: 0,
          segments: [],
          error: null,
        };

        if (autoTranscribe && saved.local_path) {
          const liveAppends = [];
          transcription = await transcribeVideoFn({
            videoPath: saved.local_path,
            workDir: saved.work_dir,
            region: config.awsRegion,
            languageCode,
            onSegment: (seg) => {
              // Persist each segment immediately so the frontend Live Transcript panel streams it in real time
              liveAppends.push(
                store.appendTranscriptSegment(sessionId, seg).catch(() => {})
              );
            },
          });

          if (liveAppends.length > 0) {
            await Promise.all(liveAppends);
          }

          // Ensure any segments returned at the end (e.g. from test mocks) are also persisted (idempotent merge)
          for (const segment of transcription.segments || []) {
            await store.appendTranscriptSegment(sessionId, segment);
          }
        }

        let sessionStatus = saved.metadata.status;
        let analysisStatus = 'idle';

        if (autoFinalize) {
          const finalized = await store.finalizeSession({
            sessionId,
            expectedTotalChunks: 1,
          });
          if (finalized) {
            sessionStatus = finalized.status;
            analysisStatus = 'processing';
            store.triggerFinalRecipeGeneration(sessionId);
          }
        }

        res.status(201).json({
          uploaded: true,
          session_id: saved.session_id,
          storage: saved.storage,
          transcription: {
            status: transcription.status,
            duration_seconds: transcription.duration_seconds,
            segment_count: transcription.segment_count,
            error: transcription.error,
          },
          session_status: sessionStatus,
          analysis_status: analysisStatus,
        });
      } catch (err) {
        res.status(400).json({
          uploaded: false,
          error: err.message || 'Could not upload video file.',
        });
      }
    }
  );

  // Upload a single sequenced video chunk (raw binary body + metadata headers/query)
  router.post(
    '/:sessionId/chunks',
    express.raw({ type: '*/*', limit: '25mb' }),
    async (req, res) => {
      try {
        const { sessionId } = req.params;
        const seqRaw =
          req.headers['x-sequence-number'] ?? req.query.sequence_number;
        const startRaw =
          req.headers['x-start-timestamp'] ?? req.query.start_timestamp;
        const endRaw =
          req.headers['x-end-timestamp'] ?? req.query.end_timestamp;
        const mimeType = String(
          req.headers['x-mime-type'] ||
            req.headers['content-type'] ||
            'video/webm'
        );

        const sequenceNumber = Number.parseInt(String(seqRaw ?? ''), 10);
        const startTimestamp = Number.parseFloat(String(startRaw ?? ''));
        const endTimestamp = Number.parseFloat(String(endRaw ?? ''));

        const ack = await store.saveChunk({
          sessionId,
          sequenceNumber,
          startTimestamp,
          endTimestamp,
          mimeType,
          buffer: req.body,
        });

        // Automatically trigger non-blocking background frame extraction + Qwen3-VL
        // observations every 3 contiguous chunks without delaying the chunk ACK.
        if (
          !ack.duplicate &&
          ack.missing_sequences.length === 0 &&
          ack.received_count >= 2 &&
          ack.received_count % 3 === 0
        ) {
          store.triggerBackgroundObservations(sessionId);
        }

        res.status(ack.duplicate ? 200 : 201).json(ack);
      } catch (err) {
        res.status(400).json({
          acknowledged: false,
          error: err.message || 'Invalid video chunk upload.',
        });
      }
    }
  );

  // Preserve original recorded audio clip as session evidence
  router.post(
    '/:sessionId/audio',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req, res) => {
      try {
        const { sessionId } = req.params;
        const clipIndex = Number.parseInt(
          String(req.headers['x-clip-index'] ?? req.query.clip_index ?? '0'),
          10
        );
        const mimeType = String(
          req.headers['x-mime-type'] ||
            req.headers['content-type'] ||
            'audio/webm'
        );

        const saved = await store.saveAudioClip({
          sessionId,
          clipIndex: Number.isNaN(clipIndex) ? 0 : clipIndex,
          mimeType,
          buffer: req.body,
        });
        res.status(201).json(saved);
      } catch (err) {
        res.status(400).json({
          saved: false,
          error: err.message || 'Could not save audio clip.',
        });
      }
    }
  );

  // Finalize session, assemble ordered video, and automatically launch bilingual recipe generation
  router.post('/:sessionId/finalize', async (req, res) => {
    try {
      const { sessionId } = req.params;
      const { expected_total_chunks, transcript_segments } = req.body || {};

      let result = await store.finalizeSession({
        sessionId,
        expectedTotalChunks:
          expected_total_chunks !== undefined && expected_total_chunks !== null
            ? Number.parseInt(String(expected_total_chunks), 10)
            : null,
        transcriptSegments: Array.isArray(transcript_segments)
          ? transcript_segments
          : null,
      });

      if (!result && Array.isArray(transcript_segments) && transcript_segments.length > 0) {
        // Support audio-only sessions where no video chunks were uploaded
        await store.initSession({ sessionId });
        result = await store.finalizeSession({
          sessionId,
          expectedTotalChunks: 0,
          transcriptSegments: transcript_segments,
        });
      }

      if (!result) {
        res.status(404).json({ error: 'Video session not found.' });
        return;
      }

      // Automatically trigger final autonomous observations + Hindi/English recipe generation
      store.triggerFinalRecipeGeneration(sessionId);

      res.status(200).json({
        ...result,
        analysis_status: 'processing',
      });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Could not finalize session.' });
    }
  });

  // Poll autonomous observations, extracted frame metadata, and generated bilingual recipe
  router.get('/:sessionId/results', async (req, res) => {
    try {
      const results = await store.getSessionResults(req.params.sessionId);
      res.status(200).json(results);
    } catch (err) {
      res.status(400).json({ error: err.message || 'Invalid session ID.' });
    }
  });

  // Enqueue a doubt / clarification ticket into the session's ClarificationQueue (restored from PR #1)
  router.post('/:sessionId/doubts', async (req, res) => {
    try {
      const { sessionId } = req.params;
      const { ticket, pendingCount, followUps } = await store.enqueueSessionDoubt(
        sessionId,
        req.body || {}
      );
      if (!ticket) {
        res.status(400).json({
          error: 'A non-empty question string is required to enqueue a doubt.',
          code: 'INVALID_DOUBT_TICKET',
        });
        return;
      }
      res.status(201).json({
        ok: true,
        sessionId,
        ticket,
        pendingCount,
        followUps,
      });
    } catch (err) {
      res.status(400).json({
        error: err.message || 'Could not enqueue doubt ticket.',
        code: 'INVALID_DOUBT_TICKET',
      });
    }
  });

  // Get top-K prioritized, 5-second deduplicated follow-up questions for post-session Q&A
  router.get('/:sessionId/follow-ups', async (req, res) => {
    try {
      const limit = Number.parseInt(String(req.query.limit ?? '4'), 10);
      const result = await store.getSessionFollowUps(
        req.params.sessionId,
        Number.isNaN(limit) ? 4 : limit
      );
      if (!result) {
        res.status(404).json({
          error: 'Session not found',
          code: 'SESSION_NOT_FOUND',
        });
        return;
      }
      res.status(200).json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Invalid session ID.' });
    }
  });

  // Submit an answer to resolve a pending follow-up ticket
  router.post('/:sessionId/follow-ups/:ticketId/answer', async (req, res) => {
    try {
      const { sessionId, ticketId } = req.params;
      const outcome = await store.answerSessionFollowUp(
        sessionId,
        ticketId,
        req.body?.answer
      );
      if (outcome.found === 'session_missing') {
        res.status(404).json({
          error: 'Session not found',
          code: 'SESSION_NOT_FOUND',
        });
        return;
      }
      if (outcome.found === 'ticket_invalid') {
        res.status(400).json({
          error: 'Ticket not found or answer is empty.',
          code: 'INVALID_FOLLOW_UP_ANSWER',
        });
        return;
      }
      res.status(200).json({
        ok: true,
        sessionId,
        ticket: outcome.ticket,
        pendingCount: outcome.pendingCount,
        followUps: outcome.followUps,
        allFollowUps: outcome.allFollowUps,
        recipe: outcome.recipe || null,
      });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Invalid answer request.' });
    }
  });

  // Serve extracted compressed evidence frame JPEGs
  router.get('/:sessionId/frames/:filename', (req, res) => {
    try {
      const framePath = store.getSessionFramePath(
        req.params.sessionId,
        req.params.filename
      );
      res.sendFile(framePath, (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ error: 'Frame not found.' });
        }
      });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Invalid frame request.' });
    }
  });

  // Get session metadata and upload status
  router.get('/:sessionId', async (req, res) => {
    try {
      const session = await store.getSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({ error: 'Video session not found.' });
        return;
      }
      res.status(200).json(session);
    } catch (err) {
      res.status(400).json({ error: err.message || 'Invalid session ID.' });
    }
  });

  return router;
}

export default createVideoSessionsRouter();
