import { Router } from 'express';
import { parseFrameInput } from '../adapters/frameInputAdapter.js';
import {
  analyzeCookingFrame,
  VisualAnalysisError,
} from '../services/visualAnalysisService.js';
import {
  answerSessionFollowUp,
  enqueueSessionDoubt,
  getSession,
  getSessionFollowUps,
  recordSessionObservation,
} from '../services/sessionStore.js';

export function createSessionsRouter({
  analyzeFn = analyzeCookingFrame,
} = {}) {
  const router = Router();

  router.post('/:sessionId/observations', async (req, res, next) => {
    try {
      const { sessionId } = req.params;
      const normalized = parseFrameInput(req.body);
      const { analysis, meta } = await analyzeFn(normalized);

      const imageRef =
        typeof req.body?.dataUrl === 'string'
          ? req.body.dataUrl
          : typeof req.body?.imageDataUrl === 'string'
            ? req.body.imageDataUrl
            : null;

      const recorded = recordSessionObservation(sessionId, {
        timestampSeconds: normalized.context.timestampSeconds ?? 0,
        spokenText: normalized.context.spokenText ?? '',
        gesture: normalized.context.gesture ?? '',
        stageNote: normalized.context.stageNote ?? '',
        imageRef,
        analysis,
        meta: {
          recipeName: normalized.context.recipeName,
          cookName: req.body?.cookName,
        },
      });

      res.status(200).json({
        ok: true,
        sessionId,
        ...recorded,
        meta,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:sessionId/doubts', (req, res, next) => {
    try {
      const { sessionId } = req.params;
      const { ticket, pendingCount } = enqueueSessionDoubt(
        sessionId,
        req.body || {}
      );
      if (!ticket) {
        throw new VisualAnalysisError(
          'INVALID_DOUBT_TICKET',
          'A non-empty question string is required to enqueue a doubt.'
        );
      }
      res.status(201).json({ ok: true, sessionId, ticket, pendingCount });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:sessionId/follow-ups', (req, res) => {
    const limit = Number.parseInt(String(req.query.limit ?? '4'), 10);
    const result = getSessionFollowUps(
      req.params.sessionId,
      Number.isNaN(limit) ? 4 : limit
    );
    if (!result) {
      res.status(404).json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
      return;
    }
    res.status(200).json({ ok: true, ...result });
  });

  router.post('/:sessionId/follow-ups/:ticketId/answer', (req, res) => {
    const { sessionId, ticketId } = req.params;
    const outcome = answerSessionFollowUp(sessionId, ticketId, req.body?.answer);
    if (outcome.found === 'session_missing') {
      res.status(404).json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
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
    });
  });

  router.get('/:sessionId', (req, res) => {
    const session = getSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
      return;
    }
    res.status(200).json({
      ok: true,
      sessionId: session.sessionId,
      recipeName: session.recipeName,
      cookName: session.cookName,
      observations: session.observations,
      pendingCount: session.queue.pendingCount(),
      followUps: session.queue.toArray(),
    });
  });

  return router;
}

export default createSessionsRouter();
