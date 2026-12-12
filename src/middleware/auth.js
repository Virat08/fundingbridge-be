const jwt = require('jsonwebtoken');
const env = require('../config/env');
const User = require('../models/User');
const Role = require('../models/Role');
const {
  DEFAULT_ROLE_PERMISSIONS,
  ROLES,
  SALES_EXEC_FORBIDDEN,
  SUPER_ADMIN_ONLY_PERMISSIONS,
  normalizePermissions,
} = require('../config/roles');
const { AppError } = require('./errorHandler');

async function resolveUserPermissions(user) {
  const roleDoc = await Role.findOne({ name: user.role }).lean();
  const basePerms = roleDoc ? roleDoc.permissions : DEFAULT_ROLE_PERMISSIONS[user.role] || [];
  const permSet = new Set(normalizePermissions(basePerms));

  if (Array.isArray(user.customPermissions)) {
    normalizePermissions(user.customPermissions).forEach((p) => permSet.add(p));
  }
  if (Array.isArray(user.deniedPermissions)) {
    normalizePermissions(user.deniedPermissions).forEach((p) => permSet.delete(p));
  }
  if (user.role === ROLES.ADMIN) {
    for (const saOnly of SUPER_ADMIN_ONLY_PERMISSIONS) {
      permSet.delete(saOnly);
    }
  }
  if (user.role === ROLES.SALES_EXECUTIVE) {
    for (const forbidden of SALES_EXEC_FORBIDDEN) {
      permSet.delete(forbidden);
    }
  }
  return Array.from(permSet);
}

async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    let token = '';
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (req.query && req.query.access_token) {
      token = String(req.query.access_token);
    }

    if (!token) {
      throw new AppError('Authentication required', 401, 'AUTH_REQUIRED');
    }

    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
    const user = await User.findById(payload.sub).lean();

    if (!user) {
      throw new AppError('User account not found', 401, 'USER_NOT_FOUND');
    }
    if (user.status !== 'active') {
      throw new AppError('Account is inactive or suspended. Contact Super Admin.', 403, 'ACCOUNT_INACTIVE');
    }
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      throw new AppError('Session invalidated. Please log in again.', 401, 'TOKEN_REVOKED');
    }

    const permissions = await resolveUserPermissions(user);
    req.user = {
      ...user,
      id: String(user._id),
      permissions,
    };
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { authenticate, resolveUserPermissions };
