const asyncHandler = require('../utils/asyncHandler');
const authService = require('../services/authService');
const { logAudit } = require('../middleware/audit');

exports.login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const result = await authService.login(email, password, {
    ipAddress: req.ip || req.headers['x-forwarded-for'] || '',
    userAgent: req.headers['user-agent'] || '',
  });
  await logAudit({
    req,
    actor: result.user,
    action: 'LOGIN',
    module: 'Auth',
    targetType: 'User',
    targetId: result.user._id,
    summary: `User ${result.user.email} logged in`,
  });
  res.json({ success: true, data: result });
});

exports.refresh = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body;
  const result = await authService.refreshSession(refreshToken);
  res.json({ success: true, data: result });
});

exports.logout = asyncHandler(async (req, res) => {
  await authService.logout(req.user._id, req.body?.refreshToken);
  await logAudit({
    req,
    action: 'LOGOUT',
    module: 'Auth',
    targetType: 'User',
    targetId: req.user._id,
    summary: `User ${req.user.email} logged out`,
  });
  res.json({ success: true, message: 'Logged out successfully' });
});

exports.me = asyncHandler(async (req, res) => {
  res.json({ success: true, data: { user: req.user } });
});

exports.forgotPassword = asyncHandler(async (req, res) => {
  const result = await authService.requestPasswordReset(req.body.email);
  res.json({
    success: true,
    message: 'If an account matches that email, password reset instructions have been sent.',
    data: result,
  });
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const { token, newPassword } = req.body;
  await authService.resetPassword(token, newPassword);
  res.json({ success: true, message: 'Password has been reset successfully. You can now log in.' });
});

exports.changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  await authService.changePassword(req.user._id, currentPassword, newPassword);
  res.json({ success: true, message: 'Password updated successfully.' });
});
