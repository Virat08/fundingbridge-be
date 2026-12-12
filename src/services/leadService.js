const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const FollowUp = require('../models/FollowUp');
const Service = require('../models/Service');
const Setting = require('../models/Setting');
const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess, getTeamUserIds } = require('../middleware/rbac');
const { nextSequenceId } = require('../utils/idGenerator');
const { createNotification } = require('./notificationService');
const { ROLES } = require('../config/roles');
const { getDateRange, getISTDayBounds } = require('../utils/dateUtils');
const {
  ACTIVE_FOLLOWUP_STATUSES,
  getAgeingThresholds,
  computeLeadAgeing,
  computeFollowUpDisplayStatus,
  extractTimeHHMM,
} = require('./followUpService');

function combineDateAndTime(dateVal, timeStr) {
  if (!dateVal) return null;
  const cleanTime = extractTimeHHMM(dateVal, timeStr);
  const str = String(dateVal).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const hhmm = cleanTime || '10:00';
    return new Date(`${str}T${hhmm}:00+05:30`);
  }
  const parsed = new Date(dateVal);
  if (Number.isNaN(parsed.getTime())) return null;
  if (timeStr && /^\d{2}:\d{2}$/.test(String(timeStr).trim())) {
    const datePart = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return new Date(`${datePart}T${String(timeStr).trim()}:00+05:30`);
  }
  return parsed;
}

function normalizeMobile(raw = '') {
  const cleaned = String(raw || '').replace(/^p:/i, '').trim();
  if (!cleaned) return '';
  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/\D/g, '');
  if (!digits) return '';
  // Normalize Indian 10-digit or +91/91XXXXXXXXXX to canonical 10 digits for exact duplicate detection
  if (digits.length === 10 && /^[6-9]/.test(digits)) return digits;
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
    return digits.slice(1);
  }
  // International phone format: retain '+' prefix cleanly
  return hasPlus ? `+${digits}` : digits.length > 10 ? `+${digits}` : digits;
}

function isValidPhone(raw = '') {
  const norm = normalizeMobile(raw);
  if (!norm) return false;
  const digits = norm.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return true;
  // International phone numbers (country code + subscriber number: 8-15 digits)
  if ((norm.startsWith('+') || digits.length >= 11) && digits.length >= 8 && digits.length <= 15) {
    return true;
  }
  return false;
}

async function getConfiguredLeadStatuses() {
  const settings = await Setting.findOne({ key: 'global' }).lean();
  const configs = settings?.leadStatusConfigs;
  if (Array.isArray(configs) && configs.length > 0) {
    return configs;
  }
  return Lead.SPREADSHEET_STATUSES.map((name) => ({
    name,
    color:
      name === 'Docs Recieve' || name === 'Interested' || name === 'Converted'
        ? '#159B72'
        : name === 'DND' || name === 'Not Intersted'
          ? '#DC5656'
          : name === 'Busy' || name === 'Call Back'
            ? '#E6A23C'
            : '#3288C7',
    isActive: true,
  }));
}

async function updateConfiguredLeadStatuses(configs = []) {
  const cleaned = configs
    .filter((c) => c && String(c.name || '').trim())
    .map((c) => ({
      name: String(c.name).trim(),
      color: c.color || '#3288C7',
      isActive: c.isActive !== false,
    }));
  const activeNames = cleaned.filter((c) => c.isActive).map((c) => c.name);
  const updated = await Setting.findOneAndUpdate(
    { key: 'global' },
    { $set: { leadStatusConfigs: cleaned, leadStatuses: activeNames } },
    { new: true, upsert: true }
  ).lean();
  return updated.leadStatusConfigs;
}

async function detectDuplicates({ mobile, email, excludeId = null }) {
  const normMobile = normalizeMobile(mobile);
  const rawDigits = String(mobile || '').replace(/\D/g, '');
  const normEmail = email ? String(email).trim().toLowerCase() : '';
  const orConds = [];
  if (normMobile) {
    orConds.push({ mobile: normMobile }, { alternateMobile: normMobile });
    if (rawDigits && rawDigits !== normMobile) {
      orConds.push({ mobile: rawDigits }, { mobile: `+${rawDigits}` });
    }
  }
  if (normEmail) {
    orConds.push({ email: normEmail });
  }
  if (orConds.length === 0) return [];
  const query = { isDeleted: false, $or: orConds };
  if (excludeId && mongoose.isValidObjectId(excludeId)) {
    query._id = { $ne: excludeId };
  }
  return Lead.find(query)
    .select('leadId clientName businessName contactPerson mobile email companyName status assignedTo')
    .populate('assignedTo', 'fullName employeeId')
    .lean();
}

