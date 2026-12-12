const mongoose = require('mongoose');

const commissionSchema = new mongoose.Schema(
  {
    commissionId: { type: String, required: true, unique: true, index: true },
    sourceEventKey: { type: String, required: true, unique: true, index: true },
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', default: null, index: true },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    serviceName: { type: String, trim: true, default: '' },
    eligibleRevenue: { type: Number, required: true, min: 0 },
    commissionType: {
      type: String,
      enum: ['fixed_per_conversion', 'percentage_revenue', 'service_wise', 'custom_employee'],
      required: true,
    },
    rateApplied: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ['Pending', 'Approved', 'Paid', 'Cancelled'],
      default: 'Pending',
      index: true,
    },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    payoutReference: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Commission', commissionSchema);
