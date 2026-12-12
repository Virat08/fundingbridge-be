const mongoose = require('mongoose');

const SERVICE_CATEGORIES = [
  'Business Registration',
  'Government Registrations',
  'Funding and Government Schemes',
  'Digital Services',
  'Consultancy & Advisory',
  'Certifications & Compliance',
];

const serviceSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    // Preserve exact CSV service names without trimming away internal spacing unless needed
    name: { type: String, required: true, maxlength: 200, index: true },
    category: { type: String, default: 'Consultancy & Advisory', enum: SERVICE_CATEGORIES, index: true },
    description: { type: String, default: '', trim: true },
    // Selling price stays null for CSV-imported services until Admin explicitly configures it
    sellingPrice: { type: Number, default: null, min: 0 },
    basePrice: { type: Number, default: null, min: 0 },
    gstPercent: { type: Number, required: true, default: 18, min: 0, max: 100 },
    // Deduction preserves null/undefined if blank in CSV, 0 if 0
    serviceDeduction: { type: Number, default: null, min: 0 },
    maxDiscountPercent: { type: Number, default: 15, min: 0, max: 100 },
    color: { type: String, default: '#0F2547', trim: true },
    eligibilityInfo: { type: String, default: '', trim: true },
    estimatedTimelineDays: { type: Number, default: 15, min: 1 },
    paymentMilestones: [
      {
        title: { type: String, required: true, trim: true },
        percentage: { type: Number, required: true, min: 0, max: 100 },
        dueStage: { type: String, trim: true, default: 'On Onboarding' },
      },
    ],
    commissionRule: {
      type: { type: String, enum: ['fixed', 'percentage'], default: 'percentage' },
      value: { type: Number, default: 5, min: 0 },
    },
    isActive: { type: Boolean, default: true, index: true },
    importedFromCsv: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

const Service = mongoose.model('Service', serviceSchema);
Service.SERVICE_CATEGORIES = SERVICE_CATEGORIES;

module.exports = Service;
