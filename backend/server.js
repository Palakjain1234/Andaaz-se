import http from 'node:http';
import { config } from './src/config/env.js';
import { createApp } from './src/app.js';
import { attachWebSocketServer } from './src/websocket/index.js';
import { defaultVideoSessionStore } from './src/services/videoSessionService.js';

const app = createApp();
const server = http.createServer(app);
const wss = attachWebSocketServer(server);

defaultVideoSessionStore
  .cleanupAbandonedSessions()
  .then((removed) => {
    if (removed.length > 0) {
      console.log(
        `[video] Cleaned up ${removed.length} abandoned temporary video session(s).`
      );
    }
  })
  .catch((err) => {
    console.warn('[video] Startup cleanup warning:', err.message);
  });

server.listen(config.port, () => {
  console.log(
    `[server] Andaaz Se backend listening on http://localhost:${config.port}`
  );
  console.log(
    `[server] Transcribe WebSocket endpoint: ws://localhost:${config.port}/ws/transcribe`
  );
  console.log(
    `[server] Resolved AWS Region: ${config.awsRegion} (${config.awsRegionSource})`
  );
  console.log(
    `[server] Allowed CORS origins: ${config.frontendOrigins.join(', ')}`
  );
});

function shutdown(signal) {
  console.log(`[server] Received ${signal}. Shutting down gracefully...`);
  wss.close(() => {
    server.close(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
