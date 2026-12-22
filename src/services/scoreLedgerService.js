const ScoreLedger = require('../models/ScoreLedger');
const Application = require('../models/Application');
const Service = require('../models/Service');
const Lead = require('../models/Lead');
const FollowUp = require('../models/FollowUp');
const { nextDailySequenceId } = require('../utils/idGenerator');
const { getDateRange, toISTDateKey, getISTDayBounds } = require('../utils/dateUtils');

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * Posts an idempotent ScoreLedger entry when a payment or payment proof is verified.
 * Formula: Net Score = Eligible Credits - GST Deductions - Service Deductions - Shared Given - Other Debits
 */
async function postScoreLedgerForVerifiedPayment({
  sourceKey,
  employeeId,
  application = null,
  payment = null,
  verificationProof = null,
  grossCredit,
  gstPercent = 18,
  serviceDeduction = 0,
  sharedGiven = 0,
  otherDebit = 0,
  roleTag = 'Assigned',
  bookingDate = new Date(),
  session = null,
}) {
  const existing = await ScoreLedger.findOne({ sourceKey }).session(session);
  if (existing) return existing;

  let serviceDoc = null;
  if (application?.service) {
    serviceDoc = await Service.findById(application.service).session(session).lean();
  }

  const gross = round2(grossCredit);
  const paymentHasGst = payment?.withGst !== false && Number(gstPercent) > 0;
  // Inclusive GST extraction: only deduct GST when payment was recorded With GST
  const gstDeduction = !paymentHasGst
    ? 0
    : payment?.gstAmount > 0 && payment?.totalAgreedAmount > 0 && payment?.gstAmount >= gross * 0.25
      ? round2((gross * payment.gstAmount) / payment.totalAgreedAmount)
      : payment?.gstAmount > 0 && payment.gstAmount < gross
        ? round2(payment.gstAmount)
        : gstPercent > 0
          ? round2(gross - gross / (1 + gstPercent / 100))
          : 0;

  const svcDed = round2(serviceDeduction ?? application?.serviceDeduction ?? serviceDoc?.serviceDeduction ?? 0);
  const shared = round2(sharedGiven ?? application?.sharedGiven ?? 0);
  const other = round2(otherDebit || 0);
  const totalDebit = round2(gstDeduction + svcDed + shared + other);
  const netScoreImpact = round2(gross - totalDebit);

  const entryCode = await nextDailySequenceId('score_ledger', 'SCR', 4, session);
  const [created] = await ScoreLedger.create(
    [
      {
        entryCode,
        sourceKey,
        employee: employeeId,
        application: application?._id || null,
        applicationNumber: application?.applicationId || payment?.invoiceNumber || '',
        payment: payment?._id || null,
        verificationProof: verificationProof?._id || null,
        service: serviceDoc?._id || application?.service || null,
        serviceName: application?.serviceName || serviceDoc?.name || 'Advisory Service',
        serviceColor: application?.serviceColor || serviceDoc?.color || '#0F2547',
        bookingDate: bookingDate || new Date(),
        entryDate: payment?.paymentDate || new Date(),
        description: application?.applicationId || payment?.paymentId || 'Verified Application Payment',
        roleTag,
        grossCredit: gross,
        gstDeduction,
        serviceDeduction: svcDed,
        sharedGiven: shared,
        otherDebit: other,
        totalDebit,
        netScoreImpact,
      },
    ],
    { session }
  );

  return created;
}

