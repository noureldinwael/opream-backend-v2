'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { badRequest, AppError } = require('../utils/errors');

const ALLOWED_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/plain',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const KEY_PATTERN = /^[a-f0-9]{64}-[a-f0-9]{16}$/;

const root = () => path.resolve(config.storage.dir);

function keyPath(key) {
  if (!KEY_PATTERN.test(key)) throw badRequest('Invalid storage key', 'INVALID_KEY');
  return path.join(root(), 'materials', key);
}

// Stores a base64 payload under a random key. Files are private: never served statically.
function saveFile({ dataBase64, mimeType }) {
  if (!ALLOWED_MIME.has(mimeType)) throw badRequest(`File type not allowed: ${mimeType}`, 'UNSUPPORTED_TYPE');
  const buf = Buffer.from(String(dataBase64 || ''), 'base64');
  if (!buf.length) throw badRequest('Empty file', 'EMPTY_FILE');
  if (buf.length > config.storage.maxUploadBytes) throw new AppError(413, 'File exceeds the upload limit', 'FILE_TOO_LARGE');

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const key = `${sha256}-${crypto.randomBytes(8).toString('hex')}`;
  const dir = path.join(root(), 'materials');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyPath(key), buf, { mode: 0o600 });
  return { storageKey: key, sizeBytes: buf.length, sha256 };
}

function readFile(key) {
  return fs.readFileSync(keyPath(key));
}

function removeFile(key) {
  try {
    fs.unlinkSync(keyPath(key));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

// Files are downloadable only after a clean scan (or when scanning is explicitly disabled in dev)
function initialScanStatus() {
  return config.storage.scanMode === 'none' ? 'Skipped' : 'Pending';
}

module.exports = { saveFile, readFile, removeFile, initialScanStatus, ALLOWED_MIME };
