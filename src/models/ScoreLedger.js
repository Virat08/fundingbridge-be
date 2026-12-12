const mongoose = require('mongoose');

const scoreLedgerSchema = new mongoose.Schema(
  {
    entryCode: { type: String, required: true, unique: true, index: true },
    sourceKey: { type: String, required: true, unique: true, index: true },
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', default: null, index: true },
    applicationNumber: { type: String, default: '' },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', default: null },
    verificationProof: { type: mongoose.Schema.Types.ObjectId, ref: 'VerificationProof', default: null },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    serviceName: { type: String, default: '' },
    serviceColor: { type: String, default: '#0F2547' },
    bookingDate: { type: Date, default: Date.now },
    entryDate: { type: Date, default: Date.now, index: true },
    description: { type: String, required: true, trim: true },
    roleTag: { type: String, default: 'Assigned' },
    grossCredit: { type: Number, default: 0, min: 0 },
    gstDeduction: { type: Number, default: 0, min: 0 },
    serviceDeduction: { type: Number, default: 0, min: 0 },
    sharedGiven: { type: Number, default: 0, min: 0 },
    otherDebit: { type: Number, default: 0, min: 0 },
    totalDebit: { type: Number, default: 0, min: 0 },
    netScoreImpact: { type: Number, default: 0 },
    status: { type: String, enum: ['Active', 'Reversed'], default: 'Active', index: true },
  },
  { timestamps: true }
);

scoreLedgerSchema.index({ employee: 1, entryDate: 1 });

module.exports = mongoose.model('ScoreLedger', scoreLedgerSchema);
