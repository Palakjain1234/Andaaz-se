import {
  ClarificationQueue,
  extractTicketsFromObservation,
} from './clarificationQueue.js';

const sessions = new Map();

export function getOrCreateSession(sessionId, meta = {}) {
  const key = String(sessionId || '').trim();
  if (!key) {
    throw new Error('sessionId is required.');
  }

  if (!sessions.has(key)) {
    sessions.set(key, {
      sessionId: key,
      recipeName: meta.recipeName || '',
      cookName: meta.cookName || '',
      createdAt: new Date().toISOString(),
      observations: [],
      queue: new ClarificationQueue(),
    });
  } else {
    const existing = sessions.get(key);
    if (meta.recipeName && !existing.recipeName) {
      existing.recipeName = meta.recipeName;
    }
    if (meta.cookName && !existing.cookName) {
      existing.cookName = meta.cookName;
    }
  }

  return sessions.get(key);
}

export function getSession(sessionId) {
  return sessions.get(String(sessionId || '').trim()) || null;
}

export function clearSessionsForTest() {
  sessions.clear();
}

/**
 * Records an analyzed cooking observation into the session timeline
 * and pushes any low-confidence doubts into the central ClarificationQueue.
 */
export function recordSessionObservation(
  sessionId,
  { timestampSeconds = 0, spokenText = '', gesture = '', stageNote = '', imageRef = null, analysis, meta = {} }
) {
  const session = getOrCreateSession(sessionId, meta);
  const observation = {
    id: `obs-${session.observations.length + 1}-${Math.floor(timestampSeconds)}`,
    timestampSeconds,
    spokenText,
    gesture,
    stageNote,
    imageRef,
    analysis,
    recordedAt: new Date().toISOString(),
  };

  session.observations.push(observation);

  const tickets = extractTicketsFromObservation({
    analysis,
    timestampSeconds,
    spokenText,
    gesture,
    imageRef,
  });

  const queuedTickets = tickets
    .map((ticket) => session.queue.enqueue(ticket))
    .filter(Boolean);

  return {
    observation,
    queuedTickets,
    pendingCount: session.queue.pendingCount(),
  };
}

export function enqueueSessionDoubt(sessionId, ticketInput) {
  const session = getOrCreateSession(sessionId);
  const ticket = session.queue.enqueue(ticketInput);
  return {
    ticket,
    pendingCount: session.queue.pendingCount(),
  };
}

export function getSessionFollowUps(sessionId, limit = 4) {
  const session = getSession(sessionId);
  if (!session) return null;
  return {
    sessionId: session.sessionId,
    pendingCount: session.queue.pendingCount(),
    followUps: session.queue.getTopK(limit),
  };
}

export function answerSessionFollowUp(sessionId, ticketId, answer) {
  const session = getSession(sessionId);
  if (!session) return { found: 'session_missing', ticket: null };

  const ticket = session.queue.resolve(ticketId, answer);
  if (!ticket) return { found: 'ticket_invalid', ticket: null };

  return {
    found: 'ok',
    ticket,
    pendingCount: session.queue.pendingCount(),
  };
}
