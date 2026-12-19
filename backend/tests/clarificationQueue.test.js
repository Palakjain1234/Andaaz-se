import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  applyFollowUpAnswerToRecipe,
  ClarificationQueue,
  extractTicketsFromAutonomousSession,
  extractTicketsFromObservation,
  localizeQuantityAnswer,
} from '../src/services/clarificationQueue.js';
import { createVideoSessionStore } from '../src/services/videoSessionService.js';
import { createVideoSessionsRouter } from '../src/routes/videoSessions.js';
import { createApp } from '../src/app.js';

describe('ClarificationQueue (priority + 5s window merge)', () => {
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
      imageRef: 'frame_0001_63s.jpg',
    });

    assert.equal(queue.pendingCount(), 1);
    assert.equal(merged.id, first.id);
    assert.deepEqual(merged.sources, ['speech', 'visual']);
    assert.equal(merged.priority, 'high');
    assert.equal(
      merged.question,
      'Bowl blocked at 01:03 — how many cups of carrots?'
    );
    assert.equal(merged.imageRef, 'frame_0001_63s.jpg');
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

  it('deduplicates repeated quantity doubts for the exact same ingredient even beyond 5s', () => {
    const queue = new ClarificationQueue();
    queue.enqueue({
      source: 'visual',
      field: 'quantity',
      priority: 'medium',
      timestampSeconds: 7,
      question: 'At 00:07, approximately how much cardamom powder was added?',
      metadata: { ingredient: 'cardamom powder' },
    });
    queue.enqueue({
      source: 'visual',
      field: 'quantity',
      priority: 'high',
      timestampSeconds: 16,
      question: 'At 00:16, approximately how much cardamom powder was added?',
      metadata: { ingredient: 'cardamom powder' },
    });

    assert.equal(queue.pendingCount(), 1);
    assert.equal(queue.peek().priority, 'high');
  });

  it('localizes answers into Hindi for Hindi recipe card and English for English recipe card', () => {
    assert.equal(localizeQuantityAnswer('some', 'hindi'), 'थोड़ा सा');
    assert.equal(localizeQuantityAnswer('some', 'english'), 'some');
    assert.equal(localizeQuantityAnswer('2 tablespoons', 'hindi'), '2 बड़ा चम्मच');
    assert.equal(localizeQuantityAnswer('1 कप पानी', 'english'), '1 cup water');
    assert.equal(localizeQuantityAnswer('yes half glass', 'english'), '1/2 glass');
    assert.equal(localizeQuantityAnswer('yes half glass', 'hindi'), '1/2 गिलास');
    assert.equal(localizeQuantityAnswer('yeah, about 2 tbsp', 'hindi'), '2 बड़ा चम्मच');
    assert.equal(localizeQuantityAnswer('yes', 'hindi', '~2 tsp'), '~2 छोटा चम्मच');
  });
});

describe('extractTicketsFromObservation & extractTicketsFromAutonomousSession', () => {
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

  it('extracts follow-up tickets from autonomous Qwen3-VL low-confidence observations', () => {
    const tickets = extractTicketsFromAutonomousSession({
      observations: [
        {
          observation_id: 'obs-1',
          timestamp_start: 18,
          timestamp_formatted: '00:18',
          is_useful_recipe_stage: true,
          stage_label: 'Adding Ghee',
          evidence_frames: [{ filename: 'frame_0002_18s.jpg' }],
          associated_transcripts: [{ text: 'अब इसमें थोड़ा सा घी डालेंगे' }],
          quantities: [
            {
              ingredient: 'ghee',
              estimated_quantity: 'approx. 1-2 tbsp',
              confidence: 'low',
              uncertainty_note: 'Spoon partially blocked by steam',
            },
          ],
          uncertainty_notes: [],
        },
        {
          observation_id: 'obs-waste',
          timestamp_start: 4,
          is_useful_recipe_stage: false,
          quantities: [{ ingredient: 'gas', confidence: 'low' }],
        },
      ],
    });

    assert.equal(tickets.length, 1);
    assert.equal(tickets[0].priority, 'high');
    assert.equal(tickets[0].imageRef, 'frame_0002_18s.jpg');
    assert.match(tickets[0].question, /ghee/i);
  });
});

