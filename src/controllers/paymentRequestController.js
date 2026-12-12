const asyncHandler = require('../utils/asyncHandler');
const paymentRequestService = require('../services/paymentRequestService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const items = await paymentRequestService.listPaymentRequests(req.query, req.user);
  res.json({ success: true, data: items });
});

exports.create = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.createPaymentRequest(req.body, req.user);
  await logAudit({
    req,
    action: 'CREATE_PAYMENT_REQUEST',
    module: 'PaymentRequests',
    targetType: 'PaymentRequest',
    targetId: pr._id,
    summary: `Created payment request ${pr.requestId} for ${pr.clientName} (INR ${pr.amount})`,
  });
  res.status(201).json({ success: true, data: pr });
});

exports.generateLink = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.generateGatewayLink(req.params.id, req.user);
  res.json({ success: true, data: pr });
});

exports.cancel = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.cancelPaymentRequest(req.params.id, req.user);
  res.json({ success: true, data: pr });
});

exports.reconcile = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.settlePaymentRequest({
    requestId: req.params.id,
    gatewayPaymentId: req.body.gatewayPaymentId,
    adminUser: req.user,
    notes: req.body.notes || '',
  });
  await logAudit({
    req,
    action: 'RECONCILE_PAYMENT_REQUEST',
    module: 'PaymentRequests',
    targetType: 'PaymentRequest',
    targetId: pr._id,
    summary: `Admin reconciled payment request ${pr.requestId} as Paid`,
  });
  res.json({ success: true, data: pr });
});

exports.webhook = asyncHandler(async (req, res) => {
  const { requestId, gatewayPaymentId, signature } = req.body;
  const pr = await paymentRequestService.settlePaymentRequest({
    requestId,
    gatewayPaymentId,
    signature,
  });
  res.json({ success: true, data: pr });
});
