const asyncHandler = require('../utils/asyncHandler');
const attendanceService = require('../services/attendanceService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const items = await attendanceService.listAttendance(req.query, req.user);
  res.json({ success: true, data: items });
});

exports.checkIn = asyncHandler(async (req, res) => {
  const record = await attendanceService.checkIn(req.user, req.body?.notes || '');
  res.status(201).json({ success: true, data: record });
});

exports.checkOut = asyncHandler(async (req, res) => {
  const record = await attendanceService.checkOut(req.user, req.body?.notes || '');
  res.json({ success: true, data: record });
});

exports.requestCorrection = asyncHandler(async (req, res) => {
  const record = await attendanceService.requestCorrection(req.params.id, req.body, req.user);
  res.json({ success: true, data: record });
});

exports.reviewCorrection = asyncHandler(async (req, res) => {
  const record = await attendanceService.reviewCorrection(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'REVIEW_ATTENDANCE_CORRECTION',
    module: 'Attendance',
    targetType: 'Attendance',
    targetId: record._id,
    summary: `Attendance correction ${req.body.decision} for ${record.dateKey}`,
  });
  res.json({ success: true, data: record });
});

exports.adminMark = asyncHandler(async (req, res) => {
  const record = await attendanceService.adminMarkAttendance(req.body, req.user);
  await logAudit({
    req,
    action: 'ADMIN_MARK_ATTENDANCE',
    module: 'Attendance',
    targetType: 'Attendance',
    targetId: record._id,
    summary: `Marked attendance (${record.status}) for ${record.dateKey}`,
  });
  res.json({ success: true, data: record });
});
