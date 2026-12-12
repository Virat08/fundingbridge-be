const mongoose = require('mongoose');
const env = require('./env');

let isTransactionSupported = null;

async function connectDatabase(uri = env.MONGODB_URI) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, {
    autoIndex: true,
    serverSelectionTimeoutMS: 10000,
  });
  await detectTransactionSupport();
  return mongoose.connection;
}

async function detectTransactionSupport() {
  try {
    const admin = mongoose.connection.db.admin();
    const info = await admin.command({ hello: 1 });
    isTransactionSupported = Boolean(info.setName || info.msg === 'isdbgrid');
  } catch {
    isTransactionSupported = false;
  }
  return isTransactionSupported;
}

/**
 * Runs a callback inside a MongoDB transaction if the connected topology supports
 * replica-set transactions, or falls back cleanly on standalone dev instances.
 */
async function withOptionalTransaction(fn) {
  if (isTransactionSupported === null) {
    await detectTransactionSupport();
  }
  if (!isTransactionSupported) {
    return fn(null);
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  connectDatabase,
  detectTransactionSupport,
  withOptionalTransaction,
  getTransactionSupport: () => isTransactionSupported,
};
