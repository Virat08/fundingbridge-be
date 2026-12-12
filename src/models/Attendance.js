const mongoose = require('mongoose');

const attendanceSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    dateKey: { type: String, required: true, index: true }, // IST YYYY-MM-DD
    checkInTime: { type: Date, default: null },
    checkOutTime: { type: Date, default: null },
    workMinutes: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ['Present', 'Absent', 'Leave', 'Half Day'],
      default: 'Present',
      index: true,
    },
    isLate: { type: Boolean, default: false },
    lateByMinutes: { type: Number, default: 0, min: 0 },
    notes: { type: String, trim: true, default: '' },
    correctionRequest: {
      requested: { type: Boolean, default: false },
      requestedStatus: { type: String, enum: ['Present', 'Absent', 'Leave', 'Half Day'] },
      requestedCheckIn: { type: Date, default: null },
      requestedCheckOut: { type: Date, default: null },
      reason: { type: String, trim: true, default: '' },
      reviewStatus: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
      reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      reviewedAt: { type: Date, default: null },
      reviewComment: { type: String, trim: true, default: '' },
    },
    markedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

attendanceSchema.index({ employee: 1, dateKey: 1 }, { unique: true });

module.exports = mongoose.model('Attendance', attendanceSchema);