async function createLead(data, user) {
  const rawContact = data.contactNo || data.mobile || '';
  const normMobile = normalizeMobile(rawContact);
  if (!isValidPhone(rawContact)) {
    throw new AppError('Valid Indian or international Contact No. is required', 400, 'INVALID_MOBILE');
  }

  const clientName = String(data.clientName || data.contactPerson || data.businessName || '').trim();
  const businessName = String(data.businessName || data.companyName || clientName).trim();
  const companyName = String(data.companyName || '').trim();

  let serviceDoc = null;
  if (data.interestedService && mongoose.isValidObjectId(data.interestedService)) {
    serviceDoc = await Service.findById(data.interestedService).lean();
  }

  let assignedTo = data.assignedTo || null;
  if (assignedTo && user.role === ROLES.SALES_MANAGER) {
    const teamIds = (await getTeamUserIds(user)).map(String);
    if (!teamIds.includes(String(assignedTo))) {
      throw new AppError('Sales Manager can only assign leads within their team', 403, 'FORBIDDEN_ASSIGNMENT');
    }
  }
  if (assignedTo && user.role === ROLES.ADMIN) {
    const teamIds = (await getTeamUserIds(user)).map(String);
    if (teamIds.length > 0 && !teamIds.includes(String(assignedTo))) {
      const targetEmp = await User.findById(assignedTo).select('reportingManager role').lean();
      if (!targetEmp || (targetEmp.reportingManager && String(targetEmp.reportingManager) !== String(user._id))) {
        // Admin within scope check
        if (targetEmp?.role !== ROLES.SALES_EXECUTIVE) {
          throw new AppError('Admins can only assign leads to Sales Executives in their scope', 403, 'FORBIDDEN_ASSIGNMENT');
        }
      }
    }
  }

  const duplicates = await detectDuplicates({ mobile: normMobile, email: data.email });
  if (duplicates.length > 0 && !data.allowDuplicate) {
    throw new AppError(
      `Duplicate lead detected with matching Contact No. or Email (${duplicates[0].leadId} - ${duplicates[0].clientName || duplicates[0].businessName})`,
      409,
      'DUPLICATE_LEAD',
      { duplicates }
    );
  }

  let assignee = null;
  if (assignedTo && mongoose.isValidObjectId(assignedTo)) {
    assignee = await User.findById(assignedTo).select('fullName email').lean();
  }

  const nextFollowUpTime = extractTimeHHMM(data.nextFollowUpDate, data.nextFollowUpTime);
  const parsedNextFollowUp = combineDateAndTime(data.nextFollowUpDate, nextFollowUpTime);
  const initialStatus = data.status !== undefined ? String(data.status).trim() : '';
  const hasInitialContact = Boolean(initialStatus && !['New', 'Not Contacted'].includes(initialStatus));
  const now = new Date();

  const leadId = await nextSequenceId('lead', 'FB-LD');
  const lead = await Lead.create({
    leadId,
    clientName,
    businessName,
    contactPerson: clientName,
    mobile: normMobile,
    alternateMobile: data.alternateMobile ? normalizeMobile(data.alternateMobile) : '',
    email: data.email ? data.email.trim().toLowerCase() : '',
    businessType: data.businessType || '',
    companyName,
    address: data.address || '',
    city: data.city || '',
    state: data.state || '',
    requiredFundingAmount: Number(data.requiredFundingAmount || 0),
    interestedService: serviceDoc ? serviceDoc._id : null,
    interestedServiceName: serviceDoc ? serviceDoc.name : data.interestedServiceName || '',
    leadSource: data.leadSource || 'Direct',
    assignedTo: assignee ? assignee._id : null,
    allottedToName: assignee ? assignee.fullName : data.allottedToName || '',
    assignedAt: assignee ? now : null,
    firstContactedAt: hasInitialContact ? now : null,
    lastContactDate: hasInitialContact ? now : null,
    lastActivityAt: now,
    status: initialStatus,
    remarks: data.remarks || '',
    remarks2: data.remarks2 || '',
    remarks3: data.remarks3 || '',
    priority: data.priority || 'Medium',
    leadCreationDate: data.date || data.leadCreationDate || now,
    nextFollowUpDate: parsedNextFollowUp,
    nextFollowUpTime: parsedNextFollowUp ? nextFollowUpTime : '',
    followUpStatus: parsedNextFollowUp ? 'Scheduled' : 'None',
    activityCount: assignee ? 2 : 1,
    notes: data.initialNote
      ? [{ text: data.initialNote, addedBy: user._id, addedAt: now }]
      : [],
    createdBy: user._id,
  });

  await LeadActivity.create({
    lead: lead._id,
    leadCode: lead.leadId,
    clientName: lead.clientName || lead.businessName,
    actionType: 'created',
    activityType: hasInitialContact ? 'Initial Contact' : 'Other',
    description: `Lead ${lead.leadId} created for ${lead.clientName || lead.businessName}`,
    employeeName: user.fullName,
    employeeCode: user.employeeId || '',
    previousStatus: '',
    updatedStatus: lead.status || '',
    remarksEntered: lead.remarks || '',
    remarks2Entered: lead.remarks2 || '',
    remarks3Entered: lead.remarks3 || '',
    nextFollowUpDate: lead.nextFollowUpDate || null,
    followUpTime: lead.nextFollowUpTime || '',
    newValue: { status: lead.status, priority: lead.priority },
    performedBy: user._id,
  });

  if (assignee) {
    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: 'assigned',
      activityType: 'Other',
      description: `Lead allotted to ${assignee.fullName}`,
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      newValue: assignee._id,
      performedBy: user._id,
    });
    await createNotification({
      recipient: assignee._id,
      recipientEmail: assignee.email || '',
      type: 'lead_assigned',
      title: 'New Lead Allotted',
      message: `Lead ${lead.leadId} (${lead.clientName || lead.businessName}) has been allotted to you.`,
      entityType: 'Lead',
      entityId: lead._id,
      actionUrl: `/leads/${lead._id}`,
      actor: user._id,
    });
  }

  if (parsedNextFollowUp) {
    await syncFollowUpReminderIfNeeded({
      lead,
      scheduledAt: parsedNextFollowUp,
      followUpTime: nextFollowUpTime,
      remarksText: lead.remarks,
      user,
    });
  }

  return Lead.findById(lead._id)
    .populate('assignedTo', 'fullName email employeeId role')
    .populate('interestedService', 'name category basePrice')
    .populate('createdBy', 'fullName employeeId');
}

