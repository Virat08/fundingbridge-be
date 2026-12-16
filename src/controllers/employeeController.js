const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const asyncHandler = require('../utils/asyncHandler');
const User = require('../models/User');
const Lead = require('../models/Lead');
const Client = require('../models/Client');
const Commission = require('../models/Commission');
const Attendance = require('../models/Attendance');
const { AppError } = require('../middleware/errorHandler');
const { nextSequenceId } = require('../utils/idGenerator');
const { logAudit } = require('../middleware/audit');
const { ROLES, ROLE_LEVELS, normalizePermissions } = require('../config/roles');
const { getTeamUserIds, hasCompanyWideScope } = require('../middleware/rbac');

exports.list = asyncHandler(async (req, res) => {
  const filter = {};
  if (!hasCompanyWideScope(req.user)) {
    if (req.user.role === ROLES.ADMIN || req.user.role === ROLES.SALES_MANAGER) {
      const teamIds = await getTeamUserIds(req.user);
      filter._id = { $in: teamIds };
    } else if (req.user.role === ROLES.SALES_EXECUTIVE) {
      filter._id = req.user._id;
    }
  }

  if (req.query.role) filter.role = req.query.role;
  if (req.query.status) filter.status = req.query.status;
  if (req.query.search) {
    const rx = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ fullName: rx }, { email: rx }, { employeeId: rx }, { mobile: rx }, { designation: rx }];
  }

  const items = await User.find(filter)
    .select('-passwordHash -refreshTokens -passwordResetTokenHash -passwordResetExpiresAt')
    .populate('reportingManager', 'fullName employeeId role')
    .sort({ createdAt: -1 })
    .lean();

  res.json({ success: true, data: items });
});

exports.listOptions = asyncHandler(async (_req, res) => {
  const items = await User.find({ status: 'active' })
    .select('_id employeeId fullName role designation')
    .sort({ fullName: 1 })
    .lean();
  res.json({ success: true, data: items });
});

exports.create = asyncHandler(async (req, res) => {
  const data = req.body;
  const requestedRole = data.role || ROLES.SALES_EXECUTIVE;

  // Strict hierarchy enforcement:
  // Only SUPER_ADMIN can create SUPER_ADMIN or ADMIN accounts
  if (req.user.role !== ROLES.SUPER_ADMIN) {
    if (requestedRole === ROLES.SUPER_ADMIN || requestedRole === ROLES.ADMIN) {
      throw new AppError(
        'Only Super Admin can create Admin or Super Admin accounts',
        403,
        'HIERARCHY_FORBIDDEN'
      );
    }
    if ((ROLE_LEVELS[requestedRole] ?? 3) <= (ROLE_LEVELS[req.user.role] ?? 3)) {
      throw new AppError('Cannot create a user with equal or higher role level', 403, 'HIERARCHY_FORBIDDEN');
    }
  }

  const email = data.email.toLowerCase().trim();
  const exists = await User.findOne({ email });
  if (exists) throw new AppError('An employee with this email already exists', 409, 'DUPLICATE_EMAIL');

  const employeeId = data.employeeId || (await nextSequenceId('employee', 'FB-EMP'));
  const passwordHash = await bcrypt.hash(data.password, 12);

  // If created by Admin/Manager, automatically bind to creator's organizational scope
  const reportingManager =
    req.user.role === ROLES.SUPER_ADMIN
      ? data.reportingManager || null
      : req.user._id;

  const user = await User.create({
    employeeId,
    fullName: data.fullName,
    email,
    mobile: data.mobile,
    passwordHash,
    role: requestedRole,
    designation: data.designation || (requestedRole === ROLES.ADMIN ? 'Operations Admin' : 'Business Consultant'),
    department: data.department || 'Sales & Advisory',
    joiningDate: data.joiningDate || new Date(),
    salary: Number(data.salary || 0),
    commissionStructure: data.commissionStructure || { type: 'default' },
    reportingManager,
    status: data.status || 'active',
  });

  await logAudit({
    req,
    action: 'CREATE_EMPLOYEE',
    module: 'Employees',
    targetType: 'User',
    targetId: user._id,
    summary: `Created employee ${user.employeeId} (${user.fullName}, ${user.role})`,
  });

  res.status(201).json({ success: true, data: user.toSafeJSON() });
});

