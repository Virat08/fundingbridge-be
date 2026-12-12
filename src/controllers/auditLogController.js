const asyncHandler = require('../utils/asyncHandler');
const AuditLog = require('../models/AuditLog');

exports.list = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.module) filter.module = req.query.module;
  if (req.query.action) filter.action = req.query.action;
  if (req.query.search) {
    const rx = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ summary: rx }, { actorEmail: rx }, { action: rx }, { module: rx }];
  }

  const page = Math.max(parseInt(req.query.page || '1', 10), 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit || '50', 10), 1), 200);

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .populate('actor', 'fullName employeeId role')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  res.json({ success: true, data: { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } } });
});
