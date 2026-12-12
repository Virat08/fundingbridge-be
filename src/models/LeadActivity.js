const mongoose = require('mongoose');

const ACTIVITY_TYPES = [
  'Initial Contact',
  'Follow-up Call',
  'WhatsApp Communication',
  'Email Communication',
  'Meeting',
  'Document Request',
  'Document Received',
  'Callback Scheduled',
  'Status Updated',
  'No-Contact Attempt',
  'Other',
];

const leadActivitySchema = new mongoose.Schema(
  {
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true, index: true },
    leadCode: { type: String, default: '' },
    clientName: { type: String, default: '' },
    actionType: {
      type: String,
      required: true,
      enum: [
        'created',
        'updated',
        'status_changed',
        'assigned',
        'reassigned',
        'bulk_assigned',
        'note_added',
        'management_note',
        'followup_scheduled',
        'followup_completed',
        'followup_rescheduled',
        'followup_logged',
        'document_uploaded',
        'priority_changed',
        'converted',
        'imported',
      ],
    },
    activityType: {
      type: String,
      default: 'Status Updated',
    },
    description: { type: String, required: true },
    employeeName: { type: String, default: '' },
    employeeCode: { type: String, default: '' },
    previousStatus: { type: String, default: '' },
    updatedStatus: { type: String, default: '' },
    remarksEntered: { type: String, default: '' },
    remarks2Entered: { type: String, default: '' },
    remarks3Entered: { type: String, default: '' },
    nextFollowUpDate: { type: Date, default: null },
    followUpTime: { type: String, default: '' },
    previousValue: { type: mongoose.Schema.Types.Mixed },
    newValue: { type: mongoose.Schema.Types.Mixed },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

const LeadActivity = mongoose.model('LeadActivity', leadActivitySchema);
LeadActivity.ACTIVITY_TYPES = ACTIVITY_TYPES;

module.exports = LeadActivity;
