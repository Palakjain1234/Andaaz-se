const PRIORITY_RANK = {
  high: 3,
  medium: 2,
  low: 1,
};

const DEFAULT_MERGE_WINDOW_SECONDS = 5;

function compareTickets(a, b) {
  const rankDiff =
    (PRIORITY_RANK[b.priority] ?? 0) - (PRIORITY_RANK[a.priority] ?? 0);
  if (rankDiff !== 0) return rankDiff;
  if (a.timestampSeconds !== b.timestampSeconds) {
    return a.timestampSeconds - b.timestampSeconds;
  }
  return a.seq - b.seq;
}

function formatSeconds(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/**
 * Central priority-ordered, window-deduplicated clarification queue.
 * Merges nearby doubts from visual, speech, gesture, and timeline analyzers.
 */
export class ClarificationQueue {
  constructor({ mergeWindowSeconds = DEFAULT_MERGE_WINDOW_SECONDS } = {}) {
    this.mergeWindowSeconds = mergeWindowSeconds;
    this.heap = [];
    this.byId = new Map();
    this.seqCounter = 0;
  }

  /** Pushes a new doubt ticket or merges it into a matching unresolved ticket within the time window. */
  enqueue({
    source,
    field,
    confidence = 'low',
    priority = 'medium',
    timestampSeconds = 0,
    question,
    reason = '',
    imageRef = null,
    metadata = {},
  }) {
    if (!question || typeof question !== 'string' || !question.trim()) {
      return null;
    }

    const safeTimestamp = Math.max(0, Number(timestampSeconds) || 0);
    const normalizedPriority = PRIORITY_RANK[priority] ? priority : 'medium';

    const existing = this.#findMergeCandidate(
      field,
      safeTimestamp,
      source
    );

    if (existing) {
      this.#mergeTicket(existing, {
        source,
        confidence,
        priority: normalizedPriority,
        question: question.trim(),
        reason: reason.trim(),
        imageRef,
        metadata,
      });
      this.heap.sort(compareTickets);
      return existing;
    }

    const seq = ++this.seqCounter;
    const ticket = {
      id: `q-${seq}-${safeTimestamp}`,
      seq,
      sources: [source || 'visual'],
      field: field || 'general',
      confidence,
      priority: normalizedPriority,
      timestampSeconds: safeTimestamp,
      timestampFormatted: formatSeconds(safeTimestamp),
      question: question.trim(),
      reasons: reason.trim() ? [reason.trim()] : [],
      imageRef,
      metadata,
      resolved: false,
      answer: null,
      resolvedAt: null,
    };

    this.byId.set(ticket.id, ticket);
    this.heap.push(ticket);
    this.heap.sort(compareTickets);
    return ticket;
  }

  /** Returns the highest-priority unresolved ticket without removing it (O(n) scan or O(1) at head). */
  peek() {
    return this.heap.find((item) => !item.resolved) || null;
  }

  /** Marks the top unresolved ticket as skipped/popped or returns the next k pending tickets. */
  getTopK(k = 4) {
    const limit = Math.max(1, Number(k) || 4);
    return this.heap.filter((item) => !item.resolved).slice(0, limit);
  }

  /** Marks a specific ticket resolved with the cook's answer. */
  resolve(ticketId, answer) {
    const ticket = this.byId.get(ticketId);
    if (!ticket) return null;

    const cleanAnswer = typeof answer === 'string' ? answer.trim() : '';
    if (!cleanAnswer) return null;

    ticket.resolved = true;
    ticket.answer = cleanAnswer;
    ticket.resolvedAt = new Date().toISOString();
    return ticket;
  }

  /** Returns total unresolved tickets currently waiting in the queue. */
  pendingCount() {
    let count = 0;
    for (const item of this.heap) {
      if (!item.resolved) count += 1;
    }
    return count;
  }

  /** Returns all tickets (pending + resolved) in priority order. */
  toArray() {
    return [...this.heap];
  }

  #findMergeCandidate(field, timestampSeconds, incomingSource) {
    return this.heap.find((item) => {
      if (item.resolved) return false;
      const withinWindow =
        Math.abs(item.timestampSeconds - timestampSeconds) <=
        this.mergeWindowSeconds;
      if (!withinWindow) return false;
      // Merge same field or multi-source doubts at the exact same moment
      return item.field === field || !item.sources.includes(incomingSource);
    });
  }

  #mergeTicket(target, incoming) {
    if (incoming.source && !target.sources.includes(incoming.source)) {
      target.sources.push(incoming.source);
    }
    if (
      (PRIORITY_RANK[incoming.priority] ?? 0) >
      (PRIORITY_RANK[target.priority] ?? 0)
    ) {
      target.priority = incoming.priority;
      target.question = incoming.question;
    }
    if (incoming.reason && !target.reasons.includes(incoming.reason)) {
      target.reasons.push(incoming.reason);
    }
    if (!target.imageRef && incoming.imageRef) {
      target.imageRef = incoming.imageRef;
    }
    target.metadata = { ...target.metadata, ...incoming.metadata };
  }
}

/**
 * Pure mapper converting a visual analysis result + optional context
 * into normalized clarification tickets for the central queue.
 */
export function extractTicketsFromObservation({
  analysis,
  timestampSeconds = 0,
  spokenText = '',
  gesture = '',
  imageRef = null,
}) {
  const tickets = [];
  const ingredients = Array.isArray(analysis?.ingredients)
    ? analysis.ingredients
    : [];

  for (const ing of ingredients) {
    if (ing.confidence === 'low' || !ing.estimatedQuantity) {
      tickets.push({
        source: 'visual',
        field: ing.estimatedQuantity ? 'ingredient' : 'quantity',
        confidence: ing.confidence || 'low',
        priority: ing.confidence === 'low' ? 'high' : 'medium',
        timestampSeconds,
        question:
          analysis.suggestedQuestion ||
          `At ${formatSeconds(timestampSeconds)}, how much ${ing.name} was added?`,
        reason:
          ing.notes ||
          `Uncertain ${ing.estimatedQuantity ? 'ingredient' : 'quantity'} for ${ing.name}`,
        imageRef,
        metadata: { ingredient: ing.name, spokenText, gesture },
      });
    }
  }

  const uncertainties = Array.isArray(analysis?.uncertainties)
    ? analysis.uncertainties
    : [];

  if (uncertainties.length > 0 && tickets.length === 0) {
    tickets.push({
      source: gesture && !spokenText ? 'gesture' : 'visual',
      field: 'clarity',
      confidence: 'low',
      priority: 'high',
      timestampSeconds,
      question:
        analysis.suggestedQuestion ||
        `At ${formatSeconds(timestampSeconds)}, could you clarify what was added or done in this step?`,
      reason: uncertainties.join('; '),
      imageRef,
      metadata: { spokenText, gesture },
    });
  }

  return tickets;
}
