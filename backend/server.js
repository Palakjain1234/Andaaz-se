import http from 'node:http';
import { config } from './src/config/env.js';
import { createApp } from './src/app.js';
import { attachWebSocketServer } from './src/websocket/index.js';

const app = createApp();
const server = http.createServer(app);
const wss = attachWebSocketServer(server);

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
    `[server] Bedrock Region: ${config.bedrockRegion} (${config.bedrockRegionSource}) | Transport: ${config.bedrockTransport} | Model: ${config.novaModelId}`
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
