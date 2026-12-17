'use strict';

const { subscribe, MAX_STREAMS_PER_USER } = require('../services/realtime');

// GET /api/realtime/stream  (Server-Sent Events)
// Events: notification, message, ticket. Payloads carry ids only; bodies are fetched through the access-checked API.
const streamEvents = (req, res) => {
  if (!subscribe(req.actor.id, req, res)) {
    return res.status(429).json({ error: { code: 'STREAM_LIMIT', message: `At most ${MAX_STREAMS_PER_USER} open streams per user` } });
  }
  return undefined;
};

module.exports = { streamEvents };
