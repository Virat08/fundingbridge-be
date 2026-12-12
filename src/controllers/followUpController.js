const mongoose = require('mongoose');
const asyncHandler = require('../utils/asyncHandler');
const FollowUp = require('../models/FollowUp');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess } = require('../middleware/rbac');
const { getISTDayBounds, toISTDateKey } = require('../utils/dateUtils');
const { createNotification } = require('../services/notificationService');
const {
  ACTIVE_FOLLOWUP_STATUSES,
  computeFollowUpDisplayStatus,
  extractTimeHHMM,
  getFollowUpDashboard,
  getCalendarEvents,
  exportFollowUpReportExcel,
} = require('../services/followUpService');
const { ROLES } = require('../config/roles');

exports.list = asyncHandler(async (req, res) => {
  const scope = await buildOwnershipScope(req.user, 'assignedTo');
  const filter = { ...scope };

  const { start: todayStart, end: todayEnd } = getISTDayBounds(toISTDateKey(new Date()));

  if (req.query.bucket === 'today') {
    filter.status = { $in: ACTIVE_FOLLOWUP_STATUSES };
    filter.scheduledAt = { $gte: todayStart, $lte: todayEnd };
  } else if (req.query.bucket === 'overdue') {
    filter.status = { $in: ACTIVE_FOLLOWUP_STATUSES };
    filter.scheduledAt = { $lt: new Date() };
  } else if (req.query.bucket === 'upcoming') {
    filter.status = { $in: ACTIVE_FOLLOWUP_STATUSES };
    filter.scheduledAt = { $gt: todayEnd };
  } else if (req.query.bucket === 'completed') {
    filter.status = 'Completed';
  } else if (req.query.status) {
    filter.status = req.query.status;
  }

  if (req.query.leadId && mongoose.isValidObjectId(req.query.leadId)) {
    filter.lead = new mongoose.Types.ObjectId(req.query.leadId);
  }
  if (req.query.clientId && mongoose.isValidObjectId(req.query.clientId)) {
    filter.client = new mongoose.Types.ObjectId(req.query.clientId);
  }

  const rawItems = await FollowUp.find(filter)
    .populate('lead', 'leadId clientName businessName contactPerson mobile status remarks remarks2 remarks3 nextFollowUpTime followUpStatus')
    .populate('client', 'clientId clientName contactPerson mobile')
    .populate('assignedTo', 'fullName employeeId')
    .sort({ scheduledAt: 1 })
    .lean();

  const now = new Date();
  const items = rawItems.map((item) => ({
    ...item,
    displayStatus: computeFollowUpDisplayStatus(item, now),
    followUpTime: item.followUpTime || extractTimeHHMM(item.scheduledAt),
  }));

  res.json({ success: true, data: items });
});

exports.reminders = asyncHandler(async (req, res) => {
  const now = new Date();
  const next48h = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const filter = {
    assignedTo: req.user._id,
    status: { $in: ACTIVE_FOLLOWUP_STATUSES },
  };

  const [overdueRaw, upcomingRaw] = await Promise.all([
    FollowUp.find({ ...filter, scheduledAt: { $lt: now } })
      .populate('lead', 'leadId clientName businessName contactPerson mobile status')
      .populate('client', 'clientId clientName mobile')
      .sort({ scheduledAt: 1 })
      .lean(),
    FollowUp.find({ ...filter, scheduledAt: { $gte: now, $lte: next48h } })
      .populate('lead', 'leadId clientName businessName contactPerson mobile status')
      .populate('client', 'clientId clientName mobile')
      .sort({ scheduledAt: 1 })
      .lean(),
  ]);

  const enrich = (arr) =>
    arr.map((f) => ({
      ...f,
      displayStatus: computeFollowUpDisplayStatus(f, now),
      followUpTime: f.followUpTime || extractTimeHHMM(f.scheduledAt),
    }));

  const overdue = enrich(overdueRaw);
  const upcoming = enrich(upcomingRaw);

  res.json({ success: true, data: { overdue, upcoming, totalAlerts: overdue.length + upcoming.length } });
});

exports.dashboard = asyncHandler(async (req, res) => {
  const data = await getFollowUpDashboard(req.query, req.user);
  res.json({ success: true, data });
});

