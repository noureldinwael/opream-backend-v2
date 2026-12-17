'use strict';

// Realtime hub. Two transports share one publish():
//  - Server-Sent Events (GET /api/realtime/stream)
//  - WebSocket (/api/ws, see wsServer.js)
// Each user may hold a few open connections; events are only written to the targeted users.
// In-process only: with several instances, put a broker (Redis pub/sub) behind publish().
const MAX_STREAMS_PER_USER = 5;
const HEARTBEAT_MS = 25000;
const WS_OPEN = 1;
const streams = new Map(); // userId -> Set<{ res, timer }>
const sockets = new Map(); // userId -> Set<WebSocket>

function frame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function subscribe(userId, req, res) {
  const key = String(userId);
  const set = streams.get(key) || new Set();
  if (set.size >= MAX_STREAMS_PER_USER) return false;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(frame('ready', { ok: true }));
  const timer = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  if (timer.unref) timer.unref();
  const entry = { res, timer };
  set.add(entry);
  streams.set(key, set);
  req.on('close', () => {
    clearInterval(timer);
    set.delete(entry);
    if (!set.size) streams.delete(key);
  });
  return true;
}

function registerSocket(userId, ws) {
  const key = String(userId);
  const set = sockets.get(key) || new Set();
  set.add(ws);
  sockets.set(key, set);
}

function unregisterSocket(userId, ws) {
  const key = String(userId);
  const set = sockets.get(key);
  if (!set) return;
  set.delete(ws);
  if (!set.size) sockets.delete(key);
}

function socketCount(userId) {
  return sockets.get(String(userId))?.size || 0;
}

function publish(userIds, event, data) {
  const payload = JSON.stringify({ event, data });
  for (const id of new Set((userIds || []).map(String))) {
    for (const { res } of streams.get(id) || []) res.write(frame(event, data));
    for (const ws of sockets.get(id) || []) {
      if (ws.readyState === WS_OPEN) ws.send(payload);
    }
  }
}

function connectionCount() {
  let n = 0;
  for (const s of streams.values()) n += s.size;
  for (const s of sockets.values()) n += s.size;
  return n;
}

module.exports = {
  subscribe, publish, frame, connectionCount, MAX_STREAMS_PER_USER,
  registerSocket, unregisterSocket, socketCount,
};
