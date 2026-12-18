import express from 'express';
import cors from 'cors';
import { config } from './config/env.js';
import healthRouter from './routes/health.js';
import visualAnalysisRouter from './routes/visualAnalysis.js';
import sessionsRouter from './routes/sessions.js';

export function createApp() {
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

  app.use(express.json({ limit: '10mb' }));

  app.use('/', healthRouter);
  app.use('/api/visual', visualAnalysisRouter);
  app.use('/api/sessions', sessionsRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err, _req, res, _next) => {
    if (err.message?.startsWith('Origin not allowed')) {
      res.status(403).json({ error: err.message });
      return;
    }

    const statusCode = err.statusCode || err.status || 500;
    const exposeMessage =
      (statusCode >= 400 && statusCode < 500) || Boolean(err.code);
    res.status(statusCode).json({
      error: exposeMessage ? err.message : 'Internal server error',
      ...(err.code ? { code: err.code } : {}),
    });
  });

  return app;
}