async function listLeads(queryParams, user) {
  const scope = await buildOwnershipScope(user, 'assignedTo');
  const filter = { ...scope, isDeleted: false };

  if (queryParams.status) {
    const requested = String(queryParams.status).split(',');
    if (requested.includes('__BLANK__')) {
      filter.status = { $in: ['', null, ...requested.filter((s) => s !== '__BLANK__')] };
    } else {
      filter.status = { $in: requested };
    }
  }
  if (queryParams.priority) {
    filter.priority = queryParams.priority;
  }
  if (queryParams.source) {
    filter.leadSource = queryParams.source;
  }
  if (queryParams.companyName) {
    const rxComp = new RegExp(String(queryParams.companyName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.companyName = rxComp;
  }
  if (queryParams.service && mongoose.isValidObjectId(queryParams.service)) {
    filter.interestedService = new mongoose.Types.ObjectId(queryParams.service);
  }
  if (queryParams.assignedTo && mongoose.isValidObjectId(queryParams.assignedTo)) {
    if (user.role === ROLES.SALES_EXECUTIVE && String(queryParams.assignedTo) !== String(user._id)) {
      throw new AppError('Sales Executives can only view their own leads', 403, 'FORBIDDEN');
    }
    if (user.role === ROLES.SALES_MANAGER || (user.role === ROLES.ADMIN && !queryParams.allowAll)) {
      const teamIds = (await getTeamUserIds(user)).map(String);
      if (teamIds.length > 0 && !teamIds.includes(String(queryParams.assignedTo)) && user.role === ROLES.SALES_MANAGER) {
        throw new AppError('Sales Managers can only filter by their own team', 403, 'FORBIDDEN');
      }
    }
    filter.assignedTo = new mongoose.Types.ObjectId(queryParams.assignedTo);
  }
  if (queryParams.unassigned === 'true' && (user.role === ROLES.SUPER_ADMIN || user.role === ROLES.ADMIN)) {
    filter.assignedTo = null;
  }

  if (queryParams.exactDate) {
    const { start, end } = getISTDayBounds(queryParams.exactDate);
    filter.leadCreationDate = { $gte: start, $lte: end };
  } else if (queryParams.datePreset && queryParams.datePreset !== 'all') {
    const { start, end } = getDateRange(queryParams.datePreset, queryParams.startDate, queryParams.endDate);
    if (start && end) {
      filter.leadCreationDate = { $gte: start, $lte: end };
    }
  } else if (queryParams.startDate || queryParams.endDate) {
    const { start, end } = getDateRange('custom', queryParams.startDate, queryParams.endDate);
    filter.leadCreationDate = { $gte: start, $lte: end };
  }

  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { leadId: rx },
        { clientName: rx },
        { businessName: rx },
        { contactPerson: rx },
        { companyName: rx },
        { address: rx },
        { mobile: rx },
        { email: rx },
        { city: rx },
        { allottedToName: rx },
        { remarks: rx },
        { remarks2: rx },
        { remarks3: rx },
      ],
    });
  }

  const page = Math.max(parseInt(queryParams.page || '1', 10), 1);
  const limit = Math.min(Math.max(parseInt(queryParams.limit || '20', 10), 1), 200);
  const allowedSortFields = [
    'leadCreationDate',
    'createdAt',
    'clientName',
    'companyName',
    'mobile',
    'email',
    'nextFollowUpDate',
    'requiredFundingAmount',
    'priority',
    'status',
  ];
  const sortField = allowedSortFields.includes(queryParams.sortBy) ? queryParams.sortBy : 'createdAt';
  const sortOrder = queryParams.sortOrder === 'asc' ? 1 : -1;

  const [items, total, thresholds] = await Promise.all([
    Lead.find(filter)
      .populate('assignedTo', 'fullName employeeId email role')
      .populate('interestedService', 'name category basePrice')
      .populate('convertedClient', 'clientId clientName')
      .sort({ [sortField]: sortOrder })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Lead.countDocuments(filter),
    getAgeingThresholds(),
  ]);

  const enrichedItems = items.map((item) => {
    const clean = { ...item, ageing: computeLeadAgeing(item, thresholds) };
    if (user.role === ROLES.SALES_EXECUTIVE) {
      delete clean.managementNotes;
    }
    return clean;
  });

  return {
    items: enrichedItems,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

async function getLeadById(id, user) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError('Invalid lead ID', 400, 'INVALID_ID');
  }
  const [lead, thresholds] = await Promise.all([
    Lead.findOne({ _id: id, isDeleted: false })
      .populate('assignedTo', 'fullName employeeId email mobile role')
      .populate('interestedService', 'name category basePrice gstPercent')
      .populate('createdBy', 'fullName employeeId')
      .populate('convertedClient', 'clientId clientName')
      .populate('notes.addedBy', 'fullName employeeId')
      .populate('managementNotes.addedBy', 'fullName employeeId role')
      .populate('documents'),
    getAgeingThresholds(),
  ]);

  if (!lead) {
    throw new AppError('Lead not found', 404, 'NOT_FOUND');
  }
  await assertRecordAccess(user, lead.assignedTo?._id || lead.assignedTo);

  const actFilter = { lead: lead._id };
  if (user.role === ROLES.SALES_EXECUTIVE) {
    actFilter.actionType = { $ne: 'management_note' };
  }

  const [activities, followUpsRaw] = await Promise.all([
    LeadActivity.find(actFilter)
      .populate('performedBy', 'fullName employeeId role')
      .sort({ createdAt: -1 })
      .lean(),
    FollowUp.find({ lead: lead._id })
      .populate('assignedTo', 'fullName employeeId')
      .sort({ scheduledAt: -1 })
      .lean(),
  ]);

  const leadObj = lead.toObject();
  if (user.role === ROLES.SALES_EXECUTIVE) {
    delete leadObj.managementNotes;
  }
  leadObj.ageing = computeLeadAgeing(leadObj, thresholds);

  const now = new Date();
  const followUps = followUpsRaw.map((fu) => ({
    ...fu,
    displayStatus: computeFollowUpDisplayStatus(fu, now),
  }));

  return { lead: leadObj, activities, followUps };
}

