const mongoose = require('mongoose');
const Attendance = require('../models/Attendance');
const Setting = require('../models/Setting');
const { AppError } = require('../middleware/errorHandler');
const { toISTDateKey, isLateIST, formatIST } = require('../utils/dateUtils');
const { ROLES } = require('../config/roles');
const { getTeamUserIds } = require('../middleware/rbac');

async function checkIn(user, notes = '') {
  const now = new Date();
  const dateKey = toISTDateKey(now);
  const existing = await Attendance.findOne({ employee: user._id, dateKey });
  if (existing && existing.checkInTime) {
    throw new AppError(`Already checked in today (${dateKey} IST) at ${formatIST(existing.checkInTime)}`, 400, 'ALREADY_CHECKED_IN');
  }

  const settings = await Setting.findOne({ key: 'global' }).lean();
  const lateCutoff = settings?.attendanceSettings?.lateCutoffIST || '10:15';
  const late = isLateIST(now, lateCutoff);

  let lateByMinutes = 0;
  if (late) {
    const cutoffUtc = new Date(`${dateKey}T${lateCutoff}:00.000+05:30`);
    lateByMinutes = Math.max(0, Math.round((now - cutoffUtc) / 60000));
  }

  const record = await Attendance.findOneAndUpdate(
    { employee: user._id, dateKey },
    {
      employee: user._id,
      dateKey,
      checkInTime: now,
      status: 'Present',
      isLate: late,
      lateByMinutes,
      notes,
      markedBy: user._id,
    },
    { upsert: true, new: true }
  ).populate('employee', 'fullName employeeId designation');

  return record;
}

async function checkOut(user, notes = '') {
  const now = new Date();
  const dateKey = toISTDateKey(now);
  const record = await Attendance.findOne({ employee: user._id, dateKey });
  if (!record || !record.checkInTime) {
    throw new AppError('Cannot check out before checking in today', 400, 'NOT_CHECKED_IN');
  }
  if (record.checkOutTime) {
    throw new AppError('Already checked out today', 400, 'ALREADY_CHECKED_OUT');
  }

  const workMinutes = Math.max(0, Math.round((now - record.checkInTime) / 60000));
  const settings = await Setting.findOne({ key: 'global' }).lean();
  const halfDayMinutes = settings?.attendanceSettings?.halfDayMinutes || 240;

  record.checkOutTime = now;
  record.workMinutes = workMinutes;
  if (workMinutes < halfDayMinutes) {
    record.status = 'Half Day';
  }
  if (notes) record.notes = record.notes ? `${record.notes} | ${notes}` : notes;
  await record.save();

  return Attendance.findById(record._id).populate('employee', 'fullName employeeId designation');
}

async function listAttendance(queryParams, user) {
  const filter = {};
  if (user.role === ROLES.SALES_EXECUTIVE) {
    filter.employee = user._id;
  } else if (user.role === ROLES.SALES_MANAGER) {
    const teamIds = await getTeamUserIds(user);
    filter.employee = { $in: teamIds };
  } else if (queryParams.employeeId && mongoose.isValidObjectId(queryParams.employeeId)) {
    filter.employee = new mongoose.Types.ObjectId(queryParams.employeeId);
  }

  if (queryParams.month) {
    // Format YYYY-MM
    filter.dateKey = new RegExp(`^${queryParams.month.replace(/[^0-9-]/g, '')}`);
  } else if (queryParams.dateKey) {
    filter.dateKey = queryParams.dateKey;
  }
  if (queryParams.status) filter.status = queryParams.status;

  const items = await Attendance.find(filter)
    .populate('employee', 'fullName employeeId designation department role')
    .sort({ dateKey: -1, checkInTime: -1 })
    .lean();

  return items;
}

async function requestCorrection(id, { requestedStatus, requestedCheckIn, requestedCheckOut, reason }, user) {
  const record = await Attendance.findById(id);
  if (!record) throw new AppError('Attendance record not found', 404, 'NOT_FOUND');
  if (String(record.employee) !== String(user._id) && ![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('You can only request correction for your own attendance', 403, 'FORBIDDEN');
  }

  record.correctionRequest = {
    requested: true,
    requestedStatus: requestedStatus || record.status,
    requestedCheckIn: requestedCheckIn ? new Date(requestedCheckIn) : record.checkInTime,
    requestedCheckOut: requestedCheckOut ? new Date(requestedCheckOut) : record.checkOutTime,
    reason,
    reviewStatus: 'pending',
  };
  await record.save();
  return record;
}

async function reviewCorrection(id, { decision, comment }, user) {
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('Only Super Admin or Admin can review attendance corrections', 403, 'FORBIDDEN');
  }
  const record = await Attendance.findById(id);
  if (!record || !record.correctionRequest?.requested) {
    throw new AppError('Attendance correction request not found', 404, 'NOT_FOUND');
  }

  record.correctionRequest.reviewStatus = decision === 'approve' ? 'approved' : 'rejected';
  record.correctionRequest.reviewedBy = user._id;
  record.correctionRequest.reviewedAt = new Date();
  record.correctionRequest.reviewComment = comment || '';

  if (decision === 'approve') {
    if (record.correctionRequest.requestedStatus) record.status = record.correctionRequest.requestedStatus;
    if (record.correctionRequest.requestedCheckIn) record.checkInTime = record.correctionRequest.requestedCheckIn;
    if (record.correctionRequest.requestedCheckOut) record.checkOutTime = record.correctionRequest.requestedCheckOut;
    if (record.checkInTime && record.checkOutTime) {
      record.workMinutes = Math.max(0, Math.round((record.checkOutTime - record.checkInTime) / 60000));
    }
  }

  await record.save();
  return record;
}

async function adminMarkAttendance({ employeeId, dateKey, status, checkInTime, checkOutTime, notes }, user) {
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('Only Super Admin or Admin can mark employee attendance', 403, 'FORBIDDEN');
  }
  const key = dateKey || toISTDateKey(new Date());
  const inTime = checkInTime ? new Date(checkInTime) : null;
  const outTime = checkOutTime ? new Date(checkOutTime) : null;
  const workMinutes = inTime && outTime ? Math.max(0, Math.round((outTime - inTime) / 60000)) : 0;

  return Attendance.findOneAndUpdate(
    { employee: employeeId, dateKey: key },
    {
      employee: employeeId,
      dateKey: key,
      status,
      checkInTime: inTime,
      checkOutTime: outTime,
      workMinutes,
      notes: notes || '',
      markedBy: user._id,
    },
    { upsert: true, new: true }
  ).populate('employee', 'fullName employeeId designation');
}

module.exports = {
  checkIn,
  checkOut,
  listAttendance,
  requestCorrection,
  reviewCorrection,
  adminMarkAttendance,
};
