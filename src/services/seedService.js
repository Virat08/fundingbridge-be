const Role = require('../models/Role');
const Permission = require('../models/Permission');
const Service = require('../models/Service');
const Setting = require('../models/Setting');
const { ROLES, PERMISSIONS, DEFAULT_ROLE_PERMISSIONS } = require('../config/roles');
const { seedDefaultCsvServicesIfEmpty } = require('./serviceCatalogService');

const ROLE_META = {
  [ROLES.SUPER_ADMIN]: { label: 'Super Admin', description: 'Unrestricted enterprise access across all CRM modules' },
  [ROLES.ADMIN]: { label: 'Admin', description: 'Operational manager for leads, clients, applications, and permitted reports' },
  [ROLES.SALES_MANAGER]: { label: 'Sales Manager', description: 'Team-level lead oversight, executive performance, and follow-up tracking' },
  [ROLES.SALES_EXECUTIVE]: { label: 'Sales Executive', description: 'Assigned leads, follow-ups, clients, and personal commission tracking' },
};

const DEFAULT_SERVICES = [
  // A. BUSINESS REGISTRATION
  {
    code: 'REG-PVTLTD',
    name: 'Private Limited Company Registration',
    category: 'Business Registration',
    description: 'End-to-end MCA incorporation including DIN, DSC, Name Approval, MOA, AOA, PAN & TAN.',
    basePrice: 12999,
    gstPercent: 18,
    serviceDeduction: 1500,
    maxDiscountPercent: 10,
    color: '#0F2547',
    eligibilityInfo: 'Minimum 2 directors and 2 shareholders; Indian resident director required.',
    estimatedTimelineDays: 14,
    paymentMilestones: [
      { title: 'Advance Retainer', percentage: 50, dueStage: 'On Onboarding' },
      { title: 'Post Incorporation Filing', percentage: 50, dueStage: 'Before Final Submission' },
    ],
    commissionRule: { type: 'percentage', value: 8 },
  },
  {
    code: 'REG-LLP',
    name: 'LLP Registration',
    category: 'Business Registration',
    description: 'Limited Liability Partnership incorporation with DPIN, DSC, LLP Agreement & MCA filing.',
    basePrice: 8999,
    gstPercent: 18,
    serviceDeduction: 1000,
    maxDiscountPercent: 10,
    color: '#1D4ED8',
    eligibilityInfo: 'Minimum 2 designated partners.',
    estimatedTimelineDays: 12,
    paymentMilestones: [{ title: 'Full Registration Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'percentage', value: 8 },
  },
  {
    code: 'REG-PARTNER',
    name: 'Partnership Registration',
    category: 'Business Registration',
    description: 'Partnership deed drafting, notarization, and Registrar of Firms registration.',
    basePrice: 5999,
    gstPercent: 18,
    serviceDeduction: 500,
    maxDiscountPercent: 10,
    color: '#0284C7',
    eligibilityInfo: 'Minimum 2 partners with valid KYC and address proof.',
    estimatedTimelineDays: 10,
    paymentMilestones: [{ title: 'Full Registration Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'percentage', value: 7 },
  },
  {
    code: 'REG-PROP',
    name: 'Proprietorship Assistance',
    category: 'Business Registration',
    description: 'Sole proprietorship setup with Udyam, GST / Shop & Establishment advisory and bank account kit.',
    basePrice: 2999,
    gstPercent: 18,
    serviceDeduction: 0,
    maxDiscountPercent: 10,
    color: '#0D9488',
    eligibilityInfo: 'Single Indian resident proprietor with PAN & Aadhaar.',
    estimatedTimelineDays: 5,
    paymentMilestones: [{ title: 'Full Registration Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'fixed', value: 500 },
  },

  // B. GOVERNMENT REGISTRATIONS
  {
    code: 'GOV-UDYAM',
    name: 'MSME / Udyam Registration',
    category: 'Government Registrations',
    description: 'Official Udyam portal registration and MSME classification certification.',
    basePrice: 1999,
    gstPercent: 18,
    serviceDeduction: 0,
    maxDiscountPercent: 10,
    color: '#059669',
    eligibilityInfo: 'Micro, Small, and Medium Enterprises per Government of India turnover & investment limits.',
    estimatedTimelineDays: 3,
    paymentMilestones: [{ title: 'Full Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'fixed', value: 400 },
  },
  {
    code: 'GOV-STARTUP',
    name: 'Startup India Recognition',
    category: 'Government Registrations',
    description: 'DPIIT Startup India recognition application, pitch deck review & innovation write-up.',
    basePrice: 7999,
    gstPercent: 18,
    serviceDeduction: 0,
    maxDiscountPercent: 15,
    color: '#4F46E5',
    eligibilityInfo: 'Private Limited, LLP, or Registered Partnership incorporated under 10 years with scalable innovation.',
    estimatedTimelineDays: 15,
    paymentMilestones: [{ title: 'Consultancy Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'percentage', value: 8 },
  },
  {
    code: 'GOV-GST',
    name: 'GST Registration',
    category: 'Government Registrations',
    description: 'New GSTIN application, HSN/SAC advisory, and ARN tracking.',
    basePrice: 2499,
    gstPercent: 18,
    serviceDeduction: 0,
    maxDiscountPercent: 10,
    color: '#0F766E',
    eligibilityInfo: 'Businesses exceeding threshold or requiring voluntary/inter-state GST registration.',
    estimatedTimelineDays: 7,
    paymentMilestones: [{ title: 'Full Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'fixed', value: 500 },
  },

  // C. FUNDING AND GOVERNMENT SCHEMES
  {
    code: 'FND-MSME',
    name: 'MSME Funding Consultancy',
    category: 'Funding and Government Schemes',
    description: 'Advisory, DPR preparation, financial CMA projection & lender submission support for MSME credit.',
    basePrice: 25000,
    gstPercent: 18,
    serviceDeduction: 0,
    maxDiscountPercent: 15,
    color: '#047857',
    eligibilityInfo: 'Subject to lender norms, credit history, vintage, and financial viability.',
    estimatedTimelineDays: 30,
    paymentMilestones: [
      { title: 'Onboarding & DPR Fee', percentage: 40, dueStage: 'On Onboarding' },
      { title: 'Submission Milestone', percentage: 60, dueStage: 'On Application Submission' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'FND-CGTMSE',
    name: 'CGTMSE-related Assistance',
    category: 'Funding and Government Schemes',
    description: 'Consultancy for collateral-free credit applications eligible under CGTMSE norms.',
    basePrice: 30000,
    gstPercent: 18,
    serviceDeduction: 2500,
    maxDiscountPercent: 15,
    color: '#6366F1',
    eligibilityInfo: 'Eligible MSEs applying through MLIs; guarantee coverage subject to CGTMSE and bank approval.',
    estimatedTimelineDays: 35,
    paymentMilestones: [
      { title: 'Retainer & Eligibility Audit', percentage: 50, dueStage: 'On Onboarding' },
      { title: 'File Submission', percentage: 50, dueStage: 'On Application Submission' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'FND-CGS',
    name: 'Credit Guarantee Scheme Assistance',
    category: 'Funding and Government Schemes',
    description: 'Documentation, financial structuring & scheme compliance assistance for credit guarantee programs.',
    basePrice: 28000,
    gstPercent: 18,
    serviceDeduction: 2000,
    maxDiscountPercent: 15,
    color: '#DB2777',
    eligibilityInfo: 'Subject to statutory scheme guidelines and participating lender underwriting.',
    estimatedTimelineDays: 30,
    paymentMilestones: [
      { title: 'Retainer', percentage: 50, dueStage: 'On Onboarding' },
      { title: 'Application Filing', percentage: 50, dueStage: 'On Application Submission' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'FND-GRANT',
    name: 'Government Grant Consultancy',
    category: 'Funding and Government Schemes',
    description: 'Identification, proposal drafting & incubator/ministry grant application support (SISFS, state grants).',
    basePrice: 35000,
    gstPercent: 18,
    serviceDeduction: 5000,
    maxDiscountPercent: 15,
    color: '#B91C1C',
    eligibilityInfo: 'DPIIT recognized startups / eligible enterprises; grant sanction strictly at committee discretion.',
    estimatedTimelineDays: 45,
    paymentMilestones: [
      { title: 'Proposal & Pitch Retainer', percentage: 50, dueStage: 'On Onboarding' },
      { title: 'Portal Submission', percentage: 50, dueStage: 'On Application Submission' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'FND-SIDBI',
    name: 'SIDBI-related Assistance',
    category: 'Funding and Government Schemes',
    description: 'Project report preparation, financial appraisal readiness & SIDBI scheme application support.',
    basePrice: 40000,
    gstPercent: 18,
    serviceDeduction: 5000,
    maxDiscountPercent: 15,
    color: '#0E7490',
    eligibilityInfo: 'Subject to SIDBI scheme criteria, minimum vintage, and financial ratios.',
    estimatedTimelineDays: 40,
    paymentMilestones: [
      { title: 'Appraisal Readiness', percentage: 50, dueStage: 'On Onboarding' },
      { title: 'Submission Milestone', percentage: 50, dueStage: 'On Application Submission' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },

  // D. DIGITAL SERVICES
  {
    code: 'DIG-WEB',
    name: 'Website Development',
    category: 'Digital Services',
    description: 'Custom responsive corporate website with SEO foundation and lead capture integration.',
    basePrice: 18000,
    gstPercent: 18,
    serviceDeduction: 2000,
    maxDiscountPercent: 15,
    color: '#7C3AED',
    eligibilityInfo: 'All businesses.',
    estimatedTimelineDays: 20,
    paymentMilestones: [
      { title: 'Design Kickoff', percentage: 50, dueStage: 'On Onboarding' },
      { title: 'Go-Live Delivery', percentage: 50, dueStage: 'On Completion' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'DIG-APP',
    name: 'Mobile Application Development',
    category: 'Digital Services',
    description: 'Cross-platform Android/iOS business mobile application design and deployment.',
    basePrice: 65000,
    gstPercent: 18,
    serviceDeduction: 10000,
    maxDiscountPercent: 15,
    color: '#9333EA',
    eligibilityInfo: 'All businesses.',
    estimatedTimelineDays: 45,
    paymentMilestones: [
      { title: 'Kickoff', percentage: 40, dueStage: 'On Onboarding' },
      { title: 'Beta Delivery', percentage: 30, dueStage: 'Mid-Milestone' },
      { title: 'Store Launch', percentage: 30, dueStage: 'On Completion' },
    ],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'DIG-BRAND',
    name: 'Logo and Branding',
    category: 'Digital Services',
    description: 'Corporate logo suite, brand guidelines, visiting cards & letterhead package.',
    basePrice: 6500,
    gstPercent: 18,
    serviceDeduction: 500,
    maxDiscountPercent: 15,
    color: '#C99B3B',
    eligibilityInfo: 'All businesses.',
    estimatedTimelineDays: 7,
    paymentMilestones: [{ title: 'Full Package', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'DIG-SEO',
    name: 'SEO Services',
    category: 'Digital Services',
    description: 'Technical SEO, on-page optimization, local Google Business Profile & monthly ranking analytics.',
    basePrice: 12000,
    gstPercent: 18,
    serviceDeduction: 1000,
    maxDiscountPercent: 15,
    color: '#D97706',
    eligibilityInfo: 'Businesses with an active web presence.',
    estimatedTimelineDays: 30,
    paymentMilestones: [{ title: 'Monthly Retainer', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'percentage', value: 10 },
  },
  {
    code: 'DIG-MKT',
    name: 'Digital Marketing',
    category: 'Digital Services',
    description: 'Performance marketing campaigns across Google Ads, Meta Ads & LinkedIn lead generation.',
    basePrice: 15000,
    gstPercent: 18,
    serviceDeduction: 1500,
    maxDiscountPercent: 15,
    color: '#EA580C',
    eligibilityInfo: 'All businesses.',
    estimatedTimelineDays: 30,
    paymentMilestones: [{ title: 'Monthly Management Fee', percentage: 100, dueStage: 'On Onboarding' }],
    commissionRule: { type: 'percentage', value: 10 },
  },
];

async function ensureCoreSeeds() {
  // 1. Permissions
  const permOps = Object.values(PERMISSIONS).map((key) => ({
    updateOne: {
      filter: { key },
      update: {
        $setOnInsert: {
          key,
          module: key.split(':')[0],
          description: `Permission to ${key.replace(':', ' ')}`,
        },
      },
      upsert: true,
    },
  }));
  await Permission.bulkWrite(permOps);

  // 2. Roles
  for (const roleName of Object.values(ROLES)) {
    const existing = await Role.findOne({ name: roleName });
    if (!existing) {
      await Role.create({
        name: roleName,
        label: ROLE_META[roleName].label,
        description: ROLE_META[roleName].description,
        permissions: DEFAULT_ROLE_PERMISSIONS[roleName],
        isSystem: true,
      });
    }
  }

  // 3. Global Settings
  const settings = await Setting.findOne({ key: 'global' });
  if (!settings) {
    await Setting.create({ key: 'global' });
  }

  // 4. Default Services Catalog: import all 111 services from official CSV if empty
  const serviceCount = await Service.countDocuments();
  if (serviceCount === 0) {
    const imported = await seedDefaultCsvServicesIfEmpty();
    if (!imported) {
      await Service.insertMany(DEFAULT_SERVICES);
    }
  }
}

module.exports = { ensureCoreSeeds, DEFAULT_SERVICES };