exports.calendar = asyncHandler(async (req, res) => {
  const data = await getCalendarEvents(req.query, req.user);
  res.json({ success: true, data });
});

exports.exportReport = asyncHandler(async (req, res) => {
  const buffer = await exportFollowUpReportExcel(req.query, req.user);
  const dateTag = toISTDateKey(new Date());
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="fundingbridge-followup-report-${dateTag}.xlsx"`);
  res.send(Buffer.from(buffer));
});

exports.create = asyncHandler(async (req, res) => {
  const data = req.body;
  let assignedTo = data.assignedTo || req.user._id;
  if (req.user.role === ROLES.SALES_EXECUTIVE) {
    assignedTo = req.user._id;
  }

  const parsedAt = new Date(data.scheduledAt);
  const timeStr = extractTimeHHMM(parsedAt, data.followUpTime);
  const now = new Date();

  if (data.leadId) {
    const lead = await Lead.findById(data.leadId);
    if (!lead) throw new AppError('Lead not found', 404);
    await assertRecordAccess(req.user, lead.assignedTo);
    lead.nextFollowUpDate = parsedAt;
    lead.nextFollowUpTime = timeStr;
    lead.followUpStatus = 'Scheduled';
    lead.lastActivityAt = now;
    lead.activityCount = (lead.activityCount || 0) + 1;
    await lead.save();

    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: 'followup_scheduled',
      activityType: data.type === 'Meeting' ? 'Meeting' : 'Callback Scheduled',
      description: `Follow-up (${data.type || 'Callback'}) scheduled: ${data.title}${timeStr ? ` (${timeStr})` : ''}`,
      employeeName: req.user.fullName,
      employeeCode: req.user.employeeId || '',
      remarksEntered: data.notes || '',
      nextFollowUpDate: parsedAt,
      followUpTime: timeStr,
      performedBy: req.user._id,
    });
  }

  const followUp = await FollowUp.create({
    lead: data.leadId || null,
    client: data.clientId || null,
    application: data.applicationId || null,
    assignedTo,
    type: data.type || 'Callback',
    title: data.title,
    notes: data.notes || '',
    scheduledAt: parsedAt,
    followUpTime: timeStr,
    reminderAt: data.reminderAt ? new Date(data.reminderAt) : parsedAt,
    status: 'Scheduled',
    createdBy: req.user._id,
  });

  const populated = await FollowUp.findById(followUp._id)
    .populate('lead', 'leadId clientName businessName mobile status')
    .populate('client', 'clientId clientName mobile')
    .populate('assignedTo', 'fullName employeeId')
    .lean();

  res.status(201).json({
    success: true,
    data: { ...populated, displayStatus: computeFollowUpDisplayStatus(populated, now) },
  });
});

exports.update = asyncHandler(async (req, res) => {
  const followUp = await FollowUp.findById(req.params.id);
  if (!followUp) throw new AppError('Follow-up not found', 404);
  await assertRecordAccess(req.user, followUp.assignedTo);

  const { status, outcome, notes, scheduledAt, followUpTime, leadStatus, remarks, activityType } = req.body;
  const now = new Date();

  if (status === 'Rescheduled' && scheduledAt) {
    const newAt = new Date(scheduledAt);
    const resolvedTime = extractTimeHHMM(newAt, followUpTime);
    const prevAt = followUp.scheduledAt;

    // Preserve previous record as Rescheduled, create new Scheduled entry
    followUp.status = 'Rescheduled';
    if (notes !== undefined) followUp.notes = notes;
    await followUp.save();

    const newFu = await FollowUp.create({
      lead: followUp.lead,
      client: followUp.client,
      application: followUp.application,
      assignedTo: followUp.assignedTo,
      createdBy: req.user._id,
      type: followUp.type,
      title: followUp.title,
      notes: notes !== undefined ? notes : followUp.notes,
      scheduledAt: newAt,
      followUpTime: resolvedTime,
      reminderAt: newAt,
      status: 'Scheduled',
      rescheduleCount: (followUp.rescheduleCount || 0) + 1,
      rescheduledFrom: prevAt,
    });

    if (followUp.lead) {
      const lead = await Lead.findById(followUp.lead);
      if (lead) {
        lead.nextFollowUpDate = newAt;
        lead.nextFollowUpTime = resolvedTime;
        lead.followUpStatus = 'Rescheduled';
        lead.rescheduleCount = (lead.rescheduleCount || 0) + 1;
        lead.lastActivityAt = now;
        lead.activityCount = (lead.activityCount || 0) + 1;
        if (remarks) lead.remarks = remarks;
        await lead.save();

        await LeadActivity.create({
          lead: lead._id,
          leadCode: lead.leadId,
          clientName: lead.clientName || lead.businessName,
          actionType: 'followup_rescheduled',
          activityType: activityType || 'Callback Scheduled',
          description: `Callback rescheduled to ${newAt.toLocaleDateString('en-IN')} ${resolvedTime}${notes ? ` · ${notes}` : ''}`,
          employeeName: req.user.fullName,
          employeeCode: req.user.employeeId || '',
          previousStatus: lead.status || '',
          updatedStatus: lead.status || '',
          remarksEntered: remarks || notes || '',
          nextFollowUpDate: newAt,
          followUpTime: resolvedTime,
          performedBy: req.user._id,
        });
      }
    }

    const populated = await FollowUp.findById(newFu._id)
      .populate('lead', 'leadId clientName businessName contactPerson mobile status')
      .populate('assignedTo', 'fullName employeeId')
      .lean();
    return res.json({
      success: true,
      data: { ...populated, displayStatus: computeFollowUpDisplayStatus(populated, now) },
    });
  }

  if (status) {
    followUp.status = status;
    if (status === 'Completed') {
      followUp.completedAt = now;
      followUp.completedBy = req.user._id;
    }
  }
  if (outcome !== undefined) followUp.outcome = outcome;
  if (notes !== undefined) followUp.notes = notes;
  if (scheduledAt) {
    followUp.scheduledAt = new Date(scheduledAt);
    followUp.followUpTime = extractTimeHHMM(followUp.scheduledAt, followUpTime);
  } else if (followUpTime) {
    followUp.followUpTime = followUpTime;
  }
  await followUp.save();

  if (followUp.lead && status === 'Completed') {
    const lead = await Lead.findById(followUp.lead);
    if (lead) {
      const prevStatus = lead.status || '';
      if (leadStatus) lead.status = leadStatus;
      if (remarks) lead.remarks = remarks;
      lead.followUpStatus = 'Completed';
      if (!lead.firstContactedAt) lead.firstContactedAt = now;
      lead.lastContactDate = now;
      lead.lastActivityAt = now;
      lead.activityCount = (lead.activityCount || 0) + 1;
      await lead.save();

      await LeadActivity.create({
        lead: lead._id,
        leadCode: lead.leadId,
        clientName: lead.clientName || lead.businessName,
        actionType: 'followup_completed',
        activityType: activityType || 'Follow-up Call',
        description: `Follow-up completed: ${followUp.title}${outcome ? ` — ${outcome}` : ''}`,
        employeeName: req.user.fullName,
        employeeCode: req.user.employeeId || '',
        previousStatus: prevStatus,
        updatedStatus: lead.status || prevStatus,
        remarksEntered: remarks || outcome || followUp.notes || '',
        performedBy: req.user._id,
      });
    } else {
      await LeadActivity.create({
        lead: followUp.lead,
        actionType: 'followup_completed',
        activityType: activityType || 'Follow-up Call',
        description: `Follow-up completed: ${followUp.title}${outcome ? ` — ${outcome}` : ''}`,
        employeeName: req.user.fullName,
        employeeCode: req.user.employeeId || '',
        remarksEntered: outcome || '',
        performedBy: req.user._id,
      });
    }
  } else if (followUp.lead && status === 'Cancelled') {
    await Lead.findByIdAndUpdate(followUp.lead, { followUpStatus: 'Cancelled', lastActivityAt: now });
  }

  const outObj = followUp.toObject();
  outObj.displayStatus = computeFollowUpDisplayStatus(outObj, now);
  res.json({ success: true, data: outObj });
});
