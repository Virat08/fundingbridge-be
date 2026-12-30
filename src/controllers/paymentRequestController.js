const asyncHandler = require('../utils/asyncHandler');
const paymentRequestService = require('../services/paymentRequestService');
const { logAudit } = require('../middleware/audit');

function extractRequestOrigin(req) {
  const origin = req.get('origin');
  if (origin) return origin;
  const referer = req.get('referer');
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return '';
    }
  }
  return '';
}

exports.list = asyncHandler(async (req, res) => {
  const items = await paymentRequestService.listPaymentRequests(req.query, req.user, extractRequestOrigin(req));
  res.json({ success: true, data: items });
});

exports.create = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.createPaymentRequest(req.body, req.user, extractRequestOrigin(req));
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
  const pr = await paymentRequestService.generateGatewayLink(req.params.id, req.user, extractRequestOrigin(req));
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
  const pr = await paymentRequestService.handleRazorpayWebhook(req.headers, req.body);
  res.json({ success: true, data: pr });
});

exports.getPublicDetails = asyncHandler(async (req, res) => {
  const data = await paymentRequestService.getPublicPaymentRequest(req.params.requestId, req.query.sig);
  res.json({ success: true, data });
});

exports.createPublicRazorpayOrder = asyncHandler(async (req, res) => {
  const data = await paymentRequestService.createPublicRazorpayOrder(req.params.requestId, req.query.sig || req.body?.sig);
  res.json({ success: true, data });
});

exports.verifyPublicRazorpayPayment = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.verifyPublicRazorpayPayment({
    requestId: req.params.requestId,
    sig: req.query.sig || req.body?.sig,
    ...req.body,
  });
  res.json({ success: true, data: { requestId: pr.requestId, status: pr.status, paidAt: pr.paidAt } });
});

exports.remove = asyncHandler(async (req, res) => {
  const pr = await paymentRequestService.deletePaymentRequest(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_PAYMENT_REQUEST',
    module: 'PaymentRequests',
    targetType: 'PaymentRequest',
    targetId: req.params.id,
    summary: `Super Admin deleted payment request ${pr.requestId} (${pr.clientName}, INR ${pr.amount})`,
  });
  res.json({ success: true, message: `Payment request ${pr.requestId} deleted` });
});
