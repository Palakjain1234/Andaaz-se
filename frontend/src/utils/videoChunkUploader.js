/**
 * Reliable, non-blocking video chunk uploader with sequence numbers,
 * acknowledgement checks, and exponential-backoff retries.
 *
 * Kept framework-agnostic so it can be unit-tested independently of React.
 */

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_RETRY_DELAY_MS = 400;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createVideoChunkUploader({
  apiBaseUrl = 'http://localhost:4000',
  fetchImpl = globalThis.fetch?.bind(globalThis),
  maxRetries = DEFAULT_MAX_RETRIES,
  baseRetryDelayMs = DEFAULT_BASE_RETRY_DELAY_MS,
  onStatusChange,
} = {}) {
  const queue = [];
  const failedChunks = [];
  let processing = false;
  let uploadedCount = 0;
  let duplicateCount = 0;
  let drainResolvers = [];

  function emitStatus() {
    onStatusChange?.({
      uploadedCount,
      duplicateCount,
      pendingCount: queue.length + (processing ? 1 : 0),
      failedCount: failedChunks.length,
    });
  }

  async function uploadWithRetry(item) {
    let lastError = null;
    const url = `${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions/${encodeURIComponent(
      item.sessionId
    )}/chunks`;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': item.mimeType || 'video/webm',
            'x-sequence-number': String(item.sequenceNumber),
            'x-start-timestamp': String(item.startTimestamp),
            'x-end-timestamp': String(item.endTimestamp),
            'x-mime-type': item.mimeType || 'video/webm',
          },
          body: item.blob,
        });

        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.acknowledged !== true) {
          throw new Error(
            payload?.error || `Chunk upload failed with HTTP ${response.status}`
          );
        }

        return payload;
      } catch (err) {
        lastError = err;
        if (attempt < maxRetries) {
          const delayMs = baseRetryDelayMs * 2 ** attempt;
          await sleep(delayMs);
        }
      }
    }

    throw lastError || new Error('Chunk upload failed after retries.');
  }

  async function processQueue() {
    if (processing) return;
    processing = true;
    emitStatus();

    while (queue.length > 0) {
      const nextItem = queue.shift();
      emitStatus();
      try {
        const ack = await uploadWithRetry(nextItem);
        if (ack.duplicate) {
          duplicateCount += 1;
        } else {
          uploadedCount += 1;
        }
      } catch (err) {
        // Never silently discard failed chunks — retain metadata & blob for retry/inspection
        failedChunks.push({
          ...nextItem,
          error: err?.message || 'Upload failed',
        });
      }
      emitStatus();
    }

    processing = false;
    emitStatus();

    const resolvers = drainResolvers;
    drainResolvers = [];
    resolvers.forEach((resolve) => resolve());
  }

  return {
    enqueue(chunk) {
      queue.push(chunk);
      emitStatus();
      processQueue();
    },

    async retryFailed() {
      if (failedChunks.length === 0) return;
      const toRetry = failedChunks.splice(0, failedChunks.length);
      for (const item of toRetry) {
        queue.push(item);
      }
      emitStatus();
      processQueue();
      await this.waitForIdle();
    },

    waitForIdle() {
      if (!processing && queue.length === 0) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        drainResolvers.push(resolve);
      });
    },

    getStats() {
      return {
        uploadedCount,
        duplicateCount,
        pendingCount: queue.length + (processing ? 1 : 0),
        failedCount: failedChunks.length,
        failedChunks: [...failedChunks],
      };
    },
  };
}
