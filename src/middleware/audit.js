const AuditLog = require('../models/AuditLog');

async function logAudit({ req, actor, action, module, targetType = '', targetId = '', summary, metadata = {} }) {
  try {
    const user = actor || (req && req.user) || null;
    await AuditLog.create({
      actor: user ? user._id : null,
      actorEmail: user ? user.email : '',
      actorRole: user ? user.role : '',
      action,
      module,
      targetType,
      targetId: targetId ? String(targetId) : '',
      summary,
      metadata,
      ipAddress: req ? req.ip || req.headers['x-forwarded-for'] || '' : '',
      userAgent: req ? req.headers['user-agent'] || '' : '',
    });
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.error('AuditLog write error:', err.message);
    }
  }
}

module.exports = { logAudit };