exports.getProfile = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid employee ID', 400);
  if (req.user.role === ROLES.SALES_EXECUTIVE && String(req.params.id) !== String(req.user._id)) {
    throw new AppError('Sales Executives can only view their own profile', 403, 'FORBIDDEN');
  }
  if ((req.user.role === ROLES.ADMIN || req.user.role === ROLES.SALES_MANAGER) && !hasCompanyWideScope(req.user)) {
    const teamIds = (await getTeamUserIds(req.user)).map(String);
    if (!teamIds.includes(String(req.params.id))) {
      throw new AppError('Employee is outside your authorized organizational scope', 403, 'OWNERSHIP_FORBIDDEN');
    }
  }

  const employee = await User.findById(req.params.id)
    .select('-passwordHash -refreshTokens')
    .populate('reportingManager', 'fullName employeeId role')
    .lean();
  if (!employee) throw new AppError('Employee not found', 404);

  const [leads, clients, commissions, attendance] = await Promise.all([
    Lead.find({ assignedTo: employee._id, isDeleted: false }).select('leadId businessName status leadCreationDate').sort({ createdAt: -1 }).limit(50).lean(),
    Client.find({ assignedTo: employee._id }).select('clientId clientName totalAgreedFees totalAmountPaid outstandingAmount').lean(),
    Commission.find({ employee: employee._id }).sort({ createdAt: -1 }).limit(50).lean(),
    Attendance.find({ employee: employee._id }).sort({ dateKey: -1 }).limit(31).lean(),
  ]);

  const convertedCount = leads.filter((l) => l.status === 'Converted').length;
  res.json({
    success: true,
    data: {
      employee,
      stats: {
        totalLeads: leads.length,
        convertedLeads: convertedCount,
        conversionRate: leads.length > 0 ? Math.round((convertedCount / leads.length) * 1000) / 10 : 0,
        clientsCount: clients.length,
        totalCommissions: commissions.reduce((s, c) => s + c.amount, 0),
      },
      leads,
      clients,
      commissions,
      attendance,
    },
  });
});

exports.update = asyncHandler(async (req, res) => {
  const emp = await User.findById(req.params.id);
  if (!emp) throw new AppError('Employee not found', 404);

  // Hierarchy protections:
  if (req.user.role !== ROLES.SUPER_ADMIN) {
    if (emp.role === ROLES.SUPER_ADMIN || emp.role === ROLES.ADMIN) {
      throw new AppError('Only Super Admin can modify Admin or Super Admin accounts', 403, 'HIERARCHY_FORBIDDEN');
    }
    if (!hasCompanyWideScope(req.user) && String(emp.reportingManager) !== String(req.user._id)) {
      throw new AppError('You can only manage employees within your assigned team', 403, 'OWNERSHIP_FORBIDDEN');
    }
    if (req.body.role && req.body.role !== emp.role) {
      throw new AppError('Only Super Admin can change employee roles', 403, 'HIERARCHY_FORBIDDEN');
    }
    if (req.body.reportingManager && String(req.body.reportingManager) !== String(emp.reportingManager)) {
      throw new AppError('Only Super Admin can change reporting relationships', 403, 'HIERARCHY_FORBIDDEN');
    }
    // Lower roles cannot grant permissions they do not possess
    if (Array.isArray(req.body.customPermissions)) {
      const callerPerms = new Set(req.user.permissions || []);
      const requested = normalizePermissions(req.body.customPermissions);
      if (requested.some((p) => !callerPerms.has(p))) {
        throw new AppError('Privilege escalation blocked: cannot grant permissions you do not hold', 403, 'ESCALATION_FORBIDDEN');
      }
    }
  }

  const allowed = [
    'fullName',
    'mobile',
    'designation',
    'department',
    'joiningDate',
    'salary',
    'commissionStructure',
    'status',
    'customPermissions',
    'deniedPermissions',
  ];
  if (req.user.role === ROLES.SUPER_ADMIN) {
    allowed.push('reportingManager', 'role');
  }

  for (const field of allowed) {
    if (req.body[field] !== undefined) {
      emp[field] = req.body[field];
    }
  }
  if (req.body.status && req.body.status !== 'active') {
    emp.tokenVersion = (emp.tokenVersion || 0) + 1;
    emp.refreshTokens = [];
  }
  await emp.save();

  await logAudit({
    req,
    action: 'UPDATE_EMPLOYEE',
    module: 'Employees',
    targetType: 'User',
    targetId: emp._id,
    summary: `Updated employee ${emp.employeeId} (${emp.fullName})`,
  });

  res.json({ success: true, data: emp.toSafeJSON() });
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const emp = await User.findById(req.params.id).select('+passwordHash');
  if (!emp) throw new AppError('Employee not found', 404);

  if (req.user.role !== ROLES.SUPER_ADMIN) {
    if (emp.role === ROLES.SUPER_ADMIN || emp.role === ROLES.ADMIN) {
      throw new AppError('Only Super Admin can reset Admin or Super Admin passwords', 403, 'HIERARCHY_FORBIDDEN');
    }
    if (!hasCompanyWideScope(req.user) && String(emp.reportingManager) !== String(req.user._id)) {
      throw new AppError('Cannot reset password for employee outside your team', 403, 'OWNERSHIP_FORBIDDEN');
    }
  }

  emp.passwordHash = await bcrypt.hash(req.body.newPassword, 12);
  emp.tokenVersion = (emp.tokenVersion || 0) + 1;
  emp.refreshTokens = [];
  await emp.save();

  await logAudit({
    req,
    action: 'ADMIN_RESET_PASSWORD',
    module: 'Employees',
    targetType: 'User',
    targetId: emp._id,
    summary: `Reset password for employee ${emp.employeeId}`,
  });

  res.json({ success: true, message: 'Employee password reset successfully' });
});
