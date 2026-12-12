/**
 * Local Development Convenience Runner using MongoMemoryReplSet
 * when a standalone MongoDB server is not installed on the machine.
 * NEVER used in production.
 */
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const http = require('http');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { connectDatabase } = require('../config/db');
const { ensureCoreSeeds } = require('../services/seedService');
const { setSocketIO } = require('../services/notificationService');
const createApp = require('../app');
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
const verificationQueueService = require('../services/verificationQueueService');
const paymentRequestService = require('../services/paymentRequestService');
const PaymentRequest = require('../models/PaymentRequest');
const bcrypt = require('bcryptjs');

async function seedIfEmpty() {
  if ((await User.countDocuments()) > 0) return;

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
    reportingManager: admin._id,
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
  // Set demo selling prices on these 3 services (CSV imported services leave sellingPrice null until Admin sets them)
  await Service.updateOne({ _id: msmeSvc._id }, { sellingPrice: 10000, basePrice: 10000 });
  await Service.updateOne({ _id: pvtSvc._id }, { sellingPrice: 15000, basePrice: 15000 });
  await Service.updateOne({ _id: startupSvc._id }, { sellingPrice: 7999, basePrice: 7999 });

  const sampleLeads = [
    {
      clientName: 'Suresh Jindal',
      businessName: 'Navrang Agro Foods Pvt Ltd',
      contactPerson: 'Suresh Jindal',
      mobile: '9871200001',
      email: 'suresh@navrangfoods.in',
      companyName: 'Navrang Agro Foods Pvt Ltd',
      address: 'Ghaziabad, Uttar Pradesh',
      city: 'Ghaziabad',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 5000000,
      interestedService: msmeSvc._id,
      interestedServiceName: msmeSvc.name,
      leadSource: 'Website',
      assignedTo: exec1._id,
      allottedToName: exec1.fullName,
      status: 'Docs Recieve',
      remarks: '10 Cr turnover · GST & ITR docs shared',
      remarks2: 'CGTMSE eligibility check in progress',
      remarks3: 'Follow-up scheduled for agreement',
      priority: 'High',
    },
    {
      clientName: 'Meera Kapoor',
      businessName: 'Kinetix Robotics LLP',
      contactPerson: 'Meera Kapoor',
      mobile: '9871200002',
      email: 'meera@kinetixrobotics.in',
      companyName: 'Kinetix Robotics LLP',
      address: 'Sector 62, Noida, Uttar Pradesh',
      city: 'Noida',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 2500000,
      interestedService: startupSvc._id,
      interestedServiceName: startupSvc.name,
      leadSource: 'Google Ads',
      assignedTo: exec1._id,
      allottedToName: exec1.fullName,
      status: 'Call Back',
      remarks: 'Requested call back at 4:00 PM',
      remarks2: 'Startup India DPIIT certificate check',
      remarks3: '',
      priority: 'Urgent',
    },
    {
      clientName: 'Deepak Gupta',
      businessName: 'Shree Balaji Textiles',
      contactPerson: 'Deepak Gupta',
      mobile: '9871200003',
      email: 'deepak@balajitextiles.com',
      companyName: 'Shree Balaji Textiles',
      address: 'Sports Goods Market, Meerut, UP',
      city: 'Meerut',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 1500000,
      interestedService: pvtSvc._id,
      interestedServiceName: pvtSvc.name,
      leadSource: 'Referral',
      assignedTo: exec2._id,
      allottedToName: exec2.fullName,
      status: 'Busy',
      remarks: 'Line busy on first attempt',
      remarks2: '',
      remarks3: '',
      priority: 'Medium',
    },
    {
      clientName: 'Dr. Ritu Singh',
      businessName: 'Aarav MedTech Solutions',
      contactPerson: 'Dr. Ritu Singh',
      mobile: '9871200004',
      email: 'ritu@aaravmedtech.in',
      companyName: 'Aarav MedTech Solutions',
      address: 'Okhla Phase II, New Delhi',
      city: 'Delhi',
      state: 'Delhi',
      requiredFundingAmount: 7500000,
      interestedService: msmeSvc._id,
      interestedServiceName: msmeSvc.name,
      leadSource: 'LinkedIn',
      assignedTo: exec1._id,
      allottedToName: exec1.fullName,
      status: '',
      remarks: '',
      remarks2: '',
      remarks3: '',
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
      description: `Lead ${lead.leadId} seeded`,
      performedBy: superAdmin._id,
    });
    createdLeads.push(lead);
  }

  const { client } = await clientService.convertLeadToClient(
    createdLeads[0]._id,
    { gstin: '09AABCN1234A1Z5', agreedFee: 10000 },
    superAdmin
  );

  const app1 = await applicationService.createApplication(
    {
      clientId: client._id,
      serviceId: msmeSvc._id,
      schemeName: 'CGTMSE Term & Working Capital',
      applicationTitle: 'MSME Working Capital & CGTMSE Facility - INR 50L',
      fundingRequired: 5000000,
      agreedAmount: 11800,
      paymentTerm: 'Term 1',
      paymentTerms: [{ termLabel: 'Term 1', amount: 11800, serviceId: msmeSvc._id }],
      assignedTo: exec1._id,
    },
    superAdmin
  );

  const app2 = await applicationService.createApplication(
    {
      clientId: client._id,
      serviceId: startupSvc._id,
      schemeName: 'DPIIT Startup India',
      applicationTitle: 'Startup India & Udyam Compliance Filing',
      fundingRequired: 0,
      agreedAmount: 9439,
      paymentTerm: 'Term 1',
      autoGenerateInvoice: false,
      assignedTo: exec1._id,
    },
    superAdmin
  );

  const invoice = app1.proformaInvoice;

  await financeService.recordPayment(
    {
      invoiceId: invoice._id,
      amountReceived: 11800,
      paymentMode: 'NEFT',
      transactionReference: 'HDFCN20261208001',
      confirmVerification: true,
    },
    superAdmin
  );

  // Pending verification proof for app2
  await verificationQueueService.submitPaymentProof({
    file: null,
    body: {
      applicationId: app2._id,
      amount: 9439,
      paymentMode: 'UPI',
      transactionReference: 'UPI-20261208-8821',
      employeeNotes: 'Client paid via UPI QR, screenshot pending upload',
    },
    user: exec1,
  });

  // Payment requests for exec1 (1 Link Created, 1 Expired)
  await paymentRequestService.createPaymentRequest(
    {
      clientId: client._id,
      applicationId: app2._id,
      serviceId: startupSvc._id,
      description: 'Startup India DPIIT Advisory Fee - Term 1',
      baseAmount: 7999,
      gstPercent: 18,
      generateLink: true,
    },
    exec1
  );

  const expiredPr = await paymentRequestService.createPaymentRequest(
    {
      clientId: client._id,
      applicationId: app1._id,
      serviceId: msmeSvc._id,
      description: 'MSME DPR Initial Retainer',
      baseAmount: 10000,
      gstPercent: 18,
      generateLink: true,
    },
    exec1
  );
  await PaymentRequest.findByIdAndUpdate(expiredPr._id, {
    expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    status: 'Expired',
    linkStatus: 'Expired',
  });

  await FollowUp.create({
    lead: createdLeads[1]._id,
    assignedTo: exec1._id,
    type: 'Callback',
    title: 'Discuss Startup India DPIIT pitch requirements',
    scheduledAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
    createdBy: exec1._id,
  });

  await FollowUp.create({
    lead: createdLeads[1]._id,
    assignedTo: exec1._id,
    type: 'Meeting',
    title: 'Proposal walkthrough with Meera Kapoor',
    scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    createdBy: exec1._id,
  });
}

async function run() {
  if (env.NODE_ENV === 'production') {
    throw new Error('devRunner cannot run in production');
  }
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replSet.getUri();
  await connectDatabase(uri);
  await ensureCoreSeeds();
  await seedIfEmpty();

  const app = createApp();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: env.CLIENT_URL.split(',').map((s) => s.trim()), credentials: true },
  });
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Unauthorized'));
      const payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
      socket.userId = payload.sub;
      socket.userRole = payload.role;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });
  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);
    socket.join(`role:${socket.userRole}`);
  });
  setSocketIO(io);

  server.listen(env.PORT, () => {
    console.log(`FundingBridge CRM DEV server (in-memory replica set) running on port ${env.PORT}`);
    console.log(`MongoDB URI: ${uri}`);
  });
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
