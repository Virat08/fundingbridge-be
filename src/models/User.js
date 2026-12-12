const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    employeeId: { type: String, required: true, unique: true, index: true },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    mobile: { type: String, required: true, trim: true, index: true },
    passwordHash: { type: String, required: true, select: false },
    role: {
      type: String,
      required: true,
      enum: ['SUPER_ADMIN', 'ADMIN', 'SALES_MANAGER', 'SALES_EXECUTIVE'],
      default: 'SALES_EXECUTIVE',
      index: true,
    },
    customPermissions: [{ type: String }],
    deniedPermissions: [{ type: String }],
    designation: { type: String, default: 'Business Consultant', trim: true },
    department: { type: String, default: 'Sales & Advisory', trim: true },
    joiningDate: { type: Date, default: Date.now },
    salary: { type: Number, default: 0, min: 0 },
    commissionStructure: {
      type: {
        type: String,
        enum: ['default', 'fixed', 'percentage', 'service_wise'],
        default: 'default',
      },
      fixedAmount: { type: Number, default: 0, min: 0 },
      percentage: { type: Number, default: 0, min: 0, max: 100 },
      serviceOverrides: [
        {
          serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' },
          type: { type: String, enum: ['fixed', 'percentage'], default: 'percentage' },
          value: { type: Number, default: 0, min: 0 },
        },
      ],
    },
    reportingManager: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'inactive', 'suspended'],
      default: 'active',
      index: true,
    },
    refreshTokens: [
      {
        tokenHash: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    passwordResetTokenHash: { type: String, select: false },
    passwordResetExpiresAt: { type: Date, select: false },
    lastLoginAt: { type: Date },
    loginHistory: [
      {
        loginAt: { type: Date, default: Date.now },
        ipAddress: { type: String, default: '' },
        userAgent: { type: String, default: '' },
        success: { type: Boolean, default: true },
      },
    ],
    tokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

userSchema.methods.comparePassword = function (candidate) {
  return bcrypt.compare(candidate, this.passwordHash);
};

userSchema.methods.toSafeJSON = function () {
  const obj = this.toObject();
  delete obj.passwordHash;
  delete obj.refreshTokens;
  delete obj.passwordResetTokenHash;
  delete obj.passwordResetExpiresAt;
  return obj;
};

module.exports = mongoose.model('User', userSchema);
