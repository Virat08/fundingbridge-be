const asyncHandler = require('../utils/asyncHandler');
const financeService = require('../services/financeService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const data = await financeService.listPayments(req.query, req.user);
  res.json({ success: true, data });
});

exports.getById = asyncHandler(async (req, res) => {
  const payment = await financeService.getPaymentById(req.params.id, req.user);
  res.json({ success: true, data: payment });
});

exports.create = asyncHandler(async (req, res) => {
  const payment = await financeService.recordPayment(req.body, req.user);
  await logAudit({
    req,
    action: 'RECORD_PAYMENT',
    module: 'Payments',
    targetType: 'Payment',
    targetId: payment._id,
    summary: `Recorded payment ${payment.paymentId} of INR ${payment.amountReceived} (${payment.verificationStatus})`,
  });
  res.status(201).json({ success: true, data: payment });
});

exports.verify = asyncHandler(async (req, res) => {
  const payment = await financeService.verifyPayment(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'VERIFY_PAYMENT',
    module: 'Payments',
    targetType: 'Payment',
    targetId: payment._id,
    summary: `Payment ${payment.paymentId} verification updated to ${payment.verificationStatus}`,
  });
  res.json({ success: true, data: payment });
});

exports.remove = asyncHandler(async (req, res) => {
  const payment = await financeService.deletePayment(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_PAYMENT',
    module: 'Payments',
    targetType: 'Payment',
    targetId: req.params.id,
    summary: `Super Admin deleted payment ${payment.paymentId} (INR ${payment.amountReceived})`,
  });
  res.json({ success: true, message: `Payment ${payment.paymentId} deleted` });
});
