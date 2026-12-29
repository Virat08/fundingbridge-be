const mongoose = require('mongoose');

const PAYMENT_REQUEST_STATUSES = [
  'Draft',
  'Created',
  'Link Created',
  'Paid',
  'Expired',
  'Failed',
  'Cancelled',
];

const paymentRequestSchema = new mongoose.Schema(
  {
    requestId: { type: String, required: true, unique: true, index: true },
    description: { type: String, required: true, trim: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    clientName: { type: String, required: true, trim: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', default: null, index: true },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    schemes: [{ type: String, trim: true }],
    schemeName: { type: String, trim: true, default: '' },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    baseAmount: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    gstPercent: { type: Number, default: 18, min: 0 },
    gstAmount: { type: Number, default: 0, min: 0 },
    amount: { type: Number, required: true, min: 1 },
    paymentLink: { type: String, default: '' },
    greetingMessage: { type: String, default: '' },
    gatewayProvider: { type: String, enum: ['razorpay', 'cashfree', 'fundingbridge_gateway'], default: 'razorpay' },
    gatewayPaymentLinkId: { type: String, default: '', index: true },
    gatewayOrderId: { type: String, default: '', index: true },
    gatewaySignature: { type: String, default: '' },
    gatewayPaymentId: { type: String, default: '' },
    linkStatus: {
      type: String,
      enum: ['Draft', 'Created', 'Paid', 'Expired', 'Failed', 'Cancelled'],
      default: 'Draft',
    },
    status: {
      type: String,
      enum: PAYMENT_REQUEST_STATUSES,
      default: 'Draft',
      index: true,
    },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
    paidAt: { type: Date, default: null },
    verifiedByAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reconciliationNotes: { type: String, trim: true, default: '' },
    history: [
      {
        status: String,
        note: String,
        actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        at: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

const PaymentRequest = mongoose.model('PaymentRequest', paymentRequestSchema);
PaymentRequest.PAYMENT_REQUEST_STATUSES = PAYMENT_REQUEST_STATUSES;

module.exports = PaymentRequest;
