const mongoose = require('mongoose');

const APPLICATION_STATUSES = [
  'New Application',
  'Initial Consultation',
  'Eligibility Checking',
  'Documentation Pending',
  'Documents Received',
  'Application Preparation',
  'Application Submitted',
  'Under Review',
  'Query Raised',
  'Query Resolved',
  'Approved',
  'Rejected',
  'Funding Disbursed',
  'Completed',
  'On Hold',
];

const paymentTermItemSchema = new mongoose.Schema(
  {
    termLabel: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0 },
    amountExclGst: { type: Number, default: 0, min: 0 },
    gstPercent: { type: Number, default: 18, min: 0, max: 100 },
    gstAmount: { type: Number, default: 0, min: 0 },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    serviceName: { type: String, trim: true, default: '' },
    serviceColor: { type: String, default: '#0F2547' },
    dueDate: { type: Date, default: null },
    paymentStatus: {
      type: String,
      enum: ['Pending', 'Partially Paid', 'Paid', 'Overdue'],
      default: 'Pending',
    },
    proofDocument: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', default: null },
    proofFilename: { type: String, default: '' },
  },
  { _id: true }
);

const ownerItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    designation: { type: String, trim: true, default: 'Director' },
    ownershipPercent: { type: Number, default: 0, min: 0, max: 100 },
    din: { type: String, trim: true, uppercase: true, default: '' },
    contact: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const applicationSchema = new mongoose.Schema(
  {
    applicationId: { type: String, required: true, unique: true, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    clientName: { type: String, required: true, trim: true },
    contactPerson: { type: String, trim: true, default: '' },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    serviceName: { type: String, required: true, trim: true },
    serviceColor: { type: String, default: '#0F2547' },
    services: [
      {
        service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
        serviceName: { type: String, trim: true, default: '' },
        serviceColor: { type: String, default: '#0F2547' },
        quantity: { type: Number, default: 1, min: 1 },
        unitPrice: { type: Number, default: 0, min: 0 },
        gstPercent: { type: Number, default: 18, min: 0, max: 100 },
        serviceDeduction: { type: Number, default: 0, min: 0 },
      },
    ],
    schemeName: { type: String, trim: true, default: '' },
    schemes: [{ type: String, trim: true }],
    applicationTitle: { type: String, required: true, trim: true, maxlength: 220 },
    applicationDescription: { type: String, trim: true, default: '' },
    projectDetails: { type: String, trim: true, default: '' },
    specialInstructions: { type: String, trim: true, default: '' },
    fundingRequired: { type: Number, default: 0, min: 0 },
    agreedAmount: { type: Number, default: 0, min: 0 },
    gstMode: { type: String, enum: ['inclusive', 'exclusive', 'none'], default: 'inclusive' },
    gstPercent: { type: Number, default: 18, min: 0, max: 100 },
    totalExclGst: { type: Number, default: 0, min: 0 },
    totalGstAmount: { type: Number, default: 0, min: 0 },
    paymentTerm: { type: String, trim: true, default: 'Term 1' },
    paymentTerms: [paymentTermItemSchema],
    owners: [ownerItemSchema],
    identification: {
      aadhaar: { type: String, trim: true, default: '' },
      pan: { type: String, trim: true, uppercase: true, default: '' },
      gstin: { type: String, trim: true, uppercase: true, default: '' },
      cin: { type: String, trim: true, uppercase: true, default: '' },
      udyamNumber: { type: String, trim: true, uppercase: true, default: '' },
      startupIndiaNumber: { type: String, trim: true, uppercase: true, default: '' },
      otherRegistrations: { type: String, trim: true, default: '' },
    },
    paymentStatus: {
      type: String,
      enum: ['Pending', 'Partially Paid', 'Paid', 'Overdue', 'Refunded'],
      default: 'Pending',
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: ['Not Submitted', 'Pending Verification', 'Approved', 'Rejected', 'Cancelled', 'Additional Proof Required'],
      default: 'Not Submitted',
      index: true,
    },
    serviceDeduction: { type: Number, default: 0, min: 0 },
    shareGivenPercent: { type: Number, default: 0, min: 0, max: 100 },
    sharedGiven: { type: Number, default: 0, min: 0 },
    closeByEmployee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedOutcomeAmount: { type: Number, default: 0, min: 0 },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    teamMembers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    applicationDate: { type: Date, default: Date.now, index: true },
    currentStatus: {
      type: String,
      enum: APPLICATION_STATUSES,
      default: 'New Application',
      index: true,
    },
    documents: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Document' }],
    internalRemarks: [
      {
        text: { type: String, required: true, trim: true },
        addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        addedAt: { type: Date, default: Date.now },
      },
    ],
    clientRemarks: [
      {
        text: { type: String, required: true, trim: true },
        addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        addedAt: { type: Date, default: Date.now },
      },
    ],
    nextActionDate: { type: Date, default: null, index: true },
    nextActionNote: { type: String, trim: true, default: '' },
    completionDate: { type: Date, default: null },
    portalReferenceNumber: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

applicationSchema.index({ applicationId: 'text', applicationTitle: 'text', clientName: 'text', serviceName: 'text', schemeName: 'text' });

const Application = mongoose.model('Application', applicationSchema);
Application.APPLICATION_STATUSES = APPLICATION_STATUSES;

module.exports = Application;
