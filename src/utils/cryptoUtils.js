const crypto = require('crypto');
const fs = require('fs');
const env = require('../config/env');

const ALGORITHM = 'aes-256-gcm';

function getKeyBuffer() {
  const hex = env.DOCUMENT_ENCRYPTION_KEY;
  if (/^[0-9a-fA-F]{64}$/.test(hex)) {
    return Buffer.from(hex, 'hex');
  }
  return crypto.createHash('sha256').update(hex).digest();
}

function encryptBuffer(buffer) {
  const key = getKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Format: [12 bytes IV][16 bytes AuthTag][Encrypted Payload]
  return Buffer.concat([iv, authTag, encrypted]);
}

function decryptBuffer(payload) {
  const key = getKeyBuffer();
  const iv = payload.subarray(0, 12);
  const authTag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

async function encryptFileToVault(sourceBuffer, destPath) {
  const encrypted = encryptBuffer(sourceBuffer);
  await fs.promises.writeFile(destPath, encrypted);
}

async function decryptFileFromVault(filePath) {
  const payload = await fs.promises.readFile(filePath);
  return decryptBuffer(payload);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function generateRandomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = {
  encryptBuffer,
  decryptBuffer,
  encryptFileToVault,
  decryptFileFromVault,
  sha256,
  generateRandomToken,
};
