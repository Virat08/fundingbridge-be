/**
 * Separated Development-Only Demo Data Seeder.
 * Refuses to run when NODE_ENV === 'production'.
 */
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { connectDatabase } = require('../config/db');
const { ensureCoreSeeds } = require('../services/seedService');
const User = require('../models/User');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const FollowUp = require('../models/FollowUp');
const Service = require('../models/Service');
const { ROLES } = require('../config/roles');
const { nextSequenceId } = require('../utils/idGenerator');
const clientService = require('../services/clientService');
const applicationService = require('../services/applicationService');
const financeService = require('../services/financeService');

async function seedDev() {
  if (env.NODE_ENV === 'production') {
    throw new Error('Development demo seeder cannot run in production!');
  }

  await connectDatabase();
  await ensureCoreSeeds();

  const existingUsers = await User.countDocuments();
  if (existingUsers > 0) {
    console.log('Users already exist in database. Skipping demo seed.');
    process.exit(0);
  }

  const demoPass = process.env.DEV_DEMO_PASSWORD || 'FundingBridge@2026';
  const hash = await bcrypt.hash(demoPass, 10);

  const superAdmin = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Virat Singh',
    email: 'superadmin@fundingbridge.co.in',
    mobile: '8510053500',
    passwordHash: hash,
    role: ROLES.SUPER_ADMIN,
    designation: 'Managing Director',
    department: 'Executive',
    salary: 150000,
  });

  const admin = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Ananya Verma',
    email: 'admin@fundingbridge.co.in',
    mobile: '9811011001',
    passwordHash: hash,
    role: ROLES.ADMIN,
    designation: 'Operations Head',
    department: 'Operations',
    salary: 85000,
    reportingManager: superAdmin._id,
  });

  const manager = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Rohit Malhotra',
    email: 'manager@fundingbridge.co.in',
    mobile: '9811011002',
    passwordHash: hash,
    role: ROLES.SALES_MANAGER,
    designation: 'Senior Sales Manager',
    department: 'MSME Advisory',
    salary: 65000,
    reportingManager: admin._id,
  });

  const exec1 = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Priya Sharma',
    email: 'exec1@fundingbridge.co.in',
    mobile: '9811011003',
    passwordHash: hash,
    role: ROLES.SALES_EXECUTIVE,
    designation: 'Funding Executive',
    department: 'MSME Advisory',
    salary: 35000,
    reportingManager: manager._id,
  });

  const exec2 = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Karan Mehta',
    email: 'exec2@fundingbridge.co.in',
    mobile: '9811011004',
    passwordHash: hash,
    role: ROLES.SALES_EXECUTIVE,
    designation: 'Business Consultant',
    department: 'Registration & Digital',
    salary: 32000,
    reportingManager: manager._id,
  });

  const services = await Service.find().lean();
  const msmeSvc = services.find((s) => s.name === 'CGTMSE') || services[0];
  const pvtSvc = services.find((s) => s.name === 'Pvt Ltd Incorporation') || services[0];
  const startupSvc = services.find((s) => s.name === 'Startup Certificate') || services[0];
  await Service.updateOne({ _id: msmeSvc._id }, { sellingPrice: 25000, basePrice: 25000 });

  const sampleLeads = [
    {
      businessName: 'Navrang Agro Foods Pvt Ltd',
      contactPerson: 'Suresh Jindal',
      mobile: '9871200001',
      email: 'suresh@navrangfoods.in',
      city: 'Ghaziabad',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 5000000,
      interestedService: msmeSvc._id,
      interestedServiceName: msmeSvc.name,
      leadSource: 'Website',
      assignedTo: exec1._id,
      status: 'Interested',
      priority: 'High',
    },
    {
      businessName: 'Kinetix Robotics LLP',
      contactPerson: 'Meera Kapoor',
      mobile: '9871200002',
      email: 'meera@kinetixrobotics.in',
      city: 'Noida',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 2500000,
      interestedService: startupSvc._id,
      interestedServiceName: startupSvc.name,
      leadSource: 'Google Ads',
      assignedTo: exec1._id,
      status: 'Proposal Sent',
      priority: 'Urgent',
    },
    {
      businessName: 'Shree Balaji Textiles',
      contactPerson: 'Deepak Gupta',
      mobile: '9871200003',
      email: 'deepak@balajitextiles.com',
      city: 'Meerut',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 1500000,
      interestedService: pvtSvc._id,
      interestedServiceName: pvtSvc.name,
      leadSource: 'Referral',
      assignedTo: exec2._id,
      status: 'Contacted',
      priority: 'Medium',
    },
    {
      businessName: 'Aarav MedTech Solutions',
      contactPerson: 'Dr. Ritu Singh',
      mobile: '9871200004',
      email: 'ritu@aaravmedtech.in',
      city: 'Delhi',
      state: 'Delhi',
      requiredFundingAmount: 7500000,
      interestedService: msmeSvc._id,
      interestedServiceName: msmeSvc.name,
      leadSource: 'LinkedIn',
      assignedTo: exec2._id,
      status: 'New',
      priority: 'High',
    },
  ];

  const createdLeads = [];
  for (const l of sampleLeads) {
    const lead = await Lead.create({
      ...l,
      leadId: await nextSequenceId('lead', 'FB-LD'),
      createdBy: superAdmin._id,
    });
    await LeadActivity.create({
      lead: lead._id,
      actionType: 'created',
      description: `Demo lead ${lead.leadId} seeded`,
      performedBy: superAdmin._id,
    });
    createdLeads.push(lead);
  }

  // Convert first lead to client + create 2 applications + 1 invoice + verified partial payment
  const { client } = await clientService.convertLeadToClient(
    createdLeads[0]._id,
    { gstin: '09AABCN1234A1Z5', agreedFee: 25000 },
    superAdmin
  );

  await applicationService.createApplication(
    {
      clientId: client._id,
      serviceId: msmeSvc._id,
      schemeName: 'CGTMSE Term & Working Capital',
      applicationTitle: 'MSME Working Capital & CGTMSE Facility - INR 50L',
      fundingRequired: 5000000,
      assignedTo: exec1._id,
    },
    superAdmin
  );

  await applicationService.createApplication(
    {
      clientId: client._id,
      serviceId: startupSvc._id,
      schemeName: 'DPIIT Startup India',
      applicationTitle: 'Startup India & Udyam Compliance Filing',
      fundingRequired: 0,
      assignedTo: exec1._id,
    },
    superAdmin
  );

  const invoice = await financeService.createInvoice(
    {
      clientId: client._id,
      items: [{ serviceId: msmeSvc._id, description: msmeSvc.name, quantity: 1, unitPrice: 25000, gstPercent: 18 }],
    },
    superAdmin
  );

  await financeService.recordPayment(
    {
      invoiceId: invoice._id,
      amountReceived: 15000,
      paymentMode: 'NEFT',
      transactionReference: 'HDFCN20261208001',
      confirmVerification: true,
    },
    superAdmin
  );

  // Overdue & today follow-ups for exec1
  await FollowUp.create({
    lead: createdLeads[1]._id,
    assignedTo: exec1._id,
    type: 'Callback',
    title: 'Discuss Startup India DPIIT pitch requirements',
    scheduledAt: new Date(Date.now() - 3 * 60 * 60 * 1000), // overdue
    createdBy: exec1._id,
  });

  await FollowUp.create({
    lead: createdLeads[1]._id,
    assignedTo: exec1._id,
    type: 'Meeting',
    title: 'Proposal walkthrough with Meera Kapoor',
    scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000), // upcoming
    createdBy: exec1._id,
  });

  console.log('Development demo data seeded successfully.');
  console.log('Demo accounts (DEV ONLY):');
  console.log('  Super Admin:     superadmin@fundingbridge.co.in');
  console.log('  Admin:           admin@fundingbridge.co.in');
  console.log('  Sales Manager:   manager@fundingbridge.co.in');
  console.log('  Sales Exec 1:    exec1@fundingbridge.co.in');
  console.log('  Sales Exec 2:    exec2@fundingbridge.co.in');
  console.log(`  Password:        ${demoPass}`);
  process.exit(0);
}

seedDev().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
