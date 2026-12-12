const mongoose = require('mongoose');

const importHistorySchema = new mongoose.Schema(
  {
    batchCode: { type: String, required: true, unique: true, index: true },
    fileName: { type: String, required: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    totalRows: { type: Number, default: 0 },
    importedCount: { type: Number, default: 0 },
    duplicateCount: { type: Number, default: 0 },
    errorCount: { type: Number, default: 0 },
    distributionMode: {
      type: String,
      enum: ['unassigned', 'single', 'equal_distribution'],
      default: 'unassigned',
    },
    assignedEmployees: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    rowErrors: [
      {
        rowNumber: Number,
        reason: String,
        mobile: String,
        email: String,
      },
    ],
  },
  { timestamps: true }
);

module.exports = mongoose.model('ImportHistory', importHistorySchema);
