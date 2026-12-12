const mongoose = require('mongoose');
const User = require('../models/User');
const { ROLES, PERMISSIONS, DOT_TO_COLON } = require('../config/roles');
const { AppError } = require('./errorHandler');

function authorize(...requiredPermissions) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401, 'AUTH_REQUIRED'));
    }
    if (req.user.role === ROLES.SUPER_ADMIN) {
      return next();
    }
    const userPerms = new Set(req.user.permissions || []);
    const hasAll = requiredPermissions.every((p) => userPerms.has(DOT_TO_COLON[p] || p));
    if (!hasAll) {
      return next(
        new AppError(
          `Access denied. Missing required permission: ${requiredPermissions.join(', ')}`,
          403,
          'FORBIDDEN'
        )
      );
    }
    return next();
  };
}

function authorizeAny(...requiredPermissions) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401, 'AUTH_REQUIRED'));
    }
    if (req.user.role === ROLES.SUPER_ADMIN) {
      return next();
    }
    const userPerms = new Set(req.user.permissions || []);
    const hasOne = requiredPermissions.some((p) => userPerms.has(DOT_TO_COLON[p] || p));
    if (!hasOne) {
      return next(new AppError('Access denied for your role/permissions.', 403, 'FORBIDDEN'));
    }
    return next();
  };
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401, 'AUTH_REQUIRED'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError('Role not authorized for this resource.', 403, 'ROLE_FORBIDDEN'));
    }
    return next();
  };
}

function hasCompanyWideScope(user) {
  if (!user) return false;
  if (user.role === ROLES.SUPER_ADMIN) return true;
  if (user.role === ROLES.ADMIN) {
    const perms = new Set(user.permissions || []);
    return perms.has(PERMISSIONS.FINANCE_COMPANY_SUMMARY) || perms.has(PERMISSIONS.DASHBOARD_COMPANY);
  }
  return false;
}

async function getTeamUserIds(managerUser) {
  if (hasCompanyWideScope(managerUser)) {
    return null; // unrestricted
  }
  if (managerUser.role === ROLES.ADMIN || managerUser.role === ROLES.SALES_MANAGER) {
    const reports = await User.find({ reportingManager: managerUser._id }).select('_id').lean();
    return [new mongoose.Types.ObjectId(managerUser._id), ...reports.map((r) => r._id)];
  }
  return [new mongoose.Types.ObjectId(managerUser._id)];
}

async function buildOwnershipScope(user, ownerField = 'assignedTo') {
  if (hasCompanyWideScope(user)) {
    return {};
  }
  if (user.role === ROLES.ADMIN || user.role === ROLES.SALES_MANAGER) {
    const teamIds = await getTeamUserIds(user);
    return { [ownerField]: { $in: teamIds } };
  }
  return { [ownerField]: new mongoose.Types.ObjectId(user._id) };
}

async function assertRecordAccess(user, ownerId, extraAllowedIds = []) {
  if (hasCompanyWideScope(user)) {
    return true;
  }
  const allowedIds = new Set(
    [String(user._id), ...extraAllowedIds.filter(Boolean).map((id) => String(id))]
  );
  if (user.role === ROLES.ADMIN || user.role === ROLES.SALES_MANAGER) {
    const teamIds = await getTeamUserIds(user);
    teamIds.forEach((id) => allowedIds.add(String(id)));
  }
  if (!ownerId || !allowedIds.has(String(ownerId))) {
    throw new AppError('You do not have permission to access this record.', 403, 'OWNERSHIP_FORBIDDEN');
  }
  return true;
}

module.exports = {
  authorize,
  authorizeAny,
  requireRole,
  hasCompanyWideScope,
  getTeamUserIds,
  buildOwnershipScope,
  assertRecordAccess,
};
