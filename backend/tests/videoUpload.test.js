import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  createLocalVideoStorageAdapter,
  createS3VideoStorageAdapter,
} from '../src/adapters/videoStorageAdapter.js';
import {
  transcribePcmFile,
  transcribeUploadedVideo,
} from '../src/services/videoUploadTranscriber.js';
import { createVideoSessionStore } from '../src/services/videoSessionService.js';
import { createVideoSessionsRouter } from '../src/routes/videoSessions.js';

const tempDirs = [];

async function makeTempDir() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'andaaz-upload-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('videoStorageAdapter', () => {
  it('saves video atomically to local disk', async () => {
    const dir = await makeTempDir();
    const adapter = createLocalVideoStorageAdapter();
    const buffer = Buffer.from('sample-mp4-data');

    const saved = await adapter.saveVideo({
      sessionDir: dir,
      sessionId: 'sess-local',
      filename: 'uploaded.mp4',
      mimeType: 'video/mp4',
      buffer,
    });

    assert.equal(saved.provider, 'local');
    assert.equal(saved.sizeBytes, buffer.length);
    const written = await fsp.readFile(saved.localPath);
    assert.deepEqual(written, buffer);
  });

  it('supports swapping to S3 via putObjectFn while keeping optional local staging copy', async () => {
    const dir = await makeTempDir();
    let putInput = null;
    const adapter = createS3VideoStorageAdapter({
      bucket: 'andaaz-se-videos',
      region: 'ap-southeast-2',
      keyPrefix: 'cooking',
      async putObjectFn(input) {
        putInput = input;
      },
    });
    const buffer = Buffer.from('s3-video-bytes');

    const saved = await adapter.saveVideo({
      sessionDir: dir,
      sessionId: 'sess-s3',
      filename: 'uploaded.mp4',
      mimeType: 'video/mp4',
      buffer,
    });

    assert.equal(saved.provider, 's3');
    assert.equal(saved.uri, 's3://andaaz-se-videos/cooking/sess-s3/uploaded.mp4');
    assert.equal(putInput.Bucket, 'andaaz-se-videos');
    assert.equal(putInput.Key, 'cooking/sess-s3/uploaded.mp4');
    assert.equal(putInput.ContentType, 'video/mp4');
    assert.ok(saved.localPath);
    assert.deepEqual(await fsp.readFile(saved.localPath), buffer);
  });
});

