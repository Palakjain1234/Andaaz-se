import {
  TranscribeStreamingClient,
  StartStreamTranscriptionCommand,
} from '@aws-sdk/client-transcribe-streaming';

const MAX_BUFFERED_CHUNKS = 200;

/**
 * Creates a small async queue bridging incoming WebSocket PCM buffers
 * to the AsyncIterable AudioStream required by Amazon Transcribe Streaming.
 */
function createAudioChunkQueue() {
  const buffer = [];
  let closed = false;
  let waitingResolve = null;

  return {
    push(chunk) {
      if (closed) return;
      const uint8 =
        chunk instanceof Uint8Array
          ? chunk
          : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);

      if (uint8.byteLength === 0) return;

      if (waitingResolve) {
        const resolve = waitingResolve;
        waitingResolve = null;
        resolve(uint8);
        return;
      }

      if (buffer.length >= MAX_BUFFERED_CHUNKS) {
        buffer.shift();
      }
      buffer.push(uint8);
    },

    close() {
      if (closed) return;
      closed = true;
      if (waitingResolve) {
        const resolve = waitingResolve;
        waitingResolve = null;
        resolve(null);
      }
    },

    async next() {
      if (buffer.length > 0) {
        return buffer.shift();
      }
      if (closed) {
        return null;
      }
      return new Promise((resolve) => {
        waitingResolve = resolve;
      });
    },
  };
}

function formatAwsError(err) {
  if (!err) {
    return {
      code: 'TRANSCRIBE_ERROR',
      message: 'An unknown error occurred with Amazon Transcribe.',
    };
  }

  const name = err.name || 'TranscribeError';
  if (name === 'CredentialsProviderError') {
    return {
      code: name,
      message:
        'AWS credentials could not be resolved. Verify your local AWS CLI configuration.',
    };
  }
  if (name === 'UnrecognizedClientException' || name === 'AccessDeniedException') {
    return {
      code: name,
      message:
        'AWS rejected the request. Check your AWS credentials and transcribe:StartStreamTranscription permissions.',
    };
  }

  return {
    code: name,
    message: err.message || 'Amazon Transcribe streaming failed.',
  };
}

/**
 * Starts an Amazon Transcribe Streaming session for a single connected client.
 * Uses the AWS SDK default credential provider chain (no hardcoded credentials).
 */
export function createTranscribeSession({
  region,
  languageCode = 'hi-IN',
  sampleRateHertz = 16000,
  onReady,
  onTranscript,
  onError,
  onEnd,
}) {
  const resolvedRegion = region?.trim() || process.env.AWS_REGION?.trim();
  if (!resolvedRegion) {
    throw new Error(
      'AWS_REGION is not configured. Set AWS_REGION in backend/.env.'
    );
  }

  const client = new TranscribeStreamingClient({ region: resolvedRegion });
  const queue = createAudioChunkQueue();
  const abortController = new AbortController();
  let stoppedByClient = false;

  async function* audioStreamGenerator() {
    while (true) {
      const chunk = await queue.next();
      if (chunk === null) {
        break;
      }
      yield {
        AudioEvent: {
          AudioChunk: chunk,
        },
      };
    }
  }

  const runPromise = (async () => {
    try {
      const command = new StartStreamTranscriptionCommand({
        LanguageCode: languageCode,
        MediaEncoding: 'pcm',
        MediaSampleRateHertz: sampleRateHertz,
        AudioStream: audioStreamGenerator(),
      });

      const response = await client.send(command, {
        abortSignal: abortController.signal,
      });

      onReady?.();

      if (!response.TranscriptResultStream) {
        throw new Error('Amazon Transcribe did not return a transcript stream.');
      }

      for await (const event of response.TranscriptResultStream) {
        if (stoppedByClient) break;

        if (event.TranscriptEvent?.Transcript?.Results) {
          for (const result of event.TranscriptEvent.Transcript.Results) {
            const alt = result.Alternatives?.[0];
            const text = alt?.Transcript?.trim() || '';
            if (!text) continue;

            const rawItems = Array.isArray(alt?.Items) ? alt.Items : [];
            const items = rawItems
              .filter((item) => item && typeof item.Content === 'string')
              .map((item) => ({
                content: item.Content,
                type: item.Type || 'pronunciation',
                startTime:
                  typeof item.StartTime === 'number' &&
                  Number.isFinite(item.StartTime)
                    ? item.StartTime
                    : null,
                endTime:
                  typeof item.EndTime === 'number' &&
                  Number.isFinite(item.EndTime)
                    ? item.EndTime
                    : null,
                confidence:
                  typeof item.Confidence === 'number' ? item.Confidence : null,
              }));

            onTranscript?.({
              resultId: result.ResultId,
              isPartial: Boolean(result.IsPartial),
              text,
              startTime:
                typeof result.StartTime === 'number' &&
                Number.isFinite(result.StartTime)
                  ? result.StartTime
                  : null,
              endTime:
                typeof result.EndTime === 'number' &&
                Number.isFinite(result.EndTime)
                  ? result.EndTime
                  : null,
              items,
            });
          }
          continue;
        }

        const streamError =
          event.BadRequestException ||
          event.LimitExceededException ||
          event.InternalFailureException ||
          event.ConflictException ||
          event.ServiceUnavailableException;

        if (streamError) {
          onError?.({
            code: streamError.name || 'TranscribeStreamException',
            message:
              streamError.Message ||
              streamError.message ||
              'Amazon Transcribe reported a stream error.',
          });
          break;
        }
      }
    } catch (err) {
      if (stoppedByClient || err?.name === 'AbortError') {
        return;
      }
      onError?.(formatAwsError(err));
    } finally {
      queue.close();
      client.destroy();
      onEnd?.();
    }
  })();

  return {
    pushAudioChunk(chunk) {
      queue.push(chunk);
    },
    close() {
      queue.close();
    },
    abort() {
      stoppedByClient = true;
      queue.close();
      abortController.abort();
    },
    done: runPromise,
  };
}
