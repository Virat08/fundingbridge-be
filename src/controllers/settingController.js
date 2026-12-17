const asyncHandler = require('../utils/asyncHandler');
const Setting = require('../models/Setting');
const Role = require('../models/Role');
const Permission = require('../models/Permission');
const { AppError } = require('../middleware/errorHandler');
const { ROLES, SUPER_ADMIN_ONLY_PERMISSIONS, SALES_EXEC_FORBIDDEN } = require('../config/roles');
const { logAudit } = require('../middleware/audit');

const DEFAULT_RAZORPAY_LINK = 'https://razorpay.me/@fundingbridgebusinesssolution';

function withPaymentLinkDefault(settingsDoc) {
  if (!settingsDoc) return settingsDoc;
  return {
    ...settingsDoc,
    paymentSettings: {
      ...(settingsDoc.paymentSettings || {}),
      razorpayPaymentLink: settingsDoc.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_LINK,
    },
  };
}

exports.getPublicConfig = asyncHandler(async (_req, res) => {
  const settings = await Setting.findOne({ key: 'global' })
    .select('companyProfile paymentSettings invoiceTemplate leadStatuses leadStatusConfigs leadAgeingThresholds')
    .lean();
  res.json({ success: true, data: { settings: withPaymentLinkDefault(settings) } });
});

exports.getSettings = asyncHandler(async (_req, res) => {
  const [settings, roles, permissions] = await Promise.all([
    Setting.findOne({ key: 'global' }).lean(),
    Role.find().sort({ name: 1 }).lean(),
    Permission.find().sort({ module: 1, key: 1 }).lean(),
  ]);
  res.json({ success: true, data: { settings: withPaymentLinkDefault(settings), roles, permissions } });
});

exports.updateSettings = asyncHandler(async (req, res) => {
  const updated = await Setting.findOneAndUpdate(
    { key: 'global' },
    { $set: req.body },
    { new: true, upsert: true }
  );
  await logAudit({
    req,
    action: 'UPDATE_SETTINGS',
    module: 'Settings',
    summary: 'Updated global CRM settings',
  });
  res.json({ success: true, data: updated });
});

exports.updateRolePermissions = asyncHandler(async (req, res) => {
  const targetRole = await Role.findById(req.params.roleId);
  if (!targetRole) throw new AppError('Role not found', 404);
  if (targetRole.name === ROLES.SUPER_ADMIN) {
    throw new AppError('Super Admin role permissions cannot be downgraded or restricted', 403, 'ROOT_PROTECTED');
  }

  let permissions = Array.isArray(req.body.permissions) ? req.body.permissions : [];
  if (targetRole.name === ROLES.ADMIN) {
    permissions = permissions.filter((p) => !SUPER_ADMIN_ONLY_PERMISSIONS.has(p));
  } else if (targetRole.name === ROLES.SALES_EXECUTIVE) {
    permissions = permissions.filter((p) => !SALES_EXEC_FORBIDDEN.has(p));
  }

  targetRole.permissions = permissions;
  await targetRole.save();
  await logAudit({
    req,
    action: 'UPDATE_ROLE_PERMISSIONS',
    module: 'Settings',
    targetType: 'Role',
    targetId: req.params.roleId,
    summary: `Updated permissions for role ${targetRole.name}`,
  });
  res.json({ success: true, data: targetRole });
});