describe('videoUploadTranscriber', () => {
  it('streams PCM chunks and deduplicates final word-level segments', async () => {
    const dir = await makeTempDir();
    const pcmPath = path.join(dir, 'sample.pcm');
    await fsp.writeFile(pcmPath, Buffer.alloc(6400, 1)); // 2 chunks of 3200 bytes

    let receivedChunks = 0;
    const fakeFactory = ({ onTranscript }) => ({
      pushAudioChunk() {
        receivedChunks += 1;
      },
      close() {
        onTranscript({
          resultId: 'r-1',
          isPartial: true,
          text: 'थोड़ा सा',
        });
        onTranscript({
          resultId: 'r-1',
          isPartial: false,
          text: 'थोड़ा सा घी डालो',
          startTime: 1.2,
          endTime: 2.8,
          items: [{ content: 'थोड़ा', startTime: 1.2, endTime: 1.6 }],
        });
        onTranscript({
          resultId: 'r-1',
          isPartial: false,
          text: 'थोड़ा सा घी डालो',
          startTime: 1.2,
          endTime: 2.8,
          items: [],
        });
      },
      done: Promise.resolve(),
    });

    const result = await transcribePcmFile({
      pcmPath,
      region: 'ap-southeast-2',
      chunkDelayMs: 0,
      transcribeSessionFactory: fakeFactory,
    });

    assert.equal(result.status, 'completed');
    assert.equal(receivedChunks, 2);
    assert.equal(result.segments.length, 1);
    assert.equal(result.segments[0].startTime, 1.2);
    assert.equal(result.segments[0].items.length, 1);
  });

  it('degrades cleanly on AWS errors like SubscriptionRequiredException', async () => {
    const dir = await makeTempDir();
    const pcmPath = path.join(dir, 'sample.pcm');
    await fsp.writeFile(pcmPath, Buffer.alloc(3200, 1));

    const fakeFactory = ({ onError }) => ({
      pushAudioChunk() {
        onError({
          code: 'SubscriptionRequiredException',
          message: 'The AWS Access Key Id needs a subscription for the service',
        });
      },
      close() {},
      done: Promise.resolve(),
    });

    const result = await transcribePcmFile({
      pcmPath,
      region: 'ap-southeast-2',
      chunkDelayMs: 0,
      transcribeSessionFactory: fakeFactory,
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'SubscriptionRequiredException');
    assert.equal(result.segments.length, 0);
  });

  it('handles videos without audio streams cleanly', async () => {
    const dir = await makeTempDir();
    const result = await transcribeUploadedVideo({
      videoPath: path.join(dir, 'silent.mp4'),
      workDir: dir,
      region: 'ap-southeast-2',
      async extractFn() {
        return { hasAudio: false, pcmPath: null, durationSeconds: 0 };
      },
    });

    assert.equal(result.status, 'no_audio');
    assert.equal(result.segment_count, 0);
    assert.equal(result.error, null);
  });
});

describe('POST /api/video-sessions/:sessionId/upload route', () => {
  it('saves uploaded video, persists transcripts, finalizes, and triggers analysis', async () => {
    const root = await makeTempDir();
    const tmpRoot = path.join(root, 'tmp');
    const sessionsRoot = path.join(root, 'sessions');

    let finalizeCalledUrl = null;
    const store = createVideoSessionStore({
      tmpRoot,
      sessionsRoot,
      agentServiceUrl: 'http://127.0.0.1:9999',
      enableAutoAnalysis: true,
      async fetchImpl(url) {
        finalizeCalledUrl = url;
        return {
          ok: true,
          async json() {
            return {
              session_id: 'upload-1',
              observations: [],
              extracted_frames: [],
              recipe: { hindi: { title: 'गाजर का हलवा' }, english: { title: 'Gajar ka Halwa' } },
            };
          },
        };
      },
    });

    const app = express();
    app.use(
      '/api/video-sessions',
      createVideoSessionsRouter(store, {
        async transcribeVideoFn() {
          return {
            status: 'completed',
            duration_seconds: 12.4,
            segment_count: 1,
            segments: [
              {
                id: 'seg-1',
                text: 'थोड़ा सा घी डालो',
                startTime: 2.1,
                endTime: 3.9,
                items: [{ content: 'थोड़ा', startTime: 2.1, endTime: 2.5 }],
                timestampSeconds: 2,
              },
            ],
            error: null,
          };
        },
      })
    );

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));

    try {
      const { port } = server.address();
      const videoBytes = Buffer.from('fake-prerecorded-mp4-video');
      const res = await fetch(
        `http://127.0.0.1:${port}/api/video-sessions/upload-1/upload`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'video/mp4',
            'x-recipe-name': 'Gajar ka Halwa',
            'x-cook-name': 'Dadi',
            'x-file-name': 'halwa.mp4',
          },
          body: videoBytes,
        }
      );

      const body = await res.json();
      assert.equal(res.status, 201);
      assert.equal(body.uploaded, true);
      assert.equal(body.storage.provider, 'local');
      assert.equal(body.transcription.status, 'completed');
      assert.equal(body.transcription.segment_count, 1);
      assert.equal(body.analysis_status, 'processing');

      const meta = await store.getSession('upload-1');
      assert.equal(meta.upload_mode, 'file_upload');
      assert.equal(meta.recipe_name, 'Gajar ka Halwa');
      assert.equal(meta.ordered_chunk_count, 1);
      assert.equal(meta.transcript_segments.length, 1);
      assert.equal(meta.transcript_segments[0].startTime, 2.1);

      // Give background triggerFinalRecipeGeneration a tick to invoke agent service
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.match(String(finalizeCalledUrl), /\/v1\/sessions\/upload-1\/finalize-recipe$/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
