const mongoose = require('mongoose');

const applicationActivitySchema = new mongoose.Schema(
  {
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', required: true, index: true },
    actionType: {
      type: String,
      required: true,
      enum: [
        'created',
        'updated',
        'status_changed',
        'assigned',
        'document_uploaded',
        'internal_remark',
        'client_remark',
        'next_action_set',
      ],
    },
    fromStatus: { type: String, default: '' },
    toStatus: { type: String, default: '' },
    description: { type: String, required: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ApplicationActivity', applicationActivitySchema);
