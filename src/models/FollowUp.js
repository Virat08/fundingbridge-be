const mongoose = require('mongoose');

const followUpSchema = new mongoose.Schema(
  {
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null, index: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', default: null },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: {
      type: String,
      enum: ['Callback', 'Follow-up', 'Meeting', 'Document Follow-up', 'Proposal Follow-up', 'Payment Reminder', 'General'],
      default: 'Callback',
    },
    title: { type: String, required: true, trim: true },
    notes: { type: String, trim: true, default: '' },
    outcome: { type: String, trim: true, default: '' },
    scheduledAt: { type: Date, required: true, index: true },
    followUpTime: { type: String, trim: true, default: '' },
    reminderAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['Pending', 'Scheduled', 'Due Today', 'Overdue', 'Completed', 'Rescheduled', 'Cancelled'],
      default: 'Scheduled',
      index: true,
    },
    rescheduleCount: { type: Number, default: 0 },
    rescheduledFrom: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

followUpSchema.index({ assignedTo: 1, status: 1, scheduledAt: 1 });

module.exports = mongoose.model('FollowUp', followUpSchema);