describe('Follow-up Q&A HTTP routes (/api/video-sessions & /api/sessions)', () => {
  let tmpRoot;

  afterEach(async () => {
    if (tmpRoot) {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
      tmpRoot = null;
    }
  });

  it('auto-seeds follow-ups from session.json, supports doubts + answering, and persists across reload', async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'andaaz-followups-'));
    const sessionsRoot = path.join(tmpRoot, 'sessions');
    const sessionId = 'sess-followup-1';

    // Seed a completed session.json with a low-confidence observation
    const sessionDir = path.join(sessionsRoot, sessionId);
    await fsp.mkdir(sessionDir, { recursive: true });
    await fsp.writeFile(
      path.join(sessionDir, 'session.json'),
      JSON.stringify({
        session_id: sessionId,
        observations: [
          {
            observation_id: 'obs-1',
            timestamp_start: 65,
            timestamp_formatted: '01:05',
            is_useful_recipe_stage: true,
            stage_label: 'Adding Sugar',
            evidence_frames: [{ filename: 'frame_65s.jpg' }],
            associated_transcripts: [{ text: 'थोड़ा सा चीनी डाल दो' }],
            quantities: [
              {
                ingredient: 'sugar',
                estimated_quantity: 'unclear amount',
                confidence: 'low',
                uncertainty_note: 'Hand obscured bowl',
              },
            ],
          },
        ],
        recipe: {
          hindi: {
            title: 'गाजर का हलवा',
            ingredients: [{ name: 'चीनी', quantity: 'अंदाज़ से', confidence: 'low' }],
            uncertainties: ['चीनी की सही मात्रा स्पष्ट नहीं है'],
          },
          english: {
            title: 'Gajar ka Halwa',
            ingredients: [{ name: 'Sugar', quantity: 'Approximate', confidence: 'low' }],
            uncertainties: ['Exact sugar quantity unclear (hand obscured bowl)'],
          },
        },
      }),
      'utf8'
    );

    const store = createVideoSessionStore({
      tmpRoot: path.join(tmpRoot, 'tmp'),
      sessionsRoot,
      enableAutoAnalysis: false,
    });
    const app = createApp({ videoRouter: createVideoSessionsRouter(store) });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));

    try {
      const { port } = server.address();
      const baseVideo = `http://127.0.0.1:${port}/api/video-sessions/${sessionId}`;
      const baseCompat = `http://127.0.0.1:${port}/api/sessions/${sessionId}`;

      // 1. GET /api/video-sessions/:id/follow-ups returns seeded ticket
      const listRes = await fetch(`${baseVideo}/follow-ups?limit=4`);
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json();
      assert.equal(listBody.ok, true);
      assert.equal(listBody.pendingCount, 1);
      assert.equal(listBody.followUps.length, 1);

      // 2. POST /api/sessions/:id/doubts within 3s merges into the same ticket
      const doubtRes = await fetch(`${baseCompat}/doubts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'visual',
          field: 'quantity',
          priority: 'high',
          timestampSeconds: 67,
          question: 'At 01:05, how many cups of sugar were added?',
          reason: 'Bowl partially hidden',
        }),
      });
      assert.equal(doubtRes.status, 201);
      const doubtBody = await doubtRes.json();
      assert.equal(doubtBody.pendingCount, 1);
      assert.ok(doubtBody.ticket.sources.includes('speech'));
      assert.ok(doubtBody.ticket.sources.includes('visual'));

      // 3. POST /api/video-sessions/:id/follow-ups/:ticketId/answer resolves & persists
      const ticketId = doubtBody.ticket.id;
      const ansRes = await fetch(`${baseVideo}/follow-ups/${ticketId}/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer: '1 cup sugar' }),
      });
      assert.equal(ansRes.status, 200);
      const ansBody = await ansRes.json();
      assert.equal(ansBody.ok, true);
      assert.equal(ansBody.pendingCount, 0);
      assert.equal(ansBody.ticket.resolved, true);
      assert.equal(ansBody.ticket.answer, '1 cup sugar');
      assert.equal(ansBody.recipe.english.ingredients[0].quantity, '1 cup sugar');
      assert.equal(ansBody.recipe.english.ingredients[0].clarified, true);
      assert.equal(ansBody.recipe.hindi.ingredients[0].quantity, '1 कप चीनी');
      assert.equal(ansBody.recipe.hindi.ingredients[0].clarified, true);
      assert.equal(ansBody.recipe.english.uncertainties.length, 0);
      assert.equal(ansBody.recipe.hindi.uncertainties.length, 0);

      // 4. Verify persistence across a fresh store instance (server restart)
      const freshStore = createVideoSessionStore({
        tmpRoot: path.join(tmpRoot, 'tmp'),
        sessionsRoot,
        enableAutoAnalysis: false,
      });
      const reloaded = await freshStore.getSessionFollowUps(sessionId, 4);
      assert.equal(reloaded.pendingCount, 0);
      assert.equal(reloaded.allFollowUps.length, 1);
      assert.equal(reloaded.allFollowUps[0].answer, '1 cup sugar');
      const reloadedResults = await freshStore.getSessionResults(sessionId);
      assert.equal(reloadedResults.recipe.english.ingredients[0].quantity, '1 cup sugar');
      assert.equal(reloadedResults.recipe.hindi.ingredients[0].quantity, '1 कप चीनी');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