async function getSalesExecOverview(userId, queryParams = {}) {
  const { start, end } = getDateRange(queryParams.datePreset || 'all', queryParams.startDate, queryParams.endDate);
  const dateFilter = start && end ? { entryDate: { $gte: start, $lte: end } } : {};

  const entries = await ScoreLedger.find({ employee: userId, status: 'Active', ...dateFilter })
    .sort({ entryDate: 1 })
    .lean();

  const kpis = entries.reduce(
    (acc, e) => {
      acc.receivedCredits = round2(acc.receivedCredits + e.grossCredit);
      acc.gstAmount = round2(acc.gstAmount + e.gstDeduction);
      acc.serviceDeduction = round2(acc.serviceDeduction + e.serviceDeduction);
      acc.sharedGiven = round2(acc.sharedGiven + e.sharedGiven);
      acc.netScore = round2(acc.netScore + e.netScoreImpact);
      if (e.application) acc.appIds.add(String(e.application));
      acc.transactionsCounted += 1;
      return acc;
    },
    {
      netScore: 0,
      receivedCredits: 0,
      gstAmount: 0,
      serviceDeduction: 0,
      sharedGiven: 0,
      transactionsCounted: 0,
      appIds: new Set(),
    }
  );

  // Build exact last 6 months trend (IST)
  const now = new Date();
  const months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleString('en-US', { month: 'short' });
    months.push({ key, month: label, credits: 0, debits: 0, netScore: 0 });
  }
  const monthMap = new Map(months.map((m) => [m.key, m]));

  const all6mStart = new Date(`${months[0].key}-01T00:00:00.000+05:30`);
  const recentEntries = await ScoreLedger.find({
    employee: userId,
    status: 'Active',
    entryDate: { $gte: all6mStart },
  }).lean();

  for (const e of recentEntries) {
    const key = toISTDateKey(e.entryDate).slice(0, 7);
    const bucket = monthMap.get(key);
    if (bucket) {
      bucket.credits = round2(bucket.credits + e.grossCredit);
      bucket.debits = round2(bucket.debits + e.totalDebit);
      bucket.netScore = round2(bucket.netScore + e.netScoreImpact);
    }
  }

  // Work Watch counts from Application DB + Lead & Follow-up counts from Lead/FollowUp DB
  const appFilter = { $or: [{ assignedTo: userId }, { teamMembers: userId }] };
  const leadScopeFilter = { assignedTo: userId, isDeleted: false };
  const { start: todayStart, end: todayEnd } = getISTDayBounds(toISTDateKey(new Date()));

  const [
    activeApplications,
    pendingVerification,
    completedApplications,
    closeByShares,
    totalAssignedLeads,
    newLeadsCount,
    contactedLeadsCount,
    docsReceivedCount,
    callbacksPendingCount,
    notAnsweredCount,
    interestedLeadsCount,
    notInterestedCount,
    todaysFollowUpsCount,
    overdueFollowUpsCount,
  ] = await Promise.all([
    Application.countDocuments({
      ...appFilter,
      currentStatus: { $nin: ['Completed', 'Rejected', 'Funding Disbursed'] },
    }),
    Application.countDocuments({ ...appFilter, verificationStatus: 'Pending Verification' }),
    Application.countDocuments({
      ...appFilter,
      currentStatus: { $in: ['Completed', 'Funding Disbursed', 'Approved'] },
    }),
    Application.countDocuments({ closeByEmployee: userId }),
    Lead.countDocuments(leadScopeFilter),
    Lead.countDocuments({ ...leadScopeFilter, status: { $in: ['', null, 'New', 'Not Contacted'] } }),
    Lead.countDocuments({ ...leadScopeFilter, status: { $nin: ['', null, 'New', 'Not Contacted'] } }),
    Lead.countDocuments({ ...leadScopeFilter, status: { $in: ['Docs Recieve', 'Documents Received', 'Documents Pending'] } }),
    Lead.countDocuments({ ...leadScopeFilter, status: { $in: ['Call Back', 'Follow-up Required'] } }),
    Lead.countDocuments({ ...leadScopeFilter, status: 'Not Answered' }),
    Lead.countDocuments({ ...leadScopeFilter, status: 'Interested' }),
    Lead.countDocuments({ ...leadScopeFilter, status: { $in: ['Not Intersted', 'Not Interested', 'Lost'] } }),
    FollowUp.countDocuments({
      assignedTo: userId,
      status: { $in: ['Pending', 'Scheduled', 'Due Today', 'Overdue', 'Rescheduled'] },
      scheduledAt: { $gte: todayStart, $lte: todayEnd },
    }),
    FollowUp.countDocuments({
      assignedTo: userId,
      status: { $in: ['Pending', 'Scheduled', 'Due Today', 'Overdue', 'Rescheduled'] },
      scheduledAt: { $lt: new Date() },
    }),
  ]);

  return {
    kpis: {
      netScore: kpis.netScore,
      receivedCredits: kpis.receivedCredits,
      gstAmount: kpis.gstAmount,
      serviceDeduction: kpis.serviceDeduction,
      sharedGiven: kpis.sharedGiven,
      applicationsCounted: kpis.appIds.size,
    },
    scoreTrend: months,
    workWatch: {
      activeApplications,
      pendingVerification,
      completedApplications,
      transactionsCounted: kpis.transactionsCounted,
      closeByShares,
    },
    leadStats: {
      totalAssignedLeads,
      newLeads: newLeadsCount,
      contactedLeads: contactedLeadsCount,
      docsReceived: docsReceivedCount,
      callbacksPending: callbacksPendingCount,
      notAnswered: notAnsweredCount,
      interestedLeads: interestedLeadsCount,
      notInterestedLeads: notInterestedCount,
      todaysFollowUps: todaysFollowUpsCount,
      overdueFollowUps: overdueFollowUpsCount,
    },
  };
}

async function getMyScorecard(userId, queryParams = {}) {
  const { start, end } = getDateRange(queryParams.datePreset || 'all', queryParams.startDate, queryParams.endDate);
  const filter = { employee: userId, status: 'Active' };
  if (start && end) filter.entryDate = { $gte: start, $lte: end };

  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ applicationNumber: rx }, { serviceName: rx }, { description: rx }, { entryCode: rx }];
  }

  const chronological = await ScoreLedger.find(filter)
    .populate('application', 'applicationId clientName currentStatus')
    .populate('payment', 'paymentId paymentMode transactionReference')
    .sort({ entryDate: 1, createdAt: 1 })
    .lean();

  let runningBalance = 0;
  const appIds = new Set();
  let totalCredits = 0;
  let totalGst = 0;
  let totalServiceDeduction = 0;
  let totalSharedGiven = 0;

  const entriesWithBalance = chronological.map((entry) => {
    runningBalance = round2(runningBalance + entry.netScoreImpact);
    totalCredits = round2(totalCredits + entry.grossCredit);
    totalGst = round2(totalGst + entry.gstDeduction);
    totalServiceDeduction = round2(totalServiceDeduction + entry.serviceDeduction);
    totalSharedGiven = round2(totalSharedGiven + entry.sharedGiven);
    if (entry.application) appIds.add(String(entry.application._id || entry.application));

    return {
      ...entry,
      runningBalance,
    };
  });

  // Return newest-first for display while preserving chronological running balance
  const entries = entriesWithBalance.reverse();

  return {
    kpis: {
      totalScore: runningBalance,
      payments: totalCredits,
      gst: totalGst,
      serviceDeduction: totalServiceDeduction,
      sharedGiven: totalSharedGiven,
      applications: appIds.size,
      entriesCount: entries.length,
    },
    entries,
  };
}

module.exports = {
  postScoreLedgerForVerifiedPayment,
  getSalesExecOverview,
  getMyScorecard,
};
