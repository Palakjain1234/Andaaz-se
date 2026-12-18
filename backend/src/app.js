import express from 'express';
import cors from 'cors';
import { config } from './config/env.js';
import healthRouter from './routes/health.js';
import videoSessionsRouter from './routes/videoSessions.js';

export function createApp({ videoRouter = videoSessionsRouter } = {}) {
  const app = express();

  app.use(
    cors({
      origin(origin, callback) {
        // Allow requests without an Origin header (e.g., curl, health checks)
        if (!origin || config.frontendOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error(`Origin not allowed by CORS: ${origin}`));
      },
      credentials: true,
    })
  );

  app.use(express.json());

  app.use('/', healthRouter);
  app.use('/api/video-sessions', videoRouter);
  // Backward-compatible alias for PR #1 /api/sessions/:sessionId/follow-ups & doubts endpoints
  app.use('/api/sessions', videoRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err, _req, res, _next) => {
    const statusCode = err.message?.startsWith('Origin not allowed') ? 403 : 500;
    res.status(statusCode).json({
      error: statusCode === 403 ? err.message : 'Internal server error',
    });
  });

  return app;
}
