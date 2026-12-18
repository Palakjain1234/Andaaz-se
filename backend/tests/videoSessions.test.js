import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createVideoSessionStore } from '../src/services/videoSessionService.js';
import { createVideoSessionsRouter } from '../src/routes/videoSessions.js';
import { createApp } from '../src/app.js';
import { attachWebSocketServer } from '../src/websocket/index.js';
import { createVideoChunkUploader } from '../../frontend/src/utils/videoChunkUploader.js';

async function startTestServer(tmpRoot, storeOptions = {}) {
  const sessionsRoot = path.join(tmpRoot, '_sessions');
  const store = createVideoSessionStore({
    tmpRoot,
    sessionsRoot,
    enableAutoAnalysis: false,
    ...storeOptions,
  });
  const app = createApp({ videoRouter: createVideoSessionsRouter(store) });
  const server = http.createServer(app);
  const wss = attachWebSocketServer(server);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    store,
    baseUrl,
    port,
    async close() {
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('Stage 2 backend: multi-chunk ordering, duplicate handling, incomplete detection, and cleanup', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'andaaz-video-test-'));
  const srv = await startTestServer(tmpRoot);

  try {
    // 1. Existing /health endpoint still works
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { status: 'ok' });

    // 2. Initialize session
    const sessionId = 'test-session-01';
    const initRes = await fetch(`${srv.baseUrl}/api/video-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: sessionId,
        recipe_name: 'Gajar ka Halwa',
        cook_name: 'Dadi',
      }),
    });
    assert.equal(initRes.status, 201);

    // 3. Upload chunks OUT OF ORDER (seq 2, seq 0, seq 1)
    const uploadChunk = async (seq, start, end, content) => {
      const res = await fetch(
        `${srv.baseUrl}/api/video-sessions/${sessionId}/chunks`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'video/webm',
            'x-sequence-number': String(seq),
            'x-start-timestamp': String(start),
            'x-end-timestamp': String(end),
          },
          body: Buffer.from(content),
        }
      );
      return { status: res.status, body: await res.json() };
    };

    const r2 = await uploadChunk(2, 6, 9, 'CHUNK-TWO-');
    assert.equal(r2.status, 201);
    assert.equal(r2.body.acknowledged, true);
    assert.equal(r2.body.duplicate, false);

    const r0 = await uploadChunk(0, 0, 3, 'CHUNK-ZERO-');
    assert.equal(r0.status, 201);
    assert.equal(r0.body.acknowledged, true);

    // 4. Duplicate chunk upload (seq 0 again) must be acknowledged idempotently
    const r0Dup = await uploadChunk(0, 0, 3, 'CORRUPTED-DUP');
    assert.equal(r0Dup.status, 200);
    assert.equal(r0Dup.body.acknowledged, true);
    assert.equal(r0Dup.body.duplicate, true);

    // 5. Finalize while seq 1 is still missing -> marked incomplete, no corrupt video
    const incompleteRes = await fetch(
      `${srv.baseUrl}/api/video-sessions/${sessionId}/finalize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_total_chunks: 3 }),
      }
    );
    const incompleteBody = await incompleteRes.json();
    assert.equal(incompleteBody.status, 'incomplete');
    assert.deepEqual(incompleteBody.missing_sequences, [1]);
    assert.equal(incompleteBody.assembled_video_path, null);

    // 6. Upload missing seq 1 and finalize -> ordered assembly matches 0 + 1 + 2
    const r1 = await uploadChunk(1, 3, 6, 'CHUNK-ONE-');
    assert.equal(r1.status, 201);

    const finalRes = await fetch(
      `${srv.baseUrl}/api/video-sessions/${sessionId}/finalize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_total_chunks: 3 }),
      }
    );
    const finalBody = await finalRes.json();
    assert.equal(finalBody.status, 'finalized');
    assert.deepEqual(finalBody.missing_sequences, []);
    assert.ok(finalBody.assembled_video_path);

    const assembledBytes = await fsp.readFile(finalBody.assembled_video_path, 'utf8');
    assert.equal(assembledBytes, 'CHUNK-ZERO-CHUNK-ONE-CHUNK-TWO-');

    // 7. Abandoned session cleanup removes old sessions
    const removed = await srv.store.cleanupAbandonedSessions({
      maxAgeMs: 1000,
      nowMs: Date.now() + 5000,
    });
    assert.deepEqual(removed, [sessionId]);
  } finally {
    await srv.close();
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Stage 2 frontend uploader: handles retries, acknowledgements, and preserves failed chunks', async () => {
  let attemptsForSeq1 = 0;
  const receivedOrder = [];

  const mockFetch = async (_url, opts) => {
    const seq = Number(opts.headers['x-sequence-number']);
    if (seq === 1 && attemptsForSeq1 < 2) {
      attemptsForSeq1 += 1;
      return {
        ok: false,
        status: 503,
        json: async () => ({ acknowledged: false, error: 'Temporary 503' }),
      };
    }
    if (seq === 2) {
      return {
        ok: false,
        status: 500,
        json: async () => ({ acknowledged: false, error: 'Persistent failure' }),
      };
    }
    receivedOrder.push(seq);
    return {
      ok: true,
      status: 201,
      json: async () => ({ acknowledged: true, duplicate: false, sequence_number: seq }),
    };
  };

  const uploader = createVideoChunkUploader({
    apiBaseUrl: 'http://localhost:4000',
    fetchImpl: mockFetch,
    maxRetries: 2,
    baseRetryDelayMs: 10,
  });

  uploader.enqueue({
    sessionId: 'retry-session',
    sequenceNumber: 0,
    startTimestamp: 0,
    endTimestamp: 3,
    mimeType: 'video/webm',
    blob: Buffer.from('a'),
  });
  uploader.enqueue({
    sessionId: 'retry-session',
    sequenceNumber: 1,
    startTimestamp: 3,
    endTimestamp: 6,
    mimeType: 'video/webm',
    blob: Buffer.from('b'),
  });
  uploader.enqueue({
    sessionId: 'retry-session',
    sequenceNumber: 2,
    startTimestamp: 6,
    endTimestamp: 9,
    mimeType: 'video/webm',
    blob: Buffer.from('c'),
  });

  await uploader.waitForIdle();
  const stats = uploader.getStats();

  assert.deepEqual(receivedOrder, [0, 1]);
  assert.equal(attemptsForSeq1, 2);
  assert.equal(stats.uploadedCount, 2);
  // Failed chunk is NEVER silently discarded
  assert.equal(stats.failedCount, 1);
  assert.equal(stats.failedChunks[0].sequenceNumber, 2);
});

test('Autonomous backend orchestration: auto-persists transcripts, audio evidence, and triggers finalize recipe', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'andaaz-auto-node-'));
  const agentCalls = [];

  const mockAgentFetch = async (url) => {
    agentCalls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        observations: [
          {
            observation_id: 'obs_001',
            timestamp_start: 0,
            timestamp_end: 3,
            summary: 'Adding sugar to grated carrots.',
          },
        ],
        extracted_frames: [],
        recipe: {
          hindi: { title: 'गाजर का हलवा', steps: [{ step_number: 1, instruction: 'गाजर भूनें।' }] },
          english: { title: 'Gajar ka Halwa', steps: [{ step_number: 1, instruction: 'Roast carrots.' }] },
        },
      }),
    };
  };

  const srv = await startTestServer(tmpRoot, {
    enableAutoAnalysis: true,
    agentServiceUrl: 'http://127.0.0.1:8001',
    fetchImpl: mockAgentFetch,
  });

  try {
    const sessionId = 'auto-session-01';
    await srv.store.appendTranscriptSegment(sessionId, {
      id: 'seg-1',
      text: 'अब इसमें थोड़ा सा चीनी डालें।',
      startTime: 1.5,
      endTime: 3.2,
    });

    // Preserve audio evidence automatically
    const audioRes = await fetch(
      `${srv.baseUrl}/api/video-sessions/${sessionId}/audio`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'audio/webm', 'x-clip-index': '0' },
        body: Buffer.from('AUDIO-EVIDENCE-BYTES'),
      }
    );
    assert.equal(audioRes.status, 201);

    // Finalize triggers autonomous recipe generation automatically
    const finRes = await fetch(
      `${srv.baseUrl}/api/video-sessions/${sessionId}/finalize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_total_chunks: 0 }),
      }
    );
    assert.equal(finRes.status, 200);

    // Give background async job a tick to complete against mockAgentFetch
    await new Promise((r) => setTimeout(r, 80));

    const resultsRes = await fetch(
      `${srv.baseUrl}/api/video-sessions/${sessionId}/results`
    );
    const results = await resultsRes.json();

    assert.equal(results.analysis_status, 'completed');
    assert.equal(results.observations.length, 1);
    assert.equal(results.recipe.hindi.title, 'गाजर का हलवा');
    assert.equal(results.recipe.english.title, 'Gajar ka Halwa');
    assert.equal(results.transcript_segments[0].text, 'अब इसमें थोड़ा सा चीनी डालें।');
    assert.equal(results.audio_clips.length, 1);
    assert.ok(agentCalls.some((u) => u.endsWith('/finalize-recipe')));
  } finally {
    await srv.close();
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Verified temp-video deletion gate: deletes tmp only when session.json and frames exist, preserves otherwise', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'andaaz-gate-tmp-'));
  const sessionsRoot = path.join(tmpRoot, '_sessions');
  const store = createVideoSessionStore({
    tmpRoot,
    sessionsRoot,
    enableAutoAnalysis: false,
  });

  try {
    const sessionId = 'gate-session-01';
    await store.saveChunk({
      sessionId,
      sequenceNumber: 0,
      startTimestamp: 0,
      endTimestamp: 3,
      buffer: Buffer.from('RAW-VIDEO-DATA'),
    });

    const tmpSessionDir = path.join(tmpRoot, sessionId);

    // Case 1: session.json missing -> MUST NOT delete temporary video
    const res1 = await store.verifyAndCleanupTempVideo(sessionId);
    assert.equal(res1.deleted, false);
    assert.equal(res1.reason, 'session_json_missing_or_invalid');
    await fsp.access(tmpSessionDir); // still exists!

    // Case 2: session.json references a missing frame -> MUST NOT delete temporary video
    const permDir = path.join(sessionsRoot, sessionId);
    const framesDir = path.join(permDir, 'frames');
    await fsp.mkdir(framesDir, { recursive: true });
    const sessionJsonPath = path.join(permDir, 'session.json');
    await fsp.writeFile(
      sessionJsonPath,
      JSON.stringify({
        session_id: sessionId,
        observations: [
          {
            observation_id: 'obs_001',
            evidence_frames: [{ frame_id: 'frame_0001', filename: 'frame_0001_during.jpg' }],
          },
        ],
        recipe: { hindi: { title: 'हलवा' }, english: { title: 'Halwa' } },
      }),
      'utf8'
    );

    const res2 = await store.verifyAndCleanupTempVideo(sessionId);
    assert.equal(res2.deleted, false);
    assert.match(res2.reason, /missing_evidence_frame/);
    await fsp.access(tmpSessionDir); // still exists!

    // Case 3: evidence frame exists and is non-empty -> verified & deleted cleanly!
    await fsp.writeFile(
      path.join(framesDir, 'frame_0001_during.jpg'),
      Buffer.from('JPEG-BYTES')
    );
    const res3 = await store.verifyAndCleanupTempVideo(sessionId);
    assert.equal(res3.deleted, true);
    assert.equal(res3.reason, 'verified_and_deleted');

    await assert.rejects(() => fsp.access(tmpSessionDir));
    const updated = JSON.parse(await fsp.readFile(sessionJsonPath, 'utf8'));
    assert.equal(updated.temp_video_deleted, true);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Timestamp alignment: preserves AWS startTime/endTime/items through finalize and prevents duplicates', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'andaaz-ts-merge-'));
  const sessionsRoot = path.join(tmpRoot, '_sessions');
  const store = createVideoSessionStore({
    tmpRoot,
    sessionsRoot,
    enableAutoAnalysis: false,
  });

  try {
    const sessionId = 'ts-preserve-session';
    const segId = 'seg-long-25s';
    const verbatimText =
      'पहले गाजर ग्रेट करें फिर कड़ाही में थोड़ा सा घी डालें और दूध मिलाकर पकाएं।';

    // Backend persists accurate AWS Transcribe startTime/endTime + word-level items (including punctuation)
    await store.appendTranscriptSegment(sessionId, {
      id: segId,
      text: verbatimText,
      startTime: 5.0,
      endTime: 30.0,
      items: [
        { content: 'पहले', type: 'pronunciation', startTime: 5.0, endTime: 5.4 },
        { content: 'थोड़ा', type: 'pronunciation', startTime: 18.2, endTime: 18.6 },
        { content: 'सा', type: 'pronunciation', startTime: 18.6, endTime: 19.0 },
        { content: 'घी', type: 'pronunciation', startTime: 19.1, endTime: 19.5 },
        { content: '।', type: 'punctuation', startTime: null, endTime: null },
      ],
    });

    // Frontend finalizes with an incomplete transcript object (no startTime/endTime/items, arrival timestamp 31)
    const fin1 = await store.finalizeSession({
      sessionId,
      expectedTotalChunks: 0,
      transcriptSegments: [
        {
          id: segId,
          text: verbatimText,
          timestampSeconds: 31,
          timestampFormatted: '00:31',
        },
      ],
    });

    // Call finalize a second time (duplicate finalization)
    const fin2 = await store.finalizeSession({
      sessionId,
      expectedTotalChunks: 0,
      transcriptSegments: [
        {
          id: segId,
          text: verbatimText,
          timestampSeconds: 31,
          timestampFormatted: '00:31',
        },
      ],
    });

    assert.equal(fin1.transcript_segments.length, 1);
    assert.equal(fin2.transcript_segments.length, 1);

    const saved = fin2.transcript_segments[0];
    assert.equal(saved.id, segId);
    assert.equal(saved.text, verbatimText);
    assert.equal(saved.startTime, 5.0);
    assert.equal(saved.endTime, 30.0);
    assert.equal(saved.timestampSeconds, 5);
    assert.equal(saved.timestampFormatted, '00:05');
    assert.equal(saved.items.length, 5);
    assert.equal(saved.items[1].content, 'थोड़ा');
    assert.equal(saved.items[1].startTime, 18.2);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});
