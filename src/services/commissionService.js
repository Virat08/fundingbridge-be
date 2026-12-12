const mongoose = require('mongoose');
const Commission = require('../models/Commission');
const User = require('../models/User');
const Service = require('../models/Service');
const Setting = require('../models/Setting');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess } = require('../middleware/rbac');
const { nextSequenceId } = require('../utils/idGenerator');
const { ROLES } = require('../config/roles');

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * Computes and creates an idempotent Commission record for a verified Payment.
 * Uses sourceEventKey = `payment:<paymentId>` with a unique DB index so commission
 * can NEVER be calculated twice for the same eligible transaction.
 */
async function calculateCommissionForPayment(payment, session = null) {
  if (!payment || payment.verificationStatus !== 'verified') return null;

  const sourceEventKey = `payment:${String(payment._id)}`;
  const existing = await Commission.findOne({ sourceEventKey }).session(session);
  if (existing) {
    return existing; // Strict idempotency
  }

  const employee = await User.findById(payment.assignedTo).session(session).lean();
  if (!employee) return null;

  const settings = await Setting.findOne({ key: 'global' }).session(session).lean();
  const commSettings = settings?.commissionSettings || {
    defaultType: 'percentage_revenue',
    defaultFixedAmount: 1500,
    defaultPercentage: 5,
  };

  let serviceDoc = null;
  if (payment.service) {
    serviceDoc = await Service.findById(payment.service).session(session).lean();
  }

  // Eligible revenue excludes GST portion proportionally if invoice had GST
  const gstRatio = payment.totalAgreedAmount > 0 ? payment.gstAmount / payment.totalAgreedAmount : 0;
  const eligibleRevenue = round2(payment.amountReceived * (1 - gstRatio));

  let commissionType = 'percentage_revenue';
  let rateApplied = commSettings.defaultPercentage || 5;
  let amount = 0;

  const empStruct = employee.commissionStructure || {};
  const serviceOverride =
    serviceDoc && Array.isArray(empStruct.serviceOverrides)
      ? empStruct.serviceOverrides.find((o) => String(o.serviceId) === String(serviceDoc._id))
      : null;

  if (serviceOverride) {
    commissionType = 'custom_employee';
    rateApplied = serviceOverride.value;
    amount =
      serviceOverride.type === 'fixed'
        ? round2(serviceOverride.value)
        : round2((eligibleRevenue * serviceOverride.value) / 100);
  } else if (empStruct.type === 'fixed' && empStruct.fixedAmount > 0) {
    commissionType = 'custom_employee';
    rateApplied = empStruct.fixedAmount;
    amount = round2(empStruct.fixedAmount);
  } else if (empStruct.type === 'percentage' && empStruct.percentage > 0) {
    commissionType = 'custom_employee';
    rateApplied = empStruct.percentage;
    amount = round2((eligibleRevenue * empStruct.percentage) / 100);
  } else if (serviceDoc && serviceDoc.commissionRule && serviceDoc.commissionRule.value > 0) {
    commissionType = 'service_wise';
    rateApplied = serviceDoc.commissionRule.value;
    amount =
      serviceDoc.commissionRule.type === 'fixed'
        ? round2(serviceDoc.commissionRule.value)
        : round2((eligibleRevenue * serviceDoc.commissionRule.value) / 100);
  } else if (commSettings.defaultType === 'fixed_per_conversion') {
    commissionType = 'fixed_per_conversion';
    rateApplied = commSettings.defaultFixedAmount || 1500;
    amount = round2(rateApplied);
  } else {
    commissionType = 'percentage_revenue';
    rateApplied = commSettings.defaultPercentage || 5;
    amount = round2((eligibleRevenue * rateApplied) / 100);
  }

  if (amount <= 0) return null;

  const commissionId = await nextSequenceId('commission', 'FB-COM', 4, session);
  const [created] = await Commission.create(
    [
      {
        commissionId,
        sourceEventKey,
        employee: employee._id,
        client: payment.client,
        invoice: payment.invoice,
        payment: payment._id,
        service: payment.service || null,
        serviceName: payment.serviceName || '',
        eligibleRevenue,
        commissionType,
        rateApplied,
        amount,
        status: 'Pending',
      },
    ],
    { session }
  );

  return created;
}

async function listCommissions(queryParams, user) {
  const scope = await buildOwnershipScope(user, 'employee');
  const filter = { ...scope };

  if (queryParams.status) filter.status = queryParams.status;
  if (queryParams.employeeId && mongoose.isValidObjectId(queryParams.employeeId)) {
    if (user.role === ROLES.SALES_EXECUTIVE && String(queryParams.employeeId) !== String(user._id)) {
      throw new AppError('Sales Executives can only view their own commissions', 403, 'FORBIDDEN');
    }
    filter.employee = new mongoose.Types.ObjectId(queryParams.employeeId);
  }

  const items = await Commission.find(filter)
    .populate('employee', 'fullName employeeId designation')
    .populate('client', 'clientId clientName')
    .populate('payment', 'paymentId amountReceived paymentDate')
    .populate('approvedBy', 'fullName employeeId')
    .sort({ createdAt: -1 })
    .lean();

  const summary = items.reduce(
    (acc, c) => {
      if (c.status === 'Pending') acc.pending += c.amount;
      if (c.status === 'Approved') acc.approved += c.amount;
      if (c.status === 'Paid') acc.paid += c.amount;
      acc.total += c.amount;
      return acc;
    },
    { pending: 0, approved: 0, paid: 0, total: 0 }
  );

  return { items, summary };
}

async function updateCommissionStatus(id, { status, payoutReference, notes }, user) {
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('Only Super Admin or authorized Admin can approve/pay commissions', 403, 'FORBIDDEN');
  }
  const comm = await Commission.findById(id);
  if (!comm) throw new AppError('Commission record not found', 404, 'NOT_FOUND');

  if (!['Pending', 'Approved', 'Paid', 'Cancelled'].includes(status)) {
    throw new AppError('Invalid commission status', 400, 'INVALID_STATUS');
  }

  comm.status = status;
  if (status === 'Approved' && !comm.approvedAt) {
    comm.approvedBy = user._id;
    comm.approvedAt = new Date();
  }
  if (status === 'Paid') {
    if (!comm.approvedAt) {
      comm.approvedBy = user._id;
      comm.approvedAt = new Date();
    }
    comm.paidAt = new Date();
    if (payoutReference) comm.payoutReference = payoutReference;
  }
  if (notes) comm.notes = notes;
  await comm.save();

  return Commission.findById(comm._id)
    .populate('employee', 'fullName employeeId')
    .populate('client', 'clientId clientName');
}

async function getEmployeeCommissionStatement(employeeId, user) {
  await assertRecordAccess(user, employeeId);
  const items = await Commission.find({ employee: employeeId })
    .populate('client', 'clientId clientName')
    .populate('payment', 'paymentId amountReceived paymentDate')
    .sort({ createdAt: -1 })
    .lean();
  return items;
}

module.exports = {
  calculateCommissionForPayment,
  listCommissions,
  updateCommissionStatus,
  getEmployeeCommissionStatement,
};
