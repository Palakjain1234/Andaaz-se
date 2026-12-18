import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  ClarificationQueue,
  extractTicketsFromObservation,
} from '../src/services/clarificationQueue.js';
import {
  answerSessionFollowUp,
  clearSessionsForTest,
  enqueueSessionDoubt,
  getSessionFollowUps,
  recordSessionObservation,
} from '../src/services/sessionStore.js';
import { createSessionsRouter } from '../src/routes/sessions.js';

const SAMPLE_DATA_URL =
  'data:image/jpeg;base64,' + Buffer.from('test-frame').toString('base64');

describe('ClarificationQueue (DSA priority + window merge)', () => {
  it('orders tickets by priority DESC then timestamp ASC', () => {
    const queue = new ClarificationQueue();

    queue.enqueue({
      source: 'timeline',
      field: 'duration',
      priority: 'low',
      timestampSeconds: 10,
      question: 'How long did it simmer?',
    });
    queue.enqueue({
      source: 'visual',
      field: 'ingredient',
      priority: 'high',
      timestampSeconds: 45,
      question: 'What white powder was added at 00:45?',
    });
    queue.enqueue({
      source: 'visual',
      field: 'ingredient',
      priority: 'high',
      timestampSeconds: 20,
      question: 'How much ghee was added at 00:20?',
    });
    queue.enqueue({
      source: 'speech',
      field: 'quantity',
      priority: 'medium',
      timestampSeconds: 30,
      question: 'How much sugar was added?',
    });

    assert.equal(queue.pendingCount(), 4);
    assert.equal(queue.peek().timestampSeconds, 20);

    const top3 = queue.getTopK(3);
    assert.deepEqual(
      top3.map((t) => [t.priority, t.timestampSeconds]),
      [
        ['high', 20],
        ['high', 45],
        ['medium', 30],
      ]
    );
  });

  it('merges multi-source doubts within the 5-second window into one ticket', () => {
    const queue = new ClarificationQueue({ mergeWindowSeconds: 5 });

    const first = queue.enqueue({
      source: 'speech',
      field: 'quantity',
      priority: 'medium',
      timestampSeconds: 60,
      question: 'How much carrot is "itna sa"?',
      reason: 'Vague phrase "itna sa"',
    });

    const merged = queue.enqueue({
      source: 'visual',
      field: 'quantity',
      priority: 'high',
      timestampSeconds: 63,
      question: 'Bowl blocked at 01:03 — how many cups of carrots?',
      reason: 'Hand obscured bowl',
      imageRef: 'data:image/jpeg;base64,abc',
    });

    assert.equal(queue.pendingCount(), 1);
    assert.equal(merged.id, first.id);
    assert.deepEqual(merged.sources, ['speech', 'visual']);
    assert.equal(merged.priority, 'high');
    assert.equal(
      merged.question,
      'Bowl blocked at 01:03 — how many cups of carrots?'
    );
    assert.equal(merged.imageRef, 'data:image/jpeg;base64,abc');
  });

  it('resolves a ticket and excludes it from peek/getTopK', () => {
    const queue = new ClarificationQueue();
    const t1 = queue.enqueue({
      source: 'visual',
      field: 'ingredient',
      priority: 'high',
      timestampSeconds: 15,
      question: 'Cardamom or salt?',
    });
    const t2 = queue.enqueue({
      source: 'timeline',
      field: 'duration',
      priority: 'low',
      timestampSeconds: 90,
      question: 'Was lid on or off?',
    });

    const resolved = queue.resolve(t1.id, '1/2 tsp cardamom powder');
    assert.equal(resolved.resolved, true);
    assert.equal(resolved.answer, '1/2 tsp cardamom powder');
    assert.equal(queue.pendingCount(), 1);
    assert.equal(queue.peek().id, t2.id);
  });
});

