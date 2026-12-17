'use strict';

const express = require('express');
const cors = require('cors');
const config = require('./config');
const { requestId, securityHeaders } = require('./middlewares/security');
const { notFoundHandler, errorHandler } = require('./middlewares/errorHandler');
const routes = require('./routes');
const { rateLimit } = require('./middlewares/rateLimit');

// Factory so tests can build the app without listening on a port.
function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy ? 1 : false);
  app.use(requestId);
  app.use(securityHeaders);
  app.use(cors({ origin: config.corsOrigins.length ? config.corsOrigins : false, credentials: true }));
  // Material uploads arrive base64-encoded, so their route gets a larger body limit.
  app.use((req, res, next) => (req.path.startsWith('/api/materials') ? express.json({ limit: '40mb' })(req, res, next) : express.json({ limit: '1mb' })(req, res, next)));
  app.get('/health', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.json({
    message: 'مرحباً بكم في Opream API — السيرفر شغال 🎉 / Welcome to the Opream API, the server is running.',
    service: 'opream-backend',
    environment: config.env,
    endpoints: { api: '/api', health: '/health', realtime: '/api/realtime/stream', websocket: '/api/ws' },
  }));
  app.use('/api', rateLimit({ windowMs: 60_000, max: config.rateLimit.apiMax, name: 'api' }));
  app.use('/api', routes);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
