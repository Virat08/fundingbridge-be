const asyncHandler = require('../utils/asyncHandler');
const Setting = require('../models/Setting');
const Role = require('../models/Role');
const Permission = require('../models/Permission');
const env = require('../config/env');
const { AppError } = require('../middleware/errorHandler');
const { ROLES, SUPER_ADMIN_ONLY_PERMISSIONS, SALES_EXEC_FORBIDDEN } = require('../config/roles');
const { logAudit } = require('../middleware/audit');

const DEFAULT_RAZORPAY_LINK = 'https://razorpay.me/@fundingbridgebusinesssolution';

function sanitizeSettingsResponse(settingsDoc) {
  if (!settingsDoc) return settingsDoc;
  const ps = settingsDoc.paymentSettings || {};
  const gatewayMode = ps.paymentGatewayMode || 'direct_razorpay_me';
  const hasRazorpaySecret = Boolean(ps.razorpayKeySecret || env.RAZORPAY_KEY_SECRET);
  const hasRazorpayWebhookSecret = Boolean(ps.razorpayWebhookSecret || env.RAZORPAY_WEBHOOK_SECRET);
  const effectiveKeyId = ps.razorpayKeyId || env.RAZORPAY_KEY_ID || '';

  return {
    ...settingsDoc,
    paymentSettings: {
      ...ps,
      paymentGatewayMode: gatewayMode,
      razorpayPaymentLink: ps.razorpayPaymentLink || DEFAULT_RAZORPAY_LINK,
      razorpayKeyId: ps.razorpayKeyId || '',
      razorpayKeySecret: '',
      razorpayWebhookSecret: '',
      hasRazorpaySecret,
      hasRazorpayWebhookSecret,
      razorpayApiConfigured: gatewayMode === 'razorpay_api' && Boolean(effectiveKeyId && hasRazorpaySecret),
    },
  };
}

exports.getPublicConfig = asyncHandler(async (_req, res) => {
  const settings = await Setting.findOne({ key: 'global' })
    .select('companyProfile paymentSettings invoiceTemplate leadStatuses leadStatusConfigs leadAgeingThresholds')
    .lean();
  res.json({ success: true, data: { settings: sanitizeSettingsResponse(settings) } });
});

exports.getSettings = asyncHandler(async (_req, res) => {
  const [settings, roles, permissions] = await Promise.all([
    Setting.findOne({ key: 'global' }).lean(),
    Role.find().sort({ name: 1 }).lean(),
    Permission.find().sort({ module: 1, key: 1 }).lean(),
  ]);
  res.json({ success: true, data: { settings: sanitizeSettingsResponse(settings), roles, permissions } });
});

exports.updateSettings = asyncHandler(async (req, res) => {
  const existing = await Setting.findOne({ key: 'global' }).lean();
  const payload = { ...req.body };

  if (payload.paymentSettings && typeof payload.paymentSettings === 'object') {
    const prevPs = existing?.paymentSettings || {};
    const nextPs = { ...payload.paymentSettings };
    delete nextPs.hasRazorpaySecret;
    delete nextPs.hasRazorpayWebhookSecret;
    delete nextPs.razorpayApiConfigured;
    // Preserve stored secrets if left blank or untouched in UI
    if (!nextPs.razorpayKeySecret) {
      nextPs.razorpayKeySecret = prevPs.razorpayKeySecret || '';
    }
    if (!nextPs.razorpayWebhookSecret) {
      nextPs.razorpayWebhookSecret = prevPs.razorpayWebhookSecret || '';
    }
    payload.paymentSettings = nextPs;
  }

  const updated = await Setting.findOneAndUpdate(
    { key: 'global' },
    { $set: payload },
    { new: true, upsert: true }
  ).lean();
  await logAudit({
    req,
    action: 'UPDATE_SETTINGS',
    module: 'Settings',
    summary: 'Updated global CRM settings',
  });
  res.json({ success: true, data: sanitizeSettingsResponse(updated) });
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
