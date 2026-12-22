const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema(
  {
    paymentId: { type: String, required: true, unique: true, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    clientName: { type: String, required: true, trim: true },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true, index: true },
    invoiceNumber: { type: String, required: true, trim: true },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    serviceName: { type: String, trim: true, default: '' },
    totalAgreedAmount: { type: Number, required: true, min: 0 },
    withGst: { type: Boolean, default: true },
    gstPercent: { type: Number, default: 18, min: 0, max: 100 },
    gstAmount: { type: Number, default: 0, min: 0 },
    amountReceived: { type: Number, required: true, min: 0.01 },
    remainingAmount: { type: Number, required: true, min: 0 },
    paymentDate: { type: Date, default: Date.now, index: true },
    dueDate: { type: Date, default: null },
    paymentMode: {
      type: String,
      enum: ['UPI', 'NEFT', 'RTGS', 'IMPS', 'Bank Transfer', 'Cheque', 'Card', 'Cash', 'Razorpay', 'Other'],
      default: 'Bank Transfer',
    },
    transactionReference: { type: String, trim: true, default: '' },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    paymentStatus: {
      type: String,
      enum: ['Pending', 'Partially Paid', 'Paid', 'Overdue', 'Refunded'],
      default: 'Pending',
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: ['pending_verification', 'verified', 'rejected'],
      default: 'pending_verification',
      index: true,
    },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt: { type: Date, default: null },
    verificationNotes: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Payment', paymentSchema);
