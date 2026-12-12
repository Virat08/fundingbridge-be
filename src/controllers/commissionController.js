const asyncHandler = require('../utils/asyncHandler');
const commissionService = require('../services/commissionService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const data = await commissionService.listCommissions(req.query, req.user);
  res.json({ success: true, data });
});

exports.updateStatus = asyncHandler(async (req, res) => {
  const updated = await commissionService.updateCommissionStatus(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'UPDATE_COMMISSION_STATUS',
    module: 'Commissions',
    targetType: 'Commission',
    targetId: updated._id,
    summary: `Updated commission ${updated.commissionId} status to ${updated.status}`,
  });
  res.json({ success: true, data: updated });
});

exports.statement = asyncHandler(async (req, res) => {
  const empId = req.params.employeeId || req.user._id;
  const items = await commissionService.getEmployeeCommissionStatement(empId, req.user);
  res.json({ success: true, data: items });
});
