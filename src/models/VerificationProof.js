const mongoose = require('mongoose');

const VERIFICATION_STATUSES = [
  'Pending Verification',
  'Approved',
  'Rejected',
  'Cancelled',
  'Additional Proof Required',
];

const verificationProofSchema = new mongoose.Schema(
  {
    proofCode: { type: String, required: true, unique: true, index: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', required: true, index: true },
    applicationNumber: { type: String, required: true, trim: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    companyName: { type: String, required: true, trim: true },
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', default: null },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    amount: { type: Number, required: true, min: 0.01 },
    withGst: { type: Boolean, default: true },
    gstPercent: { type: Number, default: 18, min: 0, max: 100 },
    gstAmount: { type: Number, default: 0, min: 0 },
    paymentMode: { type: String, default: 'Bank Transfer' },
    transactionReference: { type: String, trim: true, default: '' },
    proofDocument: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', default: null },
    proofFilename: { type: String, default: '' },
    status: {
      type: String,
      enum: VERIFICATION_STATUSES,
      default: 'Pending Verification',
      index: true,
    },
    employeeNotes: { type: String, trim: true, default: '' },
    adminRemarks: { type: String, trim: true, default: '' },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const VerificationProof = mongoose.model('VerificationProof', verificationProofSchema);
VerificationProof.VERIFICATION_STATUSES = VERIFICATION_STATUSES;

module.exports = VerificationProof;
