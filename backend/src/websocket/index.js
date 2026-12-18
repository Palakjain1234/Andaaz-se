import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config/env.js';
import { createTranscribeSession } from '../services/transcribeService.js';
import { defaultVideoSessionStore } from '../services/videoSessionService.js';

function safeSendJson(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

/**
 * Attaches the /ws/transcribe WebSocket endpoint to the HTTP server.
 * Streams 16 kHz mono 16-bit signed little-endian PCM chunks from the browser
 * to Amazon Transcribe Streaming (hi-IN) and relays partial & final transcripts.
 */
export function attachWebSocketServer(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws/transcribe',
  });

  wss.on('connection', (socket, req) => {
    let sessionId = null;
    let offsetSec = 0;
    try {
      const parsedUrl = new URL(req?.url || '/ws/transcribe', 'http://localhost');
      sessionId = parsedUrl.searchParams.get('sessionId')?.trim() || null;
      const rawOffset = Number.parseFloat(
        parsedUrl.searchParams.get('offsetSec') || '0'
      );
      if (Number.isFinite(rawOffset) && rawOffset > 0) {
        offsetSec = rawOffset;
      }
    } catch {
      sessionId = null;
      offsetSec = 0;
    }

    console.log(
      `[ws/transcribe] Client connected${sessionId ? ` (session: ${sessionId}, offset: ${offsetSec}s)` : ''}`
    );
    let chunkCount = 0;

    safeSendJson(socket, {
      type: 'status',
      status: 'connecting',
      message: 'Connecting to Amazon Transcribe Streaming...',
    });

    const session = createTranscribeSession({
      region: config.awsRegion,
      languageCode: 'hi-IN',
      sampleRateHertz: 16000,
      onReady() {
        console.log(
          `[ws/transcribe] Amazon Transcribe stream ready (region: ${config.awsRegion}, lang: hi-IN)`
        );
        safeSendJson(socket, {
          type: 'status',
          status: 'connected',
          message: 'Connected to Amazon Transcribe Streaming.',
        });
      },
      onTranscript(result) {
        const shiftedResult =
          offsetSec > 0
            ? {
                ...result,
                startTime:
                  typeof result.startTime === 'number'
                    ? Number((result.startTime + offsetSec).toFixed(3))
                    : result.startTime,
                endTime:
                  typeof result.endTime === 'number'
                    ? Number((result.endTime + offsetSec).toFixed(3))
                    : result.endTime,
                items: Array.isArray(result.items)
                  ? result.items.map((it) => ({
                      ...it,
                      startTime:
                        typeof it.startTime === 'number'
                          ? Number((it.startTime + offsetSec).toFixed(3))
                          : it.startTime,
                      endTime:
                        typeof it.endTime === 'number'
                          ? Number((it.endTime + offsetSec).toFixed(3))
                          : it.endTime,
                    }))
                  : [],
              }
            : result;

        if (!shiftedResult.isPartial) {
          console.log(`[ws/transcribe] Final transcript: ${shiftedResult.text}`);
          // Automatically persist verbatim finalized transcripts into the session store
          if (sessionId) {
            defaultVideoSessionStore
              .appendTranscriptSegment(sessionId, {
                id: shiftedResult.resultId,
                text: shiftedResult.text,
                startTime: shiftedResult.startTime,
                endTime: shiftedResult.endTime,
                items: shiftedResult.items || [],
              })
              .catch((err) => {
                console.warn(
                  `[ws/transcribe] Could not persist transcript for ${sessionId}:`,
                  err.message
                );
              });
          }
        }
        safeSendJson(socket, {
          type: 'transcript',
          ...shiftedResult,
        });
      },
      onError(err) {
        console.error(
          `[ws/transcribe] Transcribe error (${err.code}):`,
          err.message
        );
        safeSendJson(socket, {
          type: 'error',
          code: err.code,
          message: err.message,
        });
      },
      onEnd() {
        console.log(
          `[ws/transcribe] Transcribe session ended (chunks received: ${chunkCount})`
        );
        safeSendJson(socket, {
          type: 'status',
          status: 'disconnected',
          message: 'Transcription session ended.',
        });
      },
    });

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        chunkCount += 1;
        if (chunkCount === 1) {
          console.log(
            `[ws/transcribe] First PCM audio chunk received (${data.length} bytes)`
          );
        }
        session.pushAudioChunk(data);
        return;
      }

      try {
        const payload = JSON.parse(data.toString());
        if (payload?.type === 'stop') {
          session.close();
        } else if (payload?.type === 'ping') {
          safeSendJson(socket, { type: 'pong' });
        }
      } catch {
        safeSendJson(socket, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Invalid JSON control message.',
        });
      }
    });

    socket.on('close', () => {
      console.log('[ws/transcribe] Client disconnected');
      session.abort();
    });

    socket.on('error', (err) => {
      console.error('[ws/transcribe] Socket error:', err.message);
      session.abort();
    });
  });

  return wss;
}
