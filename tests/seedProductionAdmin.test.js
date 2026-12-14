const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.NODE_ENV = 'test';
process.env.STORAGE_PROVIDER = 'local';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_key_for_seed_suite_12345';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_seed_suite_12345';
process.env.DOCUMENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { connectDatabase } = require('../src/config/db');
const { seedProductionAdmin } = require('../src/scripts/seedProductionAdmin');
const User = require('../src/models/User');

let replSet;

test.before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replSet.getUri());
});

test.after(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

test('SEED-01: seedProductionAdmin idempotently seeds core administrative data and team', async () => {
  await assert.rejects(() => seedProductionAdmin({ adminPassword: '' }), /ADMIN_PASSWORD/);

  const first = await seedProductionAdmin({
    adminPassword: 'ProdStrongPass@2026',
    includeTeam: true,
    staffPassword: 'StaffStrongPass@2026',
  });

  assert.equal(first.rolesCount, 4);
  assert.equal(first.servicesCount, 111);
  assert.equal(first.hasGlobalSettings, true);
  assert.ok(first.permissionsCount > 0);
  assert.equal(first.users.length, 5);
  assert.equal(first.users.every((u) => u.created === true), true);

  // Re-running must be idempotent and never duplicate records
  const second = await seedProductionAdmin({
    adminPassword: 'ProdStrongPass@2026',
    includeTeam: true,
    staffPassword: 'StaffStrongPass@2026',
  });

  assert.equal(second.servicesCount, 111);
  assert.equal(second.users.every((u) => u.created === false), true);
  assert.equal(await User.countDocuments(), 5);
});
