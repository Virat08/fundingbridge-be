const asyncHandler = require('../utils/asyncHandler');
const User = require('../models/User');
const Role = require('../models/Role');
const Permission = require('../models/Permission');
const { AppError } = require('../middleware/errorHandler');
const { logAudit } = require('../middleware/audit');
const { ROLES, normalizePermissions, SALES_EXEC_FORBIDDEN, SUPER_ADMIN_ONLY_PERMISSIONS } = require('../config/roles');
const { resolveUserPermissions } = require('../middleware/auth');

exports.getOverview = asyncHandler(async (_req, res) => {
  const [users, roles, permissions] = await Promise.all([
    User.find()
      .select('-passwordHash -refreshTokens -passwordResetTokenHash -passwordResetExpiresAt')
      .populate('reportingManager', 'fullName employeeId role')
      .sort({ role: 1, fullName: 1 })
      .lean(),
    Role.find().sort({ name: 1 }).lean(),
    Permission.find().sort({ module: 1, key: 1 }).lean(),
  ]);

  const enrichedUsers = await Promise.all(
    users.map(async (u) => ({
      ...u,
      effectivePermissions: await resolveUserPermissions(u),
    }))
  );

  res.json({
    success: true,
    data: {
      users: enrichedUsers,
      roles,
      permissions,
    },
  });
});

exports.reassignUser = asyncHandler(async (req, res) => {
  const { userId, reportingManager, role, status } = req.body;
  const target = await User.findById(userId);
  if (!target) throw new AppError('User not found', 404, 'NOT_FOUND');

  if (target._id.equals(req.user._id) && role && role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Super Admin cannot downgrade their own root account', 400, 'SELF_DOWNGRADE_BLOCKED');
  }
  if (reportingManager && String(reportingManager) === String(target._id)) {
    throw new AppError('User cannot report to themselves', 400, 'INVALID_MANAGER');
  }

  if (reportingManager !== undefined) target.reportingManager = reportingManager || null;
  if (role && Object.values(ROLES).includes(role)) target.role = role;
  if (status && ['active', 'inactive', 'suspended'].includes(status)) {
    target.status = status;
    if (status !== 'active') {
      target.tokenVersion = (target.tokenVersion || 0) + 1;
      target.refreshTokens = [];
    }
  }
  await target.save();

  await logAudit({
    req,
    action: 'HIERARCHY_REASSIGN',
    module: 'Hierarchy',
    targetType: 'User',
    targetId: target._id,
    summary: `Updated hierarchy for ${target.employeeId} (${target.fullName}): role=${target.role}, status=${target.status}`,
  });

  res.json({ success: true, data: target.toSafeJSON() });
});

exports.updateUserPermissions = asyncHandler(async (req, res) => {
  const target = await User.findById(req.params.id);
  if (!target) throw new AppError('User not found', 404, 'NOT_FOUND');
  if (target.role === ROLES.SUPER_ADMIN) {
    throw new AppError('Super Admin permissions are unrestricted and cannot be downgraded', 400, 'ROOT_PROTECTED');
  }

  let customPermissions = normalizePermissions(req.body.customPermissions || []);
  const deniedPermissions = normalizePermissions(req.body.deniedPermissions || []);

  if (target.role === ROLES.ADMIN) {
    customPermissions = customPermissions.filter((p) => !SUPER_ADMIN_ONLY_PERMISSIONS.has(p));
  } else if (target.role === ROLES.SALES_EXECUTIVE) {
    customPermissions = customPermissions.filter((p) => !SALES_EXEC_FORBIDDEN.has(p));
  }

  target.customPermissions = customPermissions;
  target.deniedPermissions = deniedPermissions;
  await target.save();

  const effectivePermissions = await resolveUserPermissions(target);

  await logAudit({
    req,
    action: 'UPDATE_USER_PERMISSIONS',
    module: 'Hierarchy',
    targetType: 'User',
    targetId: target._id,
    summary: `Updated delegated permissions for ${target.employeeId} (${target.fullName})`,
  });

  res.json({
    success: true,
    data: {
      ...target.toSafeJSON(),
      effectivePermissions,
    },
  });
});