describe('extractTicketsFromObservation', () => {
  it('skips queuing when ingredients are high-confidence and no uncertainties exist', () => {
    const tickets = extractTicketsFromObservation({
      timestampSeconds: 25,
      analysis: {
        ingredients: [
          {
            name: 'grated carrots',
            estimatedQuantity: 'approx. 1 kg',
            confidence: 'high',
            notes: 'Clearly visible in kadhai',
          },
        ],
        uncertainties: [],
      },
    });
    assert.equal(tickets.length, 0);
  });

  it('queues low-confidence ingredients and unverified uncertainties', () => {
    const tickets = extractTicketsFromObservation({
      timestampSeconds: 82,
      spokenText: 'Thoda sa ye daal do',
      gesture: 'pinching',
      analysis: {
        ingredients: [],
        uncertainties: ['Small pinch obscured by steam'],
        suggestedQuestion: 'At 01:22, what did you add a pinch of?',
      },
    });

    assert.equal(tickets.length, 1);
    assert.equal(tickets[0].priority, 'high');
    assert.equal(
      tickets[0].question,
      'At 01:22, what did you add a pinch of?'
    );
  });
});

describe('sessionStore & /api/sessions routes', () => {
  beforeEach(() => {
    clearSessionsForTest();
  });

  it('records observations, deduplicates doubts across sources, and answers follow-ups', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/sessions',
      createSessionsRouter({
        async analyzeFn() {
          return {
            analysis: {
              summary: 'Hand adding white powder.',
              ingredients: [
                {
                  name: 'white powder',
                  estimatedQuantity: null,
                  confidence: 'low',
                  notes: 'Could be sugar or cardamom sugar mix',
                },
              ],
              visualState: 'Simmering halwa',
              donenessCue: null,
              detectedActions: ['pouring'],
              uncertainties: ['Cannot distinguish powder type'],
              suggestedQuestion: '01:05 pe jo safed powder dala, wo kya aur kitna tha?',
            },
            meta: { modelId: 'mock', region: 'ap-southeast-2' },
          };
        },
      })
    );

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));

    try {
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}/api/sessions/sess-1`;

      const obsRes = await fetch(`${base}/observations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataUrl: SAMPLE_DATA_URL,
          recipeName: 'Gajar ka Halwa',
          cookName: 'Dadi',
          timestampSeconds: 65,
          spokenText: 'Thoda sa ye daal diya',
          gesture: 'pouring',
        }),
      });
      const obsBody = await obsRes.json();
      assert.equal(obsRes.status, 200);
      assert.equal(obsBody.pendingCount, 1);

      // Simulate a separate speech/gesture doubt within 3 seconds — merges into same ticket
      const doubtRes = await fetch(`${base}/doubts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'speech',
          field: 'quantity',
          priority: 'medium',
          timestampSeconds: 67,
          question: 'Kitna chammach tha?',
          reason: 'Phrase "thoda sa" unclear',
        }),
      });
      const doubtBody = await doubtRes.json();
      assert.equal(doubtRes.status, 201);
      assert.equal(doubtBody.pendingCount, 1);
      assert.deepEqual(doubtBody.ticket.sources, ['visual', 'speech']);

      const followUpsRes = await fetch(`${base}/follow-ups?limit=4`);
      const followUpsBody = await followUpsRes.json();
      assert.equal(followUpsBody.followUps.length, 1);

      const ticketId = followUpsBody.followUps[0].id;
      const answerRes = await fetch(`${base}/follow-ups/${ticketId}/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer: '1 cup sugar' }),
      });
      const answerBody = await answerRes.json();
      assert.equal(answerBody.ok, true);
      assert.equal(answerBody.pendingCount, 0);
      assert.equal(answerBody.ticket.answer, '1 cup sugar');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('supports direct store calls cleanly', () => {
    recordSessionObservation('s-direct', {
      timestampSeconds: 10,
      analysis: { ingredients: [], uncertainties: ['Steam blocked pan'] },
    });
    enqueueSessionDoubt('s-direct', {
      source: 'timeline',
      field: 'duration',
      priority: 'low',
      timestampSeconds: 300,
      question: 'Was flame medium or low during boiling?',
    });
    const list = getSessionFollowUps('s-direct', 4);
    assert.equal(list.pendingCount, 2);

    const ans = answerSessionFollowUp(
      's-direct',
      list.followUps[0].id,
      'Added 2 tbsp ghee'
    );
    assert.equal(ans.found, 'ok');
    assert.equal(ans.pendingCount, 1);
  });
});