async function syncFollowUpReminderIfNeeded({
  lead,
  scheduledAt,
  followUpTime,
  remarksText,
  user,
  isCallback = false,
}) {
  if (!scheduledAt) return null;
  const resolvedTime = extractTimeHHMM(scheduledAt, followUpTime);
  const parsedDate = combineDateAndTime(scheduledAt, resolvedTime);
  if (!parsedDate || Number.isNaN(parsedDate.getTime())) return null;

  // Mark existing non-overdue or open reminders on this lead as Rescheduled so overdue/historical records are preserved
  const existingOpen = await FollowUp.find({
    lead: lead._id,
    status: { $in: ACTIVE_FOLLOWUP_STATUSES },
  });
  if (existingOpen.length > 0) {
    const prevLatest = existingOpen[0];
    await FollowUp.updateMany(
      { _id: { $in: existingOpen.map((f) => f._id) } },
      { $set: { status: 'Rescheduled' } }
    );
    lead.rescheduleCount = (lead.rescheduleCount || 0) + 1;
    await lead.save();

    const createdFu = await FollowUp.create({
      lead: lead._id,
      assignedTo: lead.assignedTo || user._id,
      createdBy: user._id,
      type: isCallback ? 'Callback' : 'General',
      title: `Follow-up: ${lead.clientName || lead.businessName}${lead.status ? ` (${lead.status})` : ''}`,
      notes: remarksText || lead.remarks || '',
      scheduledAt: parsedDate,
      followUpTime: resolvedTime || extractTimeHHMM(parsedDate),
      reminderAt: parsedDate,
      status: 'Scheduled',
      rescheduleCount: lead.rescheduleCount,
      rescheduledFrom: prevLatest.scheduledAt,
    });
    return createdFu;
  }

  return FollowUp.create({
    lead: lead._id,
    assignedTo: lead.assignedTo || user._id,
    createdBy: user._id,
    type: isCallback ? 'Callback' : 'General',
    title: `Follow-up: ${lead.clientName || lead.businessName}${lead.status ? ` (${lead.status})` : ''}`,
    notes: remarksText || lead.remarks || '',
    scheduledAt: parsedDate,
    followUpTime: resolvedTime || extractTimeHHMM(parsedDate),
    reminderAt: parsedDate,
    status: 'Scheduled',
  });
}

