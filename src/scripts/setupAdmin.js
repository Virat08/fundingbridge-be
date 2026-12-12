/**
 * Production-safe Super Admin setup CLI.
 * Usage:
 *   ADMIN_EMAIL=admin@fundingbridge.co.in ADMIN_PASSWORD='YourStrongPassword' ADMIN_NAME='Super Admin' npm run setup:admin
 */
const bcrypt = require('bcryptjs');
const readline = require('readline');
const { connectDatabase } = require('../config/db');
const { ensureCoreSeeds } = require('../services/seedService');
const User = require('../models/User');
const { nextSequenceId } = require('../utils/idGenerator');
const { ROLES } = require('../config/roles');

function ask(rl, question) {
  return new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
}

async function run() {
  await connectDatabase();
  await ensureCoreSeeds();

  let fullName = process.env.ADMIN_NAME;
  let email = process.env.ADMIN_EMAIL;
  let mobile = process.env.ADMIN_MOBILE;
  let password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    fullName = fullName || (await ask(rl, 'Super Admin Full Name: '));
    email = email || (await ask(rl, 'Super Admin Email: '));
    mobile = mobile || (await ask(rl, 'Super Admin Mobile (10 digits): '));
    password = password || (await ask(rl, 'Super Admin Password (min 8 chars): '));
    rl.close();
  }

  if (!email || !password || password.length < 8) {
    throw new Error('Valid email and password (min 8 chars) are required.');
  }

  const existing = await User.findOne({ email: email.toLowerCase() });
  if (existing) {
    console.log(`User with email ${email} already exists (role: ${existing.role}).`);
    process.exit(0);
  }

  const employeeId = await nextSequenceId('employee', 'FB-EMP');
  const passwordHash = await bcrypt.hash(password, 12);
  const admin = await User.create({
    employeeId,
    fullName: fullName || 'Virat Singh',
    email: email.toLowerCase(),
    mobile: mobile || '8510053500',
    passwordHash,
    role: ROLES.SUPER_ADMIN,
    designation: 'Director & Super Admin',
    department: 'Executive Management',
    status: 'active',
  });

  console.log(`Super Admin created: ${admin.employeeId} (${admin.email})`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
