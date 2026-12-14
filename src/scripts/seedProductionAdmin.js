/**
 * Idempotent Production Administrative Data Seeder.
 * Seeds Permissions, System Roles, Global Settings, all 111 CSV Services,
 * and Administrative Staff accounts without inserting fake leads/clients/transactions.
 *
 * Usage on VPS:
 *   ADMIN_PASSWORD='<StrongPassword>' npm run seed:prod
 *   ADMIN_PASSWORD='<StrongPassword>' SEED_ADMIN_TEAM=true STAFF_PASSWORD='<StaffPassword>' npm run seed:prod
 */
const bcrypt = require('bcryptjs');
const readline = require('readline');
const mongoose = require('mongoose');
const { connectDatabase } = require('../config/db');
const { ensureCoreSeeds } = require('../services/seedService');
const User = require('../models/User');
const Role = require('../models/Role');
const Permission = require('../models/Permission');
const Service = require('../models/Service');
const Setting = require('../models/Setting');
const { ROLES } = require('../config/roles');
const { nextSequenceId } = require('../utils/idGenerator');

function promptInput(rl, question) {
  return new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
}

async function ensureUserAccount({ fullName, email, mobile, password, role, designation, department, reportingManager = null }) {
  const normalizedEmail = String(email).toLowerCase().trim();
  const existing = await User.findOne({ email: normalizedEmail });
  if (existing) {
    return { user: existing, created: false };
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const createdUser = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName,
    email: normalizedEmail,
    mobile,
    passwordHash,
    role,
    designation,
    department,
    reportingManager,
  });
  return { user: createdUser, created: true };
}

async function seedProductionAdmin({
  adminName = process.env.ADMIN_NAME || 'Virat Singh',
  adminEmail = process.env.ADMIN_EMAIL || 'superadmin@fundingbridge.co.in',
  adminMobile = process.env.ADMIN_MOBILE || '8510053500',
  adminPassword = process.env.ADMIN_PASSWORD || '',
  includeTeam = process.env.SEED_ADMIN_TEAM === 'true',
  staffPassword = process.env.STAFF_PASSWORD || '',
} = {}) {
  await ensureCoreSeeds();

  let resolvedAdminPassword = adminPassword;
  if (!resolvedAdminPassword && require.main === module) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    resolvedAdminPassword = await promptInput(rl, `Password for Super Admin (${adminEmail}, min 8 chars): `);
    rl.close();
  }

  if (!resolvedAdminPassword || resolvedAdminPassword.length < 8) {
    throw new Error('ADMIN_PASSWORD (minimum 8 characters) is required to seed administrative accounts.');
  }

  const superAdminRes = await ensureUserAccount({
    fullName: adminName,
    email: adminEmail,
    mobile: adminMobile,
    password: resolvedAdminPassword,
    role: ROLES.SUPER_ADMIN,
    designation: 'Managing Director',
    department: 'Executive',
  });

  const seededUsers = [
    {
      email: superAdminRes.user.email,
      role: superAdminRes.user.role,
      created: superAdminRes.created,
    },
  ];

  if (includeTeam) {
    const resolvedStaffPassword = staffPassword || resolvedAdminPassword;
    if (resolvedStaffPassword.length < 8) {
      throw new Error('STAFF_PASSWORD (minimum 8 characters) is required when SEED_ADMIN_TEAM=true.');
    }

    const adminRes = await ensureUserAccount({
      fullName: 'Ananya Verma',
      email: 'admin@fundingbridge.co.in',
      mobile: '9811011001',
      password: resolvedStaffPassword,
      role: ROLES.ADMIN,
      designation: 'Operations Head',
      department: 'Operations',
      reportingManager: superAdminRes.user._id,
    });

    const managerRes = await ensureUserAccount({
      fullName: 'Rohit Malhotra',
      email: 'manager@fundingbridge.co.in',
      mobile: '9811011002',
      password: resolvedStaffPassword,
      role: ROLES.SALES_MANAGER,
      designation: 'Senior Sales Manager',
      department: 'MSME Advisory',
      reportingManager: adminRes.user._id,
    });

    const exec1Res = await ensureUserAccount({
      fullName: 'Priya Sharma',
      email: 'exec1@fundingbridge.co.in',
      mobile: '9811011003',
      password: resolvedStaffPassword,
      role: ROLES.SALES_EXECUTIVE,
      designation: 'Funding Executive',
      department: 'MSME Advisory',
      reportingManager: adminRes.user._id,
    });

    const exec2Res = await ensureUserAccount({
      fullName: 'Karan Mehta',
      email: 'exec2@fundingbridge.co.in',
      mobile: '9811011004',
      password: resolvedStaffPassword,
      role: ROLES.SALES_EXECUTIVE,
      designation: 'Business Consultant',
      department: 'Registration & Digital',
      reportingManager: managerRes.user._id,
    });

    for (const r of [adminRes, managerRes, exec1Res, exec2Res]) {
      seededUsers.push({ email: r.user.email, role: r.user.role, created: r.created });
    }
  }

  const [permissionsCount, rolesCount, servicesCount, hasSettings] = await Promise.all([
    Permission.countDocuments(),
    Role.countDocuments(),
    Service.countDocuments(),
    Setting.exists({ key: 'global' }),
  ]);

  return {
    permissionsCount,
    rolesCount,
    servicesCount,
    hasGlobalSettings: Boolean(hasSettings),
    users: seededUsers,
  };
}

if (require.main === module) {
  (async () => {
    await connectDatabase();
    const summary = await seedProductionAdmin();
    console.log('Production administrative data seeded successfully:');
    console.log(JSON.stringify(summary, null, 2));
    await mongoose.disconnect();
    process.exit(0);
  })().catch(async (err) => {
    console.error('Production administrative seed failed:', err.message);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore disconnect errors on failure
    }
    process.exit(1);
  });
}

module.exports = { seedProductionAdmin };