async function updateLead(id, updates, user) {
  const lead = await Lead.findOne({ _id: id, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, lead.assignedTo);

  if (updates.assignedTo !== undefined && user.role === ROLES.SALES_EXECUTIVE) {
    throw new AppError('Sales Executives cannot assign or reassign leads', 403, 'FORBIDDEN');
  }

  const prevStatus = lead.status || '';
  const prevPriority = lead.priority;
  const prevAssignee = lead.assignedTo ? String(lead.assignedTo) : null;
  const prevRemarks = lead.remarks || '';
  const prevRemarks2 = lead.remarks2 || '';
  const prevRemarks3 = lead.remarks3 || '';

  if (updates.contactNo !== undefined && updates.mobile === undefined) {
    updates.mobile = updates.contactNo;
  }
  if (updates.mobile) {
    if (!isValidPhone(updates.mobile)) {
      throw new AppError('Invalid Contact No.', 400, 'INVALID_MOBILE');
    }
    updates.mobile = normalizeMobile(updates.mobile);
  }
  if (updates.clientName !== undefined && !updates.contactPerson) {
    updates.contactPerson = updates.clientName;
  }
  if (updates.interestedService && mongoose.isValidObjectId(updates.interestedService)) {
    const svc = await Service.findById(updates.interestedService).lean();
    if (svc) updates.interestedServiceName = svc.name;
  }

  const allowedFields = [
    'clientName',
    'businessName',
    'contactPerson',
    'mobile',
    'alternateMobile',
    'email',
    'businessType',
    'companyName',
    'address',
    'city',
    'state',
    'requiredFundingAmount',
    'interestedService',
    'interestedServiceName',
    'leadSource',
    'status',
    'remarks',
    'remarks2',
    'remarks3',
    'priority',
    'nextFollowUpDate',
    'nextFollowUpTime',
    'lostReason',
  ];

  for (const field of allowedFields) {
    if (updates[field] !== undefined) {
      lead[field] = updates[field];
    }
  }
  if (!lead.clientName) lead.clientName = lead.contactPerson || lead.businessName;

  if (updates.status === 'Call Back' && !updates.nextFollowUpDate && !lead.nextFollowUpDate) {
    throw new AppError(
      'Next Follow-up Date and Time are mandatory when Call Back is selected',
      400,
      'CALLBACK_SCHEDULE_REQUIRED'
    );
  }

  const resolvedTime = updates.nextFollowUpDate
    ? extractTimeHHMM(updates.nextFollowUpDate, updates.nextFollowUpTime || lead.nextFollowUpTime)
    : lead.nextFollowUpTime || '';
  if (updates.nextFollowUpDate) {
    lead.nextFollowUpDate = combineDateAndTime(updates.nextFollowUpDate, resolvedTime);
    lead.nextFollowUpTime = resolvedTime;
    lead.followUpStatus = 'Scheduled';
  }

  const now = new Date();
  const statusChanged = updates.status !== undefined && updates.status !== prevStatus;
  const remarksChanged =
    (updates.remarks !== undefined && updates.remarks !== prevRemarks) ||
    (updates.remarks2 !== undefined && updates.remarks2 !== prevRemarks2) ||
    (updates.remarks3 !== undefined && updates.remarks3 !== prevRemarks3);
  const followUpSet = Boolean(updates.nextFollowUpDate);

  const isNoContact =
    updates.activityType === 'No-Contact Attempt' ||
    (statusChanged && updates.status === 'Not Answered');

  if (statusChanged || remarksChanged || followUpSet) {
    lead.lastActivityAt = now;
    lead.activityCount = (lead.activityCount || 0) + 1;
    if (!isNoContact && (statusChanged || remarksChanged)) {
      if (!lead.firstContactedAt) lead.firstContactedAt = now;
      lead.lastContactDate = now;
    }
    if (['Converted', 'Not Intersted', 'Not Interested', 'Lost', 'DND'].includes(lead.status) && !followUpSet) {
      lead.followUpStatus = 'Completed';
    }
  } else {
    lead.lastActivityAt = now;
    lead.activityCount = (lead.activityCount || 0) + 1;
  }

  await lead.save();

  if (statusChanged || remarksChanged || followUpSet) {
    const remarkSummary = [
      updates.remarks !== undefined && updates.remarks !== prevRemarks ? `R1: ${updates.remarks}` : '',
      updates.remarks2 !== undefined && updates.remarks2 !== prevRemarks2 ? `R2: ${updates.remarks2}` : '',
      updates.remarks3 !== undefined && updates.remarks3 !== prevRemarks3 ? `R3: ${updates.remarks3}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const descParts = [];
    if (statusChanged) {
      descParts.push(`Status changed from "${prevStatus || 'Blank'}" to "${lead.status || 'Blank'}"`);
    }
    if (remarkSummary) descParts.push(remarkSummary);
    if (followUpSet) {
      descParts.push(`Next follow-up scheduled${lead.nextFollowUpTime ? ` (${lead.nextFollowUpTime})` : ''}`);
    }

    const resolvedActivityType =
      updates.activityType ||
      (lead.status === 'Call Back'
        ? 'Callback Scheduled'
        : lead.status === 'Docs Recieve'
          ? 'Document Received'
          : lead.status === 'Not Answered'
            ? 'No-Contact Attempt'
            : statusChanged
              ? 'Status Updated'
              : 'Follow-up Call');

    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: statusChanged ? 'status_changed' : 'followup_logged',
      activityType: resolvedActivityType,
      description: descParts.join(' · ') || 'Follow-up updated',
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      previousStatus: prevStatus,
      updatedStatus: lead.status || '',
      remarksEntered: updates.remarks ?? lead.remarks ?? '',
      remarks2Entered: updates.remarks2 ?? lead.remarks2 ?? '',
      remarks3Entered: updates.remarks3 ?? lead.remarks3 ?? '',
      nextFollowUpDate: lead.nextFollowUpDate || null,
      followUpTime: lead.nextFollowUpTime || '',
      previousValue: prevStatus,
      newValue: lead.status,
      performedBy: user._id,
    });

    if (followUpSet) {
      await syncFollowUpReminderIfNeeded({
        lead,
        scheduledAt: lead.nextFollowUpDate,
        followUpTime: lead.nextFollowUpTime,
        remarksText: remarkSummary || lead.remarks,
        user,
        isCallback: lead.status === 'Call Back',
      });
    }
  }

  if (updates.priority && updates.priority !== prevPriority) {
    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: 'priority_changed',
      activityType: 'Other',
      description: `Priority changed from "${prevPriority}" to "${updates.priority}"`,
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      previousValue: prevPriority,
      newValue: updates.priority,
      performedBy: user._id,
    });
  }

  if (updates.assignedTo && String(updates.assignedTo) !== prevAssignee) {
    await assignLead(lead._id, updates.assignedTo, user);
  } else if (!statusChanged && !remarksChanged && !followUpSet && !updates.priority) {
    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: 'updated',
      activityType: 'Other',
      description: 'Lead details updated',
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      performedBy: user._id,
    });
  }

  return getLeadById(lead._id, user);
}

async function logFollowUp(id, payload, user) {
  const lead = await Lead.findOne({ _id: id, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, lead.assignedTo);

  const prevStatus = lead.status || '';
  const nextStatus = payload.status !== undefined ? String(payload.status).trim() : prevStatus;
  if (!nextStatus) {
    throw new AppError('Lead status must be selected for a follow-up update', 400, 'STATUS_REQUIRED');
  }

  const defaultActivityType =
    nextStatus === 'Call Back'
      ? 'Callback Scheduled'
      : nextStatus === 'Docs Recieve'
        ? 'Document Received'
        : nextStatus === 'Not Answered'
          ? 'No-Contact Attempt'
          : 'Follow-up Call';

  const resolvedActivityType = payload.activityType && LeadActivity.ACTIVITY_TYPES.includes(payload.activityType)
    ? payload.activityType
    : defaultActivityType;

  const isNoContact =
    resolvedActivityType === 'No-Contact Attempt' ||
    nextStatus === 'Not Answered' ||
    Boolean(payload.noContactAttempt);

  const hasNewRemark = Boolean(
    String(payload.remarks ?? '').trim() ||
    String(payload.remarks2 ?? '').trim() ||
    String(payload.remarks3 ?? '').trim()
  );
  if (!isNoContact && !hasNewRemark) {
    throw new AppError(
      'At least one follow-up remark is required for completed contact activities',
      400,
      'REMARK_REQUIRED'
    );
  }

  const isCallback = nextStatus === 'Call Back' || resolvedActivityType === 'Callback Scheduled';
  const rawFollowUpDate = payload.nextFollowUpDate;
  const resolvedTime = extractTimeHHMM(rawFollowUpDate, payload.nextFollowUpTime);
  const hasExplicitTime = Boolean(
    String(payload.nextFollowUpTime || '').trim() ||
    (rawFollowUpDate && String(rawFollowUpDate).includes('T'))
  );

  if (isCallback && (!rawFollowUpDate || !hasExplicitTime)) {
    throw new AppError(
      'Next Follow-up Date and Time are mandatory when Call Back is selected',
      400,
      'CALLBACK_SCHEDULE_REQUIRED'
    );
  }

  const parsedFollowUpDate = rawFollowUpDate ? combineDateAndTime(rawFollowUpDate, resolvedTime) : null;
  if (rawFollowUpDate && (!parsedFollowUpDate || Number.isNaN(parsedFollowUpDate.getTime()))) {
    throw new AppError('Invalid Next Follow-up Date provided', 400, 'INVALID_FOLLOWUP_DATE');
  }

  const now = new Date();
  lead.status = nextStatus;
  if (payload.remarks !== undefined) lead.remarks = payload.remarks;
  if (payload.remarks2 !== undefined) lead.remarks2 = payload.remarks2;
  if (payload.remarks3 !== undefined) lead.remarks3 = payload.remarks3;
  if (parsedFollowUpDate) {
    lead.nextFollowUpDate = parsedFollowUpDate;
    lead.nextFollowUpTime = resolvedTime || extractTimeHHMM(parsedFollowUpDate);
    lead.followUpStatus = 'Scheduled';
  } else if (['Converted', 'Not Intersted', 'Not Interested', 'Lost', 'DND'].includes(nextStatus)) {
    lead.followUpStatus = 'Completed';
  }

  if (!isNoContact) {
    if (!lead.firstContactedAt) lead.firstContactedAt = now;
    lead.lastContactDate = now;
  }
  lead.lastActivityAt = now;
  lead.activityCount = (lead.activityCount || 0) + 1;

  await lead.save();

  const desc = [
    `[${resolvedActivityType}]`,
    nextStatus !== prevStatus
      ? `Status: "${prevStatus || 'Blank'}" -> "${lead.status || 'Blank'}"`
      : `Status: "${lead.status || 'Blank'}"`,
    payload.remarks ? `Remarks: ${payload.remarks}` : '',
    payload.remarks2 ? `Remarks II: ${payload.remarks2}` : '',
    payload.remarks3 ? `Remarks III: ${payload.remarks3}` : '',
    parsedFollowUpDate
      ? `Next Follow-up: ${parsedFollowUpDate.toLocaleDateString('en-IN')} ${lead.nextFollowUpTime || ''}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  await LeadActivity.create({
    lead: lead._id,
    leadCode: lead.leadId,
    clientName: lead.clientName || lead.businessName,
    actionType: 'followup_logged',
    activityType: resolvedActivityType,
    description: desc || `Follow-up logged by ${user.fullName}`,
    employeeName: user.fullName,
    employeeCode: user.employeeId || '',
    previousStatus: prevStatus,
    updatedStatus: lead.status || '',
    remarksEntered: payload.remarks ?? lead.remarks ?? '',
    remarks2Entered: payload.remarks2 ?? lead.remarks2 ?? '',
    remarks3Entered: payload.remarks3 ?? lead.remarks3 ?? '',
    nextFollowUpDate: lead.nextFollowUpDate || null,
    followUpTime: lead.nextFollowUpTime || '',
    previousValue: prevStatus,
    newValue: lead.status,
    performedBy: user._id,
  });

  if (parsedFollowUpDate) {
    await syncFollowUpReminderIfNeeded({
      lead,
      scheduledAt: parsedFollowUpDate,
      followUpTime: lead.nextFollowUpTime,
      remarksText: payload.remarks || lead.remarks,
      user,
      isCallback,
    });

    if (lead.assignedTo) {
      await createNotification({
        recipient: lead.assignedTo,
        type: 'followup_reminder',
        title: isCallback ? 'Callback Reminder Scheduled' : 'Follow-up Scheduled',
        message: `${isCallback ? 'Callback' : 'Follow-up'} set for ${lead.clientName || lead.businessName} (${lead.leadId}) on ${parsedFollowUpDate.toLocaleDateString('en-IN')}${lead.nextFollowUpTime ? ` at ${lead.nextFollowUpTime}` : ''}.`,
        entityType: 'Lead',
        entityId: lead._id,
        actionUrl: `/leads/${lead._id}`,
        actor: user._id,
      });
    }
  } else if (['Converted', 'Not Intersted', 'Not Interested', 'Lost', 'DND'].includes(nextStatus)) {
    await FollowUp.updateMany(
      { lead: lead._id, status: { $in: ['Pending', 'Scheduled', 'Due Today', 'Rescheduled'] } },
      { $set: { status: 'Completed', completedAt: now, outcome: `Closed via lead status: ${nextStatus}` } }
    );
  }

  // Workflow C: Notify assigned employee when Docs Recieve / Document Request is logged by a supervisor
  if (
    (nextStatus === 'Docs Recieve' || resolvedActivityType === 'Document Request' || resolvedActivityType === 'Document Received') &&
    lead.assignedTo &&
    String(lead.assignedTo) !== String(user._id)
  ) {
    await createNotification({
      recipient: lead.assignedTo,
      type: 'document_received',
      title: resolvedActivityType === 'Document Request' ? 'Document Request Logged' : 'Documents Received Update',
      message: `${user.fullName} logged "${resolvedActivityType}" for ${lead.clientName || lead.businessName} (${lead.leadId}).`,
      entityType: 'Lead',
      entityId: lead._id,
      actionUrl: `/leads/${lead._id}`,
      actor: user._id,
    });
  }

  return getLeadById(lead._id, user);
}

async function assignLead(id, assigneeId, user) {
  if (user.role === ROLES.SALES_EXECUTIVE) {
    throw new AppError('Sales Executives cannot assign leads', 403, 'FORBIDDEN');
  }
  const lead = await Lead.findOne({ _id: id, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');

  if (user.role === ROLES.SALES_MANAGER) {
    await assertRecordAccess(user, lead.assignedTo || user._id);
    const teamIds = (await getTeamUserIds(user)).map(String);
    if (!teamIds.includes(String(assigneeId))) {
      throw new AppError('Sales Managers can only assign leads to their own team members', 403, 'FORBIDDEN_ASSIGNMENT');
    }
  }

  const targetUser = await User.findOne({ _id: assigneeId, status: 'active' }).lean();
  if (!targetUser) throw new AppError('Target employee not found or inactive', 404, 'EMPLOYEE_NOT_FOUND');

  const prevAssignee = lead.assignedTo;
  const now = new Date();
  lead.assignedTo = targetUser._id;
  lead.allottedToName = targetUser.fullName;
  lead.assignedAt = now;
  lead.lastActivityAt = now;
  lead.activityCount = (lead.activityCount || 0) + 1;
  await lead.save();

  // Reassign pending scheduled callbacks on this lead to the new employee while keeping full history
  await FollowUp.updateMany(
    { lead: lead._id, status: { $in: ACTIVE_FOLLOWUP_STATUSES } },
    { $set: { assignedTo: targetUser._id } }
  );

  const isReassign = Boolean(prevAssignee && String(prevAssignee) !== String(targetUser._id));
  await LeadActivity.create({
    lead: lead._id,
    leadCode: lead.leadId,
    clientName: lead.clientName || lead.businessName,
    actionType: isReassign ? 'reassigned' : 'assigned',
    activityType: 'Other',
    description: `Lead ${isReassign ? 'reassigned' : 'allotted'} to ${targetUser.fullName} (${targetUser.employeeId})`,
    employeeName: user.fullName,
    employeeCode: user.employeeId || '',
    previousValue: prevAssignee,
    newValue: targetUser._id,
    performedBy: user._id,
  });

  await createNotification({
    recipient: targetUser._id,
    recipientEmail: targetUser.email,
    type: isReassign ? 'lead_reassigned' : 'lead_assigned',
    title: isReassign ? 'Lead Reassigned to You' : 'New Lead Allotted',
    message: `Lead ${lead.leadId} (${lead.clientName || lead.businessName}) has been ${isReassign ? 'reassigned' : 'allotted'} to you by ${user.fullName}.`,
    entityType: 'Lead',
    entityId: lead._id,
    actionUrl: `/leads/${lead._id}`,
    actor: user._id,
  });

  return Lead.findById(lead._id).populate('assignedTo', 'fullName employeeId email role');
}

async function bulkAssignLeads(leadIds = [], assigneeId, user) {
  if (user.role === ROLES.SALES_EXECUTIVE) {
    throw new AppError('Sales Executives cannot bulk assign leads', 403, 'FORBIDDEN');
  }
  const validIds = (leadIds || []).filter((id) => mongoose.isValidObjectId(id));
  if (validIds.length === 0) {
    throw new AppError('Select at least one valid lead', 400, 'NO_LEADS_SELECTED');
  }
  const targetUser = await User.findOne({ _id: assigneeId, status: 'active' }).lean();
  if (!targetUser) throw new AppError('Target employee not found or inactive', 404, 'EMPLOYEE_NOT_FOUND');

  if (user.role === ROLES.SALES_MANAGER || user.role === ROLES.ADMIN) {
    const teamIds = (await getTeamUserIds(user)).map(String);
    if (user.role === ROLES.SALES_MANAGER && !teamIds.includes(String(assigneeId))) {
      throw new AppError('Cannot assign leads outside your team', 403, 'FORBIDDEN_ASSIGNMENT');
    }
  }

  let updatedCount = 0;
  for (const id of validIds) {
    const lead = await Lead.findOne({ _id: id, isDeleted: false });
    if (!lead) continue;
    if (user.role === ROLES.SALES_MANAGER) {
      await assertRecordAccess(user, lead.assignedTo || user._id);
    }
    const prev = lead.assignedTo;
    const assignNow = new Date();
    lead.assignedTo = targetUser._id;
    lead.allottedToName = targetUser.fullName;
    lead.assignedAt = assignNow;
    lead.lastActivityAt = assignNow;
    lead.activityCount = (lead.activityCount || 0) + 1;
    await lead.save();
    await FollowUp.updateMany(
      { lead: lead._id, status: { $in: ACTIVE_FOLLOWUP_STATUSES } },
      { $set: { assignedTo: targetUser._id } }
    );
    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: 'bulk_assigned',
      activityType: 'Other',
      description: `Lead bulk-allotted to ${targetUser.fullName} (${targetUser.employeeId})`,
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      previousValue: prev,
      newValue: targetUser._id,
      performedBy: user._id,
    });
    updatedCount += 1;
  }

  if (updatedCount > 0) {
    await createNotification({
      recipient: targetUser._id,
      recipientEmail: targetUser.email,
      type: 'lead_assigned',
      title: `${updatedCount} Leads Allotted`,
      message: `${updatedCount} leads were allotted to you by ${user.fullName}.`,
      entityType: 'Lead',
      actionUrl: '/leads',
      actor: user._id,
    });
  }

  return { updatedCount, assignedTo: targetUser };
}

async function addLeadNote(id, text, user) {
  const lead = await Lead.findOne({ _id: id, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, lead.assignedTo);

  const now = new Date();
  lead.notes.push({ text, addedBy: user._id, addedAt: now });
  lead.lastActivityAt = now;
  lead.activityCount = (lead.activityCount || 0) + 1;
  await lead.save();

  await LeadActivity.create({
    lead: lead._id,
    leadCode: lead.leadId,
    clientName: lead.clientName || lead.businessName,
    actionType: 'note_added',
    activityType: 'Other',
    description: `Note added: ${text.slice(0, 140)}`,
    employeeName: user.fullName,
    employeeCode: user.employeeId || '',
    remarksEntered: text,
    performedBy: user._id,
  });

  return getLeadById(lead._id, user);
}

async function addManagementNote(id, text, user) {
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.SALES_MANAGER].includes(user.role)) {
    throw new AppError('Only supervisors (Admin / Super Admin / Sales Manager) can add management notes', 403, 'FORBIDDEN');
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new AppError('Management note text is required', 400, 'NOTE_REQUIRED');
  }
  const lead = await Lead.findOne({ _id: id, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, lead.assignedTo);

  const now = new Date();
  lead.managementNotes.push({
    text: cleanText,
    addedBy: user._id,
    addedByName: user.fullName,
    addedAt: now,
  });
  await lead.save();

  await LeadActivity.create({
    lead: lead._id,
    leadCode: lead.leadId,
    clientName: lead.clientName || lead.businessName,
    actionType: 'management_note',
    activityType: 'Other',
    description: `Management supervision note added by ${user.fullName}`,
    employeeName: user.fullName,
    employeeCode: user.employeeId || '',
    remarksEntered: cleanText,
    performedBy: user._id,
  });

  return getLeadById(lead._id, user);
}

async function deleteLead(id, user) {
  if (user.role === ROLES.SALES_EXECUTIVE || user.role === ROLES.SALES_MANAGER) {
    throw new AppError('Only Super Admin or authorized Admin can delete leads', 403, 'FORBIDDEN');
  }
  const lead = await Lead.findOne({ _id: id, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');
  lead.isDeleted = true;
  await lead.save();
  return { deleted: true, leadId: lead.leadId };
}

module.exports = {
  normalizeMobile,
  isValidPhone,
  getConfiguredLeadStatuses,
  updateConfiguredLeadStatuses,
  detectDuplicates,
  createLead,
  listLeads,
  getLeadById,
  updateLead,
  logFollowUp,
  assignLead,
  bulkAssignLeads,
  addLeadNote,
  addManagementNote,
  deleteLead,
};
