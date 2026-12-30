const mongoose = require('mongoose');

const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    companyProfile: {
      companyName: { type: String, default: 'FundingBridge Business Solutions Private Limited' },
      brandShortName: { type: String, default: 'FundingBridge' },
      tagline: { type: String, default: 'Empowering MSMEs & Startups with Advisory & Growth Solutions' },
      logoUrl: { type: String, default: '' },
      address: {
        type: String,
        default: 'Khasra No. 474, Major Asharam Tyagi Marg, Saddiq Nagar (Opposite DPS, Meerut Road), Ghaziabad, Uttar Pradesh - 201001',
      },
      city: { type: String, default: 'Ghaziabad' },
      state: { type: String, default: 'Uttar Pradesh' },
      pincode: { type: String, default: '201001' },
      phone: { type: String, default: '+91 85100 53500' },
      email: { type: String, default: 'info@fundingbridge.co.in' },
      website: { type: String, default: 'https://fundingbridge.co.in/' },
      gstin: { type: String, default: '09AAACF0000A1Z5' },
      pan: { type: String, default: 'AAACF0000A' },
      cin: { type: String, default: 'U74999UP2023PTC000000' },
      bankDetails: {
        bankName: { type: String, default: 'IDFC FIRST' },
        accountName: { type: String, default: 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED' },
        accountNumber: { type: String, default: '88881110051' },
        ifsc: { type: String, default: 'IDFB0021424' },
        swiftCode: { type: String, default: 'IDFBINBBMUM' },
        branch: { type: String, default: 'GHAZIABAD - INDIRAPURAM 2 BRANCH' },
        upiId: { type: String, default: '' },
        paymentQrUrl: { type: String, default: '' },
      },
    },
    leadStatuses: {
      type: [String],
      default: [
        'Busy',
        'Docs Recieve',
        'Not Answered',
        'DND',
        'Call Back',
        'Not Intersted',
        'Language Barrier',
        'Interested',
        'Converted',
        'New',
        'Contacted',
      ],
    },
    leadStatusConfigs: {
      type: [
        {
          name: { type: String, required: true, trim: true },
          color: { type: String, default: '#3288C7' },
          isActive: { type: Boolean, default: true },
        },
      ],
      default: [
        { name: 'Busy', color: '#E6A23C', isActive: true },
        { name: 'Docs Recieve', color: '#159B72', isActive: true },
        { name: 'Not Answered', color: '#6B7788', isActive: true },
        { name: 'DND', color: '#DC5656', isActive: true },
        { name: 'Call Back', color: '#3288C7', isActive: true },
        { name: 'Not Intersted', color: '#DC5656', isActive: true },
        { name: 'Language Barrier', color: '#8B5CF6', isActive: true },
        { name: 'Interested', color: '#159B72', isActive: true },
        { name: 'Converted', color: '#159B72', isActive: true },
      ],
    },
    leadSources: {
      type: [String],
      default: ['Website', 'Google Ads', 'Meta Ads', 'Referral', 'Cold Call', 'LinkedIn', 'Partner', 'Excel Import', 'Direct'],
    },
    applicationStatuses: {
      type: [String],
      default: [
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
      ],
    },
    paymentSettings: {
      defaultGstPercent: { type: Number, default: 18 },
      defaultPaymentTermsDays: { type: Number, default: 30 },
      maxPaymentTermsAllowed: { type: Number, default: 6 },
      requireVerificationForManualPayments: { type: Boolean, default: true },
      currencySymbol: { type: String, default: 'INR' },
      paymentGatewayMode: {
        type: String,
        enum: ['direct_razorpay_me', 'crm_locked_portal', 'razorpay_api'],
        default: 'direct_razorpay_me',
      },
      razorpayPaymentLink: {
        type: String,
        default: 'https://razorpay.me/@fundingbridgebusinesssolution',
      },
      razorpayKeyId: { type: String, default: '' },
      razorpayKeySecret: { type: String, default: '' },
      razorpayWebhookSecret: { type: String, default: '' },
      paymentGreetingTemplate: { type: String, default: '' },
    },
    commissionSettings: {
      defaultType: {
        type: String,
        enum: ['fixed_per_conversion', 'percentage_revenue', 'service_wise'],
        default: 'percentage_revenue',
      },
      defaultFixedAmount: { type: Number, default: 1500 },
      defaultPercentage: { type: Number, default: 5 },
      triggerOn: { type: String, enum: ['verified_payment', 'full_payment'], default: 'verified_payment' },
    },
    attendanceSettings: {
      workStartIST: { type: String, default: '10:00' },
      lateCutoffIST: { type: String, default: '10:15' },
      workEndIST: { type: String, default: '19:00' },
      halfDayMinutes: { type: Number, default: 240 },
    },
    notificationSettings: {
      enableInApp: { type: Boolean, default: true },
      enableEmail: { type: Boolean, default: false },
      reminderLeadMinutes: { type: Number, default: 30 },
    },
    leadAgeingThresholds: {
      freshMaxDays: { type: Number, default: 1 },
      followUpMaxDays: { type: Number, default: 3 },
      attentionMaxDays: { type: Number, default: 7 },
    },
    invoiceTemplate: {
      prefix: { type: String, default: 'FB/PI' },
      taxPrefix: { type: String, default: 'FB/TI' },
      creditNotePrefix: { type: String, default: 'FB/CN' },
      termsAndConditions: {
        type: String,
        default:
          '1. This Proforma Invoice is issued for payment confirmation purposes only and is not a tax invoice.\n2. The charges mentioned are applicable only to the services specified in this invoice.\n3. The client shall provide the required information and documents for timely execution of the services.\n4. Government fees, statutory charges, and third-party expenses, if any, are payable separately unless specifically mentioned.',
      },
      footerNote: { type: String, default: 'This is a computer generated invoice.' },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Setting', settingSchema);
