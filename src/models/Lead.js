const mongoose = require('mongoose');

const SPREADSHEET_STATUSES = [
  'Busy',
  'Docs Recieve',
  'Not Answered',
  'DND',
  'Call Back',
  'Not Intersted',
  'Language Barrier',
];

const WORKFLOW_STATUSES = [
  'New',
  'Not Contacted',
  'Contacted',
  'Interested',
  'Follow-up Required',
  'Meeting Scheduled',
  'Documents Pending',
  'Proposal Sent',
  'Negotiation',
  'Converted',
  'Not Interested',
  'Lost',
];

const LEAD_STATUSES = [...SPREADSHEET_STATUSES, ...WORKFLOW_STATUSES];
const LEAD_PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];

const leadSchema = new mongoose.Schema(
  {
    leadId: { type: String, required: true, unique: true, index: true },
    clientName: { type: String, trim: true, maxlength: 200, default: '' },
    businessName: { type: String, required: true, trim: true, maxlength: 200 },
    contactPerson: { type: String, required: true, trim: true, maxlength: 120 },
    mobile: { type: String, required: true, trim: true, index: true },
    alternateMobile: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true, default: '', index: true },
    businessType: { type: String, trim: true, default: '' },
    companyName: { type: String, trim: true, default: '', index: true },
    address: { type: String, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    state: { type: String, trim: true, default: '' },
    requiredFundingAmount: { type: Number, default: 0, min: 0 },
    interestedService: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      default: null,
      index: true,
    },
    interestedServiceName: { type: String, trim: true, default: '' },
    leadSource: {
      type: String,
      trim: true,
      default: 'Direct',
      index: true,
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    allottedToName: { type: String, trim: true, default: '' },
    assignedAt: { type: Date, default: null },
    status: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    remarks: { type: String, trim: true, default: '' },
    remarks2: { type: String, trim: true, default: '' },
    remarks3: { type: String, trim: true, default: '' },
    priority: {
      type: String,
      enum: LEAD_PRIORITIES,
      default: 'Medium',
      index: true,
    },
    leadCreationDate: { type: Date, default: Date.now, index: true },
    firstContactedAt: { type: Date, default: null },
    lastContactDate: { type: Date, default: null },
    lastActivityAt: { type: Date, default: Date.now, index: true },
    nextFollowUpDate: { type: Date, default: null, index: true },
    nextFollowUpTime: { type: String, trim: true, default: '' },
    followUpStatus: { type: String, trim: true, default: '' },
    activityCount: { type: Number, default: 0 },
    rescheduleCount: { type: Number, default: 0 },
    notes: [
      {
        text: { type: String, required: true, trim: true },
        addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        addedAt: { type: Date, default: Date.now },
      },
    ],
    managementNotes: [
      {
        text: { type: String, required: true, trim: true },
        addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        addedByName: { type: String, default: '' },
        addedAt: { type: Date, default: Date.now },
      },
    ],
    documents: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Document' }],
    convertedClient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      default: null,
    },
    convertedAt: { type: Date, default: null },
    lostReason: { type: String, trim: true, default: '' },
    importBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImportHistory',
      default: null,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    isDeleted: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

leadSchema.index({
  clientName: 'text',
  businessName: 'text',
  contactPerson: 'text',
  companyName: 'text',
  address: 'text',
  mobile: 'text',
  email: 'text',
  leadId: 'text',
});

const Lead = mongoose.model('Lead', leadSchema);
Lead.SPREADSHEET_STATUSES = SPREADSHEET_STATUSES;
Lead.LEAD_STATUSES = LEAD_STATUSES;
Lead.LEAD_PRIORITIES = LEAD_PRIORITIES;

module.exports = Lead;
