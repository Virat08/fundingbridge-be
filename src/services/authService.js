const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');
const { resolveUserPermissions } = require('../middleware/auth');
const { sha256, generateRandomToken } = require('../utils/cryptoUtils');
const { getTransporter } = require('./notificationService');

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      role: user.role,
      employeeId: user.employeeId,
      tokenVersion: user.tokenVersion || 0,
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN }
  );
}

function signRefreshToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      type: 'refresh',
      tokenVersion: user.tokenVersion || 0,
      jti: generateRandomToken(8),
    },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN }
  );
}

async function login(email, password, meta = {}) {
  const user = await User.findOne({ email: email.toLowerCase().trim() }).select('+passwordHash');
  if (!user) {
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }
  if (user.status !== 'active') {
    throw new AppError('Your account is inactive or suspended. Contact administrator.', 403, 'ACCOUNT_INACTIVE');
  }
  const match = await user.comparePassword(password);
  if (!match) {
    user.loginHistory = [...(user.loginHistory || []).slice(-19), {
      loginAt: new Date(),
      ipAddress: meta.ipAddress || '',
      userAgent: meta.userAgent || '',
      success: false,
    }];
    await user.save();
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }

  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user);

  const now = new Date();
  const refreshExpiry = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  // Prune expired refresh tokens and keep last 5 sessions
  user.refreshTokens = (user.refreshTokens || [])
    .filter((rt) => rt.expiresAt > now)
    .slice(-4);
  user.refreshTokens.push({ tokenHash: sha256(refreshToken), expiresAt: refreshExpiry });
  user.lastLoginAt = now;
  user.loginHistory = [...(user.loginHistory || []).slice(-19), {
    loginAt: now,
    ipAddress: meta.ipAddress || '',
    userAgent: meta.userAgent || '',
    success: true,
  }];
  await user.save();

  const safeUser = user.toSafeJSON();
  safeUser.permissions = await resolveUserPermissions(user);

  return {
    user: safeUser,
    accessToken,
    refreshToken,
  };
}

async function refreshSession(refreshToken) {
  if (!refreshToken) {
    throw new AppError('Refresh token is required', 401, 'REFRESH_REQUIRED');
  }

  let payload;
  try {
    payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
  } catch {
    throw new AppError('Invalid or expired refresh token', 401, 'INVALID_REFRESH_TOKEN');
  }

  const user = await User.findById(payload.sub);
  if (!user || user.status !== 'active') {
    throw new AppError('User account inactive or missing', 401, 'ACCOUNT_INACTIVE');
  }
  if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
    throw new AppError('Refresh token revoked', 401, 'TOKEN_REVOKED');
  }

  const tokenHash = sha256(refreshToken);
  const tokenIdx = (user.refreshTokens || []).findIndex(
    (rt) => rt.tokenHash === tokenHash && rt.expiresAt > new Date()
  );

  if (tokenIdx === -1) {
    throw new AppError('Refresh token not recognized or expired', 401, 'INVALID_REFRESH_TOKEN');
  }

  // Rotate refresh token
  user.refreshTokens.splice(tokenIdx, 1);
  const newAccessToken = signAccessToken(user);
  const newRefreshToken = signRefreshToken(user);
  user.refreshTokens.push({
    tokenHash: sha256(newRefreshToken),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });
  await user.save();

  const safeUser = user.toSafeJSON();
  safeUser.permissions = await resolveUserPermissions(user);

  return {
    user: safeUser,
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
  };
}

async function logout(userId, refreshToken) {
  const user = await User.findById(userId);
  if (!user) return;
  if (refreshToken) {
    const hash = sha256(refreshToken);
    user.refreshTokens = (user.refreshTokens || []).filter((rt) => rt.tokenHash !== hash);
  } else {
    user.refreshTokens = [];
  }
  await user.save();
}

async function requestPasswordReset(email) {
  const user = await User.findOne({ email: email.toLowerCase().trim() });
  if (!user) {
    // Do not leak user existence
    return { sent: true };
  }

  const rawToken = generateRandomToken(24);
  user.passwordResetTokenHash = sha256(rawToken);
  user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 min
  await user.save();

  const resetUrl = `${env.CLIENT_URL}/forgot-password?token=${rawToken}`;
  const transporter = getTransporter();
  if (transporter) {
    await transporter.sendMail({
      from: env.SMTP_FROM,
      to: user.email,
      subject: 'FundingBridge CRM - Password Reset Request',
      text: `Hello ${user.fullName},\n\nUse this token or link within 30 minutes to reset your password:\nToken: ${rawToken}\nLink: ${resetUrl}\n\nIf you did not request this, ignore this email.`,
    });
  }

  return {
    sent: true,
    // Expose token only in non-production for local verification/testing
    ...(env.NODE_ENV !== 'production' ? { devResetToken: rawToken } : {}),
  };
}

async function resetPassword(token, newPassword) {
  const tokenHash = sha256(token);
  const user = await User.findOne({
    passwordResetTokenHash: tokenHash,
    passwordResetExpiresAt: { $gt: new Date() },
  }).select('+passwordHash +passwordResetTokenHash +passwordResetExpiresAt');

  if (!user) {
    throw new AppError('Invalid or expired password reset token', 400, 'INVALID_RESET_TOKEN');
  }

  user.passwordHash = await bcrypt.hash(newPassword, 12);
  user.passwordResetTokenHash = undefined;
  user.passwordResetExpiresAt = undefined;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.refreshTokens = [];
  await user.save();

  return { success: true };
}

async function changePassword(userId, currentPassword, newPassword) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) throw new AppError('User not found', 404);
  const ok = await user.comparePassword(currentPassword);
  if (!ok) throw new AppError('Current password is incorrect', 400, 'WRONG_PASSWORD');
  user.passwordHash = await bcrypt.hash(newPassword, 12);
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.refreshTokens = [];
  await user.save();
  return { success: true };
}

module.exports = {
  login,
  refreshSession,
  logout,
  requestPasswordReset,
  resetPassword,
  changePassword,
};
