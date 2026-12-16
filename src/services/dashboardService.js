const Lead = require('../models/Lead');
const Client = require('../models/Client');
const Application = require('../models/Application');
const Payment = require('../models/Payment');
const Invoice = require('../models/Invoice');
const FollowUp = require('../models/FollowUp');
const User = require('../models/User');
const Commission = require('../models/Commission');
const VerificationProof = require('../models/VerificationProof');
const AuditLog = require('../models/AuditLog');
const Document = require('../models/Document');
const { getDateRange, getISTDayBounds, toISTDateKey } = require('../utils/dateUtils');
const { buildOwnershipScope, getTeamUserIds, hasCompanyWideScope } = require('../middleware/rbac');
const { getSupersededProformaIds } = require('./financeService');
const { ROLES } = require('../config/roles');

async function getDashboardData(queryParams, user) {
  const preset = queryParams.datePreset || 'all';
  const { start, end } = getDateRange(preset, queryParams.startDate, queryParams.endDate);
  const { start: todayStart, end: todayEnd } = getISTDayBounds(toISTDateKey(new Date()));

  const leadScope = await buildOwnershipScope(user, 'assignedTo');
  const clientScope = await buildOwnershipScope(user, 'assignedTo');
  const appScope = await buildOwnershipScope(user, 'assignedTo');
  const followUpScope = await buildOwnershipScope(user, 'assignedTo');
  const paymentScope = await buildOwnershipScope(user, 'assignedTo');
  const invoiceScope = await buildOwnershipScope(user, 'assignedTo');
  const supersededIds = await getSupersededProformaIds(invoiceScope);
  const activeInvoiceFilter = {
    ...invoiceScope,
    supersededByTaxInvoice: { $ne: true },
    ...(supersededIds.length > 0 ? { _id: { $nin: supersededIds } } : {}),
  };

  const leadDateFilter = start && end ? { leadCreationDate: { $gte: start, $lte: end } } : {};
  const paymentDateFilter = start && end ? { paymentDate: { $gte: start, $lte: end } } : {};
  const appDateFilter = start && end ? { applicationDate: { $gte: start, $lte: end } } : {};

  const leadMatch = { ...leadScope, isDeleted: false, ...leadDateFilter };
  const todayLeadMatch = { ...leadScope, isDeleted: false, leadCreationDate: { $gte: todayStart, $lte: todayEnd } };

  const [
    totalLeads,
    todaysLeads,
    newLeads,
    contactedLeads,
    interestedLeads,
    convertedLeads,
    lostLeads,
    followUpsDue,
    totalClients,
    activeApplications,
    completedApplications,
    pendingApplications,
    employeeCount,
    verifiedPaymentsAgg,
    pendingInvoicesAgg,
    monthlyLeadsAgg,
    employeePerfAgg,
    leadSourceAgg,
    appStatusAgg,
    monthlyRevAgg,
    serviceRevAgg,
    myCommissionsAgg,
  ] = await Promise.all([
    Lead.countDocuments(leadMatch),
    Lead.countDocuments(todayLeadMatch),
    Lead.countDocuments({ ...leadMatch, status: { $in: ['', null, 'New', 'Not Contacted'] } }),
    Lead.countDocuments({ ...leadMatch, status: { $nin: ['', null, 'New', 'Not Contacted'] } }),
    Lead.countDocuments({ ...leadMatch, status: 'Interested' }),
    Lead.countDocuments({ ...leadMatch, status: 'Converted' }),
    Lead.countDocuments({ ...leadMatch, status: { $in: ['Lost', 'Not Interested', 'Not Intersted'] } }),
    FollowUp.countDocuments({
      ...followUpScope,
      status: { $in: ['Pending', 'Scheduled', 'Due Today', 'Overdue', 'Rescheduled'] },
      scheduledAt: { $lte: todayEnd },
    }),
    Client.countDocuments(clientScope),
    Application.countDocuments({
      ...appScope,
      ...appDateFilter,
      currentStatus: { $nin: ['Completed', 'Rejected', 'Funding Disbursed'] },
    }),
    Application.countDocuments({
      ...appScope,
      ...appDateFilter,
      currentStatus: { $in: ['Completed', 'Funding Disbursed', 'Approved'] },
    }),
    Application.countDocuments({
      ...appScope,
      ...appDateFilter,
      currentStatus: { $in: ['New Application', 'Documentation Pending', 'Under Review', 'Query Raised', 'On Hold'] },
    }),
    [ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)
      ? hasCompanyWideScope(user)
        ? User.countDocuments({ status: 'active' })
        : User.countDocuments({ reportingManager: user._id, status: 'active' })
      : user.role === ROLES.SALES_MANAGER
        ? User.countDocuments({ reportingManager: user._id, status: 'active' })
        : Promise.resolve(1),

    Payment.aggregate([
      { $match: { ...paymentScope, ...paymentDateFilter, verificationStatus: 'verified', paymentStatus: { $ne: 'Refunded' } } },
      { $group: { _id: null, total: { $sum: '$amountReceived' } } },
    ]),
    Invoice.aggregate([
      { $match: { ...activeInvoiceFilter, status: { $in: ['Issued', 'Pending', 'Partially Paid', 'Overdue'] }, remainingAmount: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' } } },
    ]),

    // Chart 1 & 2: Monthly Lead Generation & Conversion
    Lead.aggregate([
      { $match: { ...leadScope, isDeleted: false } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m', date: '$leadCreationDate', timezone: 'Asia/Kolkata' } },
          total: { $sum: 1 },
          converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } },
        },
      },
      { $sort: { _id: 1 } },
      { $limit: 12 },
    ]),

    // Chart 3: Employee Performance (for Exec, only self!)
    Lead.aggregate([
      { $match: { ...leadScope, isDeleted: false, assignedTo: { $ne: null } } },
      {
        $group: {
          _id: '$assignedTo',
          leads: { $sum: 1 },
          converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } },
        },
      },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'emp' } },
      { $unwind: '$emp' },
      {
        $project: {
          name: '$emp.fullName',
          employeeId: '$emp.employeeId',
          leads: 1,
          converted: 1,
          conversionRate: {
            $cond: [{ $gt: ['$leads', 0] }, { $round: [{ $multiply: [{ $divide: ['$converted', '$leads'] }, 100] }, 1] }, 0],
          },
        },
      },
      { $sort: { converted: -1, leads: -1 } },
      { $limit: 10 },
    ]),

    // Chart 6: Lead Source Analysis
    Lead.aggregate([
      { $match: leadMatch },
      { $group: { _id: '$leadSource', count: { $sum: 1 } } },
      { $project: { source: { $ifNull: ['$_id', 'Direct'] }, count: 1, _id: 0 } },
      { $sort: { count: -1 } },
    ]),

    // Chart 7: Application Status Distribution
    Application.aggregate([
      { $match: { ...appScope, ...appDateFilter } },
      { $group: { _id: '$currentStatus', count: { $sum: 1 } } },
      { $project: { status: '$_id', count: 1, _id: 0 } },
      { $sort: { count: -1 } },
    ]),

    // Chart 4 & 8: Monthly Revenue & Collection Trends (scoped!)
    Payment.aggregate([
      { $match: { ...paymentScope, verificationStatus: 'verified', paymentStatus: { $ne: 'Refunded' } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m', date: '$paymentDate', timezone: 'Asia/Kolkata' } },
          collected: { $sum: '$amountReceived' },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      { $limit: 12 },
    ]),

    // Chart 5: Service-wise Revenue (scoped!)
    Payment.aggregate([
      { $match: { ...paymentScope, ...paymentDateFilter, verificationStatus: 'verified', paymentStatus: { $ne: 'Refunded' } } },
      {
        $group: {
          _id: { $ifNull: ['$serviceName', 'Advisory Service'] },
          revenue: { $sum: '$amountReceived' },
        },
      },
      { $project: { service: '$_id', revenue: 1, _id: 0 } },
      { $sort: { revenue: -1 } },
      { $limit: 8 },
    ]),

    Commission.aggregate([
      { $match: user.role === ROLES.SALES_EXECUTIVE ? { employee: user._id } : {} },
      { $group: { _id: '$status', total: { $sum: '$amount' } } },
    ]),
  ]);

  const totalPaymentsReceived = Math.round((verifiedPaymentsAgg[0]?.total || 0) * 100) / 100;
  const pendingPayments = Math.round((pendingInvoicesAgg[0]?.total || 0) * 100) / 100;
  const totalRevenue = totalPaymentsReceived;

  const isExec = user.role === ROLES.SALES_EXECUTIVE;
  const isCompanyWide = hasCompanyWideScope(user);
  const commissionSummary = myCommissionsAgg.reduce(
    (acc, item) => {
      acc[item._id.toLowerCase()] = item.total;
      acc.total += item.total;
      return acc;
    },
    { pending: 0, approved: 0, paid: 0, total: 0 }
  );

  // Operational widgets: Admin/Super Admin counts, pending approvals, overdue payments, recent activities
  const teamIds = !isCompanyWide && !isExec ? await getTeamUserIds(user) : null;
  const vqFilter = isCompanyWide
    ? { status: 'Pending Verification' }
    : isExec
      ? { employee: user._id, status: 'Pending Verification' }
      : { employee: { $in: teamIds }, status: 'Pending Verification' };

  const [
    totalAdmins,
    totalSalesExecutives,
    pendingApprovalsList,
    overdueInvoicesList,
    pendingDocumentsCount,
    recentActivitiesList,
  ] = await Promise.all([
    user.role === ROLES.SUPER_ADMIN ? User.countDocuments({ role: ROLES.ADMIN, status: 'active' }) : Promise.resolve(0),
    isCompanyWide
      ? User.countDocuments({ role: ROLES.SALES_EXECUTIVE, status: 'active' })
      : !isExec
        ? User.countDocuments({ reportingManager: user._id, role: ROLES.SALES_EXECUTIVE, status: 'active' })
        : Promise.resolve(0),
    VerificationProof.find(vqFilter)
      .populate('employee', 'fullName employeeId')
      .populate('application', '_id applicationId clientName')
      .sort({ createdAt: -1 })
      .limit(6)
      .lean(),
    Invoice.find({
      ...activeInvoiceFilter,
      remainingAmount: { $gt: 0 },
      dueDate: { $lt: new Date() },
      status: { $nin: ['Paid', 'Cancelled', 'Refunded'] },
    })
      .select('invoiceNumber clientName remainingAmount dueDate status')
      .sort({ dueDate: 1 })
      .limit(6)
      .lean(),
    Document.countDocuments({
      ...(await buildOwnershipScope(user, 'ownerEmployee')),
      isDeleted: false,
      status: { $in: ['Uploaded', 'Under Review'] },
    }),
    user.role === ROLES.SUPER_ADMIN
      ? AuditLog.find().select('actorEmail actorRole action module summary createdAt').sort({ createdAt: -1 }).limit(8).lean()
      : Promise.resolve([]),
  ]);

  return {
    scope: isExec ? 'self' : isCompanyWide ? 'company' : 'team',
    kpis: {
      totalLeads,
      todaysLeads,
      newLeads,
      contactedLeads,
      interestedLeads,
      followUpsDue,
      convertedLeads,
      lostLeads,
      totalClients,
      activeApplications,
      completedApplications,
      pendingApplications,
      // For Sales Executive: these reflect ONLY their own assigned clients' payments, NEVER company-wide revenue
      totalPaymentsReceived,
      pendingPayments,
      totalRevenue: isExec ? null : totalRevenue,
      employeeCount,
      totalAdmins,
      totalSalesExecutives,
      pendingApprovalsCount: pendingApprovalsList.length,
      pendingDocumentsCount,
      myCommissions: commissionSummary,
    },
    widgets: {
      pendingApprovals: pendingApprovalsList,
      overduePayments: overdueInvoicesList,
      recentActivities: recentActivitiesList,
    },
    charts: {
      monthlyLeadGeneration: monthlyLeadsAgg.map((m) => ({
        month: m._id,
        leads: m.total,
        converted: m.converted,
        conversionRate: m.total > 0 ? Math.round((m.converted / m.total) * 1000) / 10 : 0,
      })),
      leadConversionRate: monthlyLeadsAgg.map((m) => ({
        month: m._id,
        rate: m.total > 0 ? Math.round((m.converted / m.total) * 1000) / 10 : 0,
      })),
      employeePerformance: employeePerfAgg,
      monthlyRevenue: isExec ? [] : monthlyRevAgg.map((m) => ({ month: m._id, revenue: m.collected })),
      serviceWiseRevenue: serviceRevAgg,
      leadSourceAnalysis: leadSourceAgg,
      applicationStatusDistribution: appStatusAgg,
      paymentCollectionTrends: monthlyRevAgg.map((m) => ({ month: m._id, collected: m.collected, transactions: m.count })),
    },
  };
}

module.exports = { getDashboardData };
