'use strict';

const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const config = require('../config');
const User = require('../models/User');
const logger = require('../utils/logger');
const { registerSocket, unregisterSocket, socketCount } = require('./realtime');

// WebSocket endpoint for chat events, mounted at /api/ws.
// Auth is the first message, not the URL, so the access token never lands in proxy or server logs:
//   client -> { "type": "auth", "token": "<access token>" }
//   server -> { "event": "ready", "data": { "ok": true } }
// After that the server pushes the same events as the SSE stream: notification, message, ticket.
// Clients still send messages through the REST API, so access checks stay in one place.
const PATH = '/api/ws';
const HEARTBEAT_MS = 25000;

function attachWebSocket(httpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== PATH) return socket.destroy();
    return wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    let userId = null;
    const authTimer = setTimeout(() => ws.close(4001, 'auth timeout'), config.websocket.authTimeoutMs);
    const heartbeat = setInterval(() => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      return ws.ping();
    }, HEARTBEAT_MS);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    const cleanup = () => {
      clearTimeout(authTimer);
      clearInterval(heartbeat);
      if (userId) unregisterSocket(userId, ws);
    };
    ws.on('close', cleanup);
    ws.on('error', (err) => logger.warn('ws_error', { message: err.message }));

    ws.on('message', async (raw) => {
      if (userId) return; // already authenticated; the channel is server-to-client only
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch (err) {
        return ws.close(4002, 'invalid message');
      }
      if (msg.type !== 'auth' || typeof msg.token !== 'string') return ws.close(4002, 'auth required');
      try {
        const claims = jwt.verify(msg.token, config.jwt.accessSecret, { algorithms: ['HS256'] });
        if (claims.typ !== 'access') throw new Error('wrong token type');
        const user = await User.findById(claims.sub).select('status').lean();
        if (!user || user.status !== 'Active') throw new Error('inactive account');
        if (socketCount(String(user._id)) >= config.websocket.maxSocketsPerUser) return ws.close(4029, 'too many connections');
        userId = String(user._id);
        clearTimeout(authTimer);
        registerSocket(userId, ws);
        return ws.send(JSON.stringify({ event: 'ready', data: { ok: true } }));
      } catch (err) {
        return ws.close(4001, 'unauthorized');
      }
    });
    return undefined;
  });

  logger.info('websocket ready', { path: PATH });
  return wss;
}

module.exports = { attachWebSocket, PATH };
