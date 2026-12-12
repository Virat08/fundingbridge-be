const ExcelJS = require('exceljs');
const FollowUp = require('../models/FollowUp');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const Setting = require('../models/Setting');
const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, getTeamUserIds, hasCompanyWideScope } = require('../middleware/rbac');
const { getDateRange, getISTDayBounds, toISTDateKey, formatIST } = require('../utils/dateUtils');
const { ROLES } = require('../config/roles');

const ACTIVE_FOLLOWUP_STATUSES = ['Pending', 'Scheduled', 'Due Today', 'Overdue', 'Rescheduled'];
const TERMINAL_LEAD_STATUSES = new Set(['Converted', 'Lost', 'Not Interested', 'Not Intersted', 'DND']);

async function getAgeingThresholds() {
  const settings = await Setting.findOne({ key: 'global' }).select('leadAgeingThresholds').lean();
  const cfg = settings?.leadAgeingThresholds || {};
  return {
    freshMaxDays: Number(cfg.freshMaxDays ?? 1),
    followUpMaxDays: Number(cfg.followUpMaxDays ?? 3),
    attentionMaxDays: Number(cfg.attentionMaxDays ?? 7),
  };
}

function computeLeadAgeing(lead, thresholds = { freshMaxDays: 1, followUpMaxDays: 3, attentionMaxDays: 7 }) {
  const refDate = lead.lastActivityAt || lead.assignedAt || lead.leadCreationDate || lead.createdAt || new Date();
  const diffMs = Math.max(0, Date.now() - new Date(refDate).getTime());
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  let category = 'Fresh';
  let severity = 'emerald';
  if (days > thresholds.attentionMaxDays) {
    category = 'Overdue Attention';
    severity = 'rose';
  } else if (days > thresholds.followUpMaxDays) {
    category = 'Attention Required';
    severity = 'amber';
  } else if (days > thresholds.freshMaxDays) {
    category = 'Follow-up Required';
    severity = 'sky';
  }

  return { days, category, severity, lastActivityDate: refDate };
}

function computeFollowUpDisplayStatus(fu, now = new Date()) {
  if (fu.status === 'Completed' || fu.status === 'Cancelled') return fu.status;
  const sched = new Date(fu.scheduledAt);
  const todayKey = toISTDateKey(now);
  const schedKey = toISTDateKey(sched);
  if (sched.getTime() < now.getTime()) return 'Overdue';
  if (schedKey === todayKey) return 'Due Today';
  if (fu.status === 'Rescheduled') return 'Rescheduled';
  return 'Scheduled';
}

function extractTimeHHMM(dateVal, explicitTime = '') {
  if (explicitTime) return explicitTime;
  if (!dateVal) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(dateVal));
}

async function getScopedEmployees(user) {
  if (hasCompanyWideScope(user)) {
    return User.find({ status: 'active', role: { $in: [ROLES.SALES_EXECUTIVE, ROLES.ADMIN, ROLES.SALES_MANAGER] } })
      .select('fullName employeeId role email')
      .sort({ fullName: 1 })
      .lean();
  }
  if (user.role === ROLES.SALES_EXECUTIVE) {
    return User.find({ _id: user._id }).select('fullName employeeId role email').lean();
  }
  const teamIds = await getTeamUserIds(user);
  return User.find({ _id: { $in: teamIds }, status: 'active' })
    .select('fullName employeeId role email')
    .sort({ fullName: 1 })
    .lean();
}

