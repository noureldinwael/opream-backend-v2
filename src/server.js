'use strict';
const dns = require('dns');
dns.setServers(['8.8.8.8', '8.8.4.4']);
const mongoose = require('mongoose');
const config = require('./config');
const logger = require('./utils/logger');
const { createApp } = require('./app');
const jobs = require('./jobs');
const { seedAdminIfNeeded } = require('./services/bootstrap');
const { attachWebSocket } = require('./services/wsServer');

// Printed once on startup so the team sees the server is up.
function printWelcome(port) {
  const lines = [
    '',
    '  ======================================================',
    '   مرحباً بكم في Opream Backend - السيرفر شغال',
    '   Welcome to the Opream Backend - the server is running',
    '  ======================================================',
    `    Environment : ${config.env}`,
    `    Port        : ${port}`,
    `    REST API    : http://localhost:${port}/api`,
    `    Health      : http://localhost:${port}/health`,
    `    WebSocket   : ws://localhost:${port}/api/ws`,
    '',
  ];
  // eslint-disable-next-line no-console
  console.log(lines.join('\n'));
}

async function main() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  await mongoose.connect(config.mongoUri, { autoIndex: config.env !== 'production' });
  logger.info('database connected');
  await seedAdminIfNeeded();
  jobs.start();
  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info(`listening on ${config.port}`);
    printWelcome(config.port);
  });
  attachWebSocket(server);
  const shutdown = async (signal) => {
    logger.info(`${signal} received, shutting down`);
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('startup failed', { message: err.message });
  process.exit(1);
});
