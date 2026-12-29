const asyncHandler = require('../utils/asyncHandler');
const verificationQueueService = require('../services/verificationQueueService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const items = await verificationQueueService.listVerificationQueue(req.query, req.user);
  res.json({ success: true, data: items });
});

exports.submit = asyncHandler(async (req, res) => {
  const proof = await verificationQueueService.submitPaymentProof({
    file: req.file,
    body: req.body,
    user: req.user,
    ipAddress: req.ip,
  });
  await logAudit({
    req,
    action: 'SUBMIT_VERIFICATION_PROOF',
    module: 'VerificationQueue',
    targetType: 'VerificationProof',
    targetId: proof._id,
    summary: `Submitted payment proof ${proof.proofCode} for ${proof.applicationNumber} (INR ${proof.amount})`,
  });
  res.status(201).json({ success: true, data: proof });
});

exports.review = asyncHandler(async (req, res) => {
  const updated = await verificationQueueService.reviewVerificationProof(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'REVIEW_VERIFICATION_PROOF',
    module: 'VerificationQueue',
    targetType: 'VerificationProof',
    targetId: updated._id,
    summary: `Verification proof ${updated.proofCode} marked ${updated.status}`,
  });
  res.json({ success: true, data: updated });
});

exports.remove = asyncHandler(async (req, res) => {
  const proof = await verificationQueueService.deleteVerificationProof(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_VERIFICATION_PROOF',
    module: 'VerificationQueue',
    targetType: 'VerificationProof',
    targetId: req.params.id,
    summary: `Super Admin deleted payment proof ${proof.proofCode} (${proof.companyName}, INR ${proof.amount})`,
  });
  res.json({ success: true, message: `Verification proof ${proof.proofCode} deleted` });
});