async function getFollowUpDashboard(queryParams = {}, user) {
  const now = new Date();
  const todayKey = toISTDateKey(now);
  const { start: todayStart, end: todayEnd } = getISTDayBounds(todayKey);
  const { start: rangeStart, end: rangeEnd } = getDateRange(
    queryParams.datePreset || 'all',
    queryParams.startDate,
    queryParams.endDate
  );

  const [thresholds, leadScope, fuScope, scopedEmployees] = await Promise.all([
    getAgeingThresholds(),
    buildOwnershipScope(user, 'assignedTo'),
    buildOwnershipScope(user, 'assignedTo'),
    getScopedEmployees(user),
  ]);

  const leadFilter = { ...leadScope, isDeleted: false };
  if (queryParams.employeeId && user.role !== ROLES.SALES_EXECUTIVE) {
    leadFilter.assignedTo = queryParams.employeeId;
  }
  if (rangeStart && rangeEnd) {
    leadFilter.leadCreationDate = { $gte: rangeStart, $lte: rangeEnd };
  }

  const fuFilter = { ...fuScope };
  if (queryParams.employeeId && user.role !== ROLES.SALES_EXECUTIVE) {
    fuFilter.assignedTo = queryParams.employeeId;
  }

  const [leads, followUps, recentActivities] = await Promise.all([
    Lead.find(leadFilter)
      .populate('assignedTo', 'fullName employeeId role')
      .lean(),
    FollowUp.find(fuFilter)
      .populate('lead', 'leadId clientName businessName mobile status remarks companyName')
      .populate('assignedTo', 'fullName employeeId')
      .sort({ scheduledAt: 1 })
      .lean(),
    LeadActivity.find(
      user.role === ROLES.SALES_EXECUTIVE
        ? { performedBy: user._id }
        : hasCompanyWideScope(user)
          ? {}
          : { performedBy: { $in: scopedEmployees.map((e) => e._id) } }
    )
      .populate('lead', 'leadId clientName businessName')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  const activeFollowUps = followUps.filter((f) => ACTIVE_FOLLOWUP_STATUSES.includes(f.status));
  const completedFollowUps = followUps.filter((f) => f.status === 'Completed');

  const todaysFollowUps = activeFollowUps.filter(
    (f) => f.scheduledAt >= todayStart && f.scheduledAt <= todayEnd
  );
  const upcomingFollowUps = activeFollowUps.filter((f) => f.scheduledAt > todayEnd);
  const overdueFollowUps = activeFollowUps.filter((f) => f.scheduledAt < now);
  const callbacksScheduled = activeFollowUps.filter((f) => f.type === 'Callback');

  const leadsWithAgeing = leads.map((l) => ({
    ...l,
    ageing: computeLeadAgeing(l, thresholds),
  }));

  const leadsContacted = leadsWithAgeing.filter(
    (l) => Boolean(l.firstContactedAt) || (l.status && !['', 'New', 'Not Contacted'].includes(l.status))
  );
  const documentsAwaited = leadsWithAgeing.filter((l) =>
    ['Docs Recieve', 'Documents Pending', 'Document Request'].includes(l.status)
  );
  const convertedLeads = leadsWithAgeing.filter((l) => l.status === 'Converted');

  // Alerts engine (without auto-marking leads Lost)
  const newlyAssignedNoContact = leadsWithAgeing.filter(
    (l) => l.assignedTo && !l.firstContactedAt && (!l.status || ['New', 'Not Contacted'].includes(l.status))
  );
  const neglectedLeads = leadsWithAgeing.filter(
    (l) => !TERMINAL_LEAD_STATUSES.has(l.status) && l.ageing.days > thresholds.followUpMaxDays
  );
  const repeatedlyRescheduled = leadsWithAgeing.filter((l) => (l.rescheduleCount || 0) >= 2);
  const noStatusUpdate = leadsWithAgeing.filter((l) => !l.status || l.status === '');

  const followUpTotalDenominator = activeFollowUps.length + completedFollowUps.length;
  const followUpCompletionRate =
    followUpTotalDenominator > 0 ? Math.round((completedFollowUps.length / followUpTotalDenominator) * 1000) / 10 : 0;
  const leadConversionRate =
    leadsWithAgeing.length > 0 ? Math.round((convertedLeads.length / leadsWithAgeing.length) * 1000) / 10 : 0;

  // Build 11 transparent Employee Accountability Metrics
  const empMap = new Map();
  for (const emp of scopedEmployees) {
    empMap.set(String(emp._id), {
      _id: emp._id,
      employeeId: emp.employeeId,
      fullName: emp.fullName,
      role: emp.role,
      totalAssignedLeads: 0,
      leadsContacted: 0,
      followUpsCompleted: 0,
      followUpsPending: 0,
      overdueFollowUps: 0,
      documentsReceived: 0,
      convertedLeads: 0,
      lostLeads: 0,
      firstContactDurationsMs: [],
      avgFirstContactHours: 0,
      leadConversionRate: 0,
      activityCompletionRate: 0,
      withoutUpdatesCount: 0,
    });
  }

  for (const l of leadsWithAgeing) {
    const eid = l.assignedTo?._id ? String(l.assignedTo._id) : l.assignedTo ? String(l.assignedTo) : null;
    if (!eid || !empMap.has(eid)) continue;
    const row = empMap.get(eid);
    row.totalAssignedLeads += 1;
    const contacted = Boolean(l.firstContactedAt) || (l.status && !['', 'New', 'Not Contacted'].includes(l.status));
    if (contacted) row.leadsContacted += 1;
    if (!l.status || l.ageing.days > thresholds.followUpMaxDays) row.withoutUpdatesCount += 1;
    if (l.status === 'Docs Recieve' || l.status === 'Documents Pending') row.documentsReceived += 1;
    if (l.status === 'Converted') row.convertedLeads += 1;
    if (['Lost', 'Not Interested', 'Not Intersted'].includes(l.status)) row.lostLeads += 1;
    if (l.firstContactedAt) {
      const startRef = l.assignedAt || l.leadCreationDate || l.createdAt;
      if (startRef) {
        row.firstContactDurationsMs.push(Math.max(0, new Date(l.firstContactedAt).getTime() - new Date(startRef).getTime()));
      }
    }
  }

  for (const f of followUps) {
    const eid = f.assignedTo?._id ? String(f.assignedTo._id) : String(f.assignedTo);
    if (!empMap.has(eid)) continue;
    if (rangeStart && rangeEnd && (f.scheduledAt < rangeStart || f.scheduledAt > rangeEnd)) continue;
    const row = empMap.get(eid);
    if (f.status === 'Completed') {
      row.followUpsCompleted += 1;
    } else if (ACTIVE_FOLLOWUP_STATUSES.includes(f.status)) {
      row.followUpsPending += 1;
      if (f.scheduledAt < now) row.overdueFollowUps += 1;
    }
  }

  const employeeComparison = Array.from(empMap.values()).map((row) => {
    const avgMs =
      row.firstContactDurationsMs.length > 0
        ? row.firstContactDurationsMs.reduce((a, b) => a + b, 0) / row.firstContactDurationsMs.length
        : 0;
    const totalFu = row.followUpsCompleted + row.followUpsPending;
    return {
      _id: row._id,
      employeeId: row.employeeId,
      fullName: row.fullName,
      role: row.role,
      totalAssignedLeads: row.totalAssignedLeads,
      leadsContacted: row.leadsContacted,
      followUpsCompleted: row.followUpsCompleted,
      followUpsPending: row.followUpsPending,
      overdueFollowUps: row.overdueFollowUps,
      documentsReceived: row.documentsReceived,
      convertedLeads: row.convertedLeads,
      lostLeads: row.lostLeads,
      withoutUpdatesCount: row.withoutUpdatesCount,
      avgFirstContactHours: Math.round((avgMs / (1000 * 60 * 60)) * 10) / 10,
      leadConversionRate:
        row.totalAssignedLeads > 0 ? Math.round((row.convertedLeads / row.totalAssignedLeads) * 1000) / 10 : 0,
      activityCompletionRate:
        totalFu > 0
          ? Math.round((row.followUpsCompleted / totalFu) * 1000) / 10
          : row.totalAssignedLeads > 0
            ? Math.round((row.leadsContacted / row.totalAssignedLeads) * 1000) / 10
            : 0,
    };
  });

  return {
    scope: user.role,
    thresholds,
    summary: {
      totalAssignedLeads: leadsWithAgeing.length,
      leadsContacted: leadsContacted.length,
      leadsWithoutActivity: leadsWithAgeing.length - leadsContacted.length,
      todaysFollowUps: todaysFollowUps.length,
      upcomingFollowUps: upcomingFollowUps.length,
      overdueFollowUps: overdueFollowUps.length,
      callbacksScheduled: callbacksScheduled.length,
      documentsAwaited: documentsAwaited.length,
      leadsWithoutRecentActivity: neglectedLeads.length,
      followUpCompletionRate,
      leadConversionRate,
    },
    alerts: {
      newlyAssignedNoContact: newlyAssignedNoContact.slice(0, 10),
      neglectedLeads: neglectedLeads.slice(0, 10),
      overdueCallbacks: overdueFollowUps.slice(0, 10),
      repeatedlyRescheduled: repeatedlyRescheduled.slice(0, 10),
      documentsAwaited: documentsAwaited.slice(0, 10),
      noStatusUpdate: noStatusUpdate.slice(0, 10),
    },
    employeeComparison,
    recentTeamActivities: recentActivities,
  };
}

async function getCalendarEvents(queryParams = {}, user) {
  const scope = await buildOwnershipScope(user, 'assignedTo');
  const filter = { ...scope };
  const now = new Date();

  if (queryParams.startDate || queryParams.endDate) {
    filter.scheduledAt = {};
    if (queryParams.startDate) filter.scheduledAt.$gte = new Date(queryParams.startDate);
    if (queryParams.endDate) filter.scheduledAt.$lte = new Date(queryParams.endDate);
  }
  if (queryParams.employeeId && user.role !== ROLES.SALES_EXECUTIVE) {
    filter.assignedTo = queryParams.employeeId;
  }

  const items = await FollowUp.find(filter)
    .populate('lead', 'leadId clientName businessName contactPerson mobile companyName status remarks')
    .populate('client', 'clientId clientName mobile')
    .populate('assignedTo', 'fullName employeeId')
    .sort({ scheduledAt: 1 })
    .lean();

  return items.map((f) => ({
    ...f,
    dateKey: toISTDateKey(f.scheduledAt),
    followUpTime: extractTimeHHMM(f.scheduledAt, f.followUpTime),
    displayStatus: computeFollowUpDisplayStatus(f, now),
    clientName: f.lead?.clientName || f.lead?.businessName || f.client?.clientName || f.title,
    contactNumber: f.lead?.mobile || f.client?.mobile || '—',
    leadStatus: f.lead?.status || '',
    assignedEmployeeName: f.assignedTo?.fullName || 'Unassigned',
  }));
}

async function exportFollowUpReportExcel(queryParams = {}, user) {
  if (user.role === ROLES.SALES_EXECUTIVE) {
    throw new AppError('Sales Executives cannot export company follow-up reports', 403, 'EXPORT_FORBIDDEN');
  }

  const [dashboard, calendarEvents] = await Promise.all([
    getFollowUpDashboard(queryParams, user),
    getCalendarEvents(queryParams, user),
  ]);

  const wb = new ExcelJS.Workbook();
  const ws1 = wb.addWorksheet('Employee Performance');
  ws1.columns = [
    { header: 'Employee ID', key: 'employeeId', width: 14 },
    { header: 'Employee Name', key: 'fullName', width: 24 },
    { header: 'Assigned Leads', key: 'totalAssignedLeads', width: 15 },
    { header: 'Contacted', key: 'leadsContacted', width: 14 },
    { header: 'Follow-ups Completed', key: 'followUpsCompleted', width: 20 },
    { header: 'Follow-ups Pending', key: 'followUpsPending', width: 18 },
    { header: 'Overdue Follow-ups', key: 'overdueFollowUps', width: 18 },
    { header: 'Docs Received', key: 'documentsReceived', width: 15 },
    { header: 'Converted', key: 'convertedLeads', width: 12 },
    { header: 'Lost', key: 'lostLeads', width: 10 },
    { header: 'Avg First Contact (hrs)', key: 'avgFirstContactHours', width: 22 },
    { header: 'Conversion Rate (%)', key: 'leadConversionRate', width: 18 },
    { header: 'Activity Completion (%)', key: 'activityCompletionRate', width: 22 },
  ];
  ws1.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws1.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF142B45' } };
  for (const row of dashboard.employeeComparison) ws1.addRow(row);

  const ws2 = wb.addWorksheet('Follow-ups Schedule');
  ws2.columns = [
    { header: 'Scheduled (IST)', key: 'scheduledIST', width: 22 },
    { header: 'Status', key: 'displayStatus', width: 16 },
    { header: 'Type', key: 'type', width: 18 },
    { header: 'Client Name', key: 'clientName', width: 24 },
    { header: 'Contact No.', key: 'contactNumber', width: 16 },
    { header: 'Assigned To', key: 'assignedEmployeeName', width: 22 },
    { header: 'Lead Status', key: 'leadStatus', width: 18 },
    { header: 'Notes / Outcome', key: 'summary', width: 34 },
  ];
  ws2.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws2.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF142B45' } };
  for (const ev of calendarEvents) {
    ws2.addRow({
      ...ev,
      scheduledIST: formatIST(ev.scheduledAt),
      summary: ev.outcome || ev.notes || ev.title,
    });
  }

  return wb.xlsx.writeBuffer();
}

module.exports = {
  ACTIVE_FOLLOWUP_STATUSES,
  getAgeingThresholds,
  computeLeadAgeing,
  computeFollowUpDisplayStatus,
  extractTimeHHMM,
  getFollowUpDashboard,
  getCalendarEvents,
  exportFollowUpReportExcel,
};
