const mongoose = require('mongoose');

const clientSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, unique: true, index: true },
    clientName: { type: String, required: true, trim: true, maxlength: 200 },
    contactPerson: { type: String, required: true, trim: true, maxlength: 120 },
    mobile: { type: String, required: true, trim: true, unique: true, index: true },
    alternateMobile: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true, default: '', index: true },
    businessDetails: {
      businessType: { type: String, trim: true, default: '' },
      companyName: { type: String, trim: true, default: '' },
      industry: { type: String, trim: true, default: '' },
      pan: { type: String, trim: true, uppercase: true, default: '' },
      aadhaar: { type: String, trim: true, default: '' },
      udyamNumber: { type: String, trim: true, uppercase: true, default: '' },
      cin: { type: String, trim: true, uppercase: true, default: '' },
      annualTurnover: { type: Number, default: 0, min: 0 },
    },
    address: {
      line1: { type: String, trim: true, default: '' },
      line2: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: '' },
      state: { type: String, trim: true, default: '' },
      pincode: { type: String, trim: true, default: '' },
    },
    aadhaarNumber: { type: String, trim: true, default: '', index: true },
    gstin: { type: String, trim: true, uppercase: true, default: '', index: true },
    servicesPurchased: [
      {
        service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' },
        serviceName: { type: String, trim: true },
        agreedFee: { type: Number, default: 0, min: 0 },
        gstPercent: { type: Number, default: 18, min: 0 },
        purchasedAt: { type: Date, default: Date.now },
      },
    ],
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    sourceLead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null },
    totalAgreedFees: { type: Number, default: 0, min: 0 },
    totalAmountPaid: { type: Number, default: 0, min: 0 },
    outstandingAmount: { type: Number, default: 0, min: 0 },
    communicationHistory: [
      {
        channel: { type: String, enum: ['Call', 'Email', 'Meeting', 'WhatsApp', 'Note'], default: 'Note' },
        summary: { type: String, required: true, trim: true },
        loggedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        loggedAt: { type: Date, default: Date.now },
      },
    ],
    status: { type: String, enum: ['active', 'inactive', 'archived'], default: 'active', index: true },
    notes: { type: String, trim: true, default: '' },
    lastLoginAt: { type: Date, default: null },
    joinedAt: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

clientSchema.index({ clientName: 'text', contactPerson: 'text', mobile: 'text', email: 'text', clientId: 'text', gstin: 'text' });

module.exports = mongoose.model('Client', clientSchema);
