const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

let mongod;
let app;
let superAdminToken;
let execToken;
let execUser;
let closerUser;
let serviceDoc;

function decodePdfHexText(buf) {
  const raw = buf.toString('latin1');
  let out = '';
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>/g)) {
    out += Buffer.from(m[1], 'hex').toString('latin1');
  }
  return { raw, decoded: out };
}

test.before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.STORAGE_PROVIDER = 'local';
  process.env.JWT_ACCESS_SECRET = 'test_access_secret_32_chars_min_123456';
  process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_32_chars_min_123456';
  process.env.DOCUMENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();

  const { connectDatabase } = require('../src/config/db');
  await connectDatabase(process.env.MONGODB_URI);

  const createApp = require('../src/app');
  app = createApp();
  const User = require('../src/models/User');
  const Setting = require('../src/models/Setting');
  const Service = require('../src/models/Service');
  const { ROLES } = require('../src/config/roles');
  const { ensureCoreSeeds } = require('../src/services/seedService');

  await ensureCoreSeeds();
  await Setting.findOneAndUpdate({ key: 'global' }, { 'companyProfile.state': 'Uttar Pradesh' });

  const passHash = await bcrypt.hash('Test@12345', 10);
  await User.create({
    employeeId: 'FB-SA-PDF',
    fullName: 'Super Admin',
    email: 'sa.pdf@fundingbridge.co.in',
    mobile: '9999000101',
    passwordHash: passHash,
    role: ROLES.SUPER_ADMIN,
    status: 'active',
  });
  execUser = await User.create({
    employeeId: 'FB-EX-101',
    fullName: 'Prabhat Kumar',
    email: 'prabhat@fundingbridge.co.in',
    mobile: '9999000102',
    passwordHash: passHash,
    role: ROLES.SALES_EXECUTIVE,
    status: 'active',
  });
  closerUser = await User.create({
    employeeId: 'FB-EX-102',
    fullName: 'Nishant Verma',
    email: 'nishant@fundingbridge.co.in',
    mobile: '9999000103',
    passwordHash: passHash,
    role: ROLES.SALES_EXECUTIVE,
    status: 'active',
  });

  serviceDoc = await Service.findOne({ isActive: true }).lean();

  const saLogin = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'sa.pdf@fundingbridge.co.in', password: 'Test@12345' });
  superAdminToken = saLogin.body.data.accessToken;

  const exLogin = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'prabhat@fundingbridge.co.in', password: 'Test@12345' });
  execToken = exLogin.body.data.accessToken;
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('PDF-01: Single-page Invoice PDF with Identification, Employee Ownership, Multiple Schemes, and Auto Term 2 Outstanding Balance', async () => {
  const clientRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'Barakah Trades and Investments INC',
      contactPerson: 'Abdul Raqeeb Jaleel',
      mobile: '9448382524',
      email: 'abdul@barakah.in',
      pan: 'ABBFB5329H',
      aadhaarNumber: '456789123456',
      gstin: '29ABBFB5329H1ZG',
      addressLine1: 'NO 15 Idris Cottage, Emerald Enclave, 3rd Cross Prashanti Nagar K Narayanapura PO: Dr Shivarama Karanth Nagar',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560077',
      closedBy: String(closerUser._id),
    });
  assert.equal(clientRes.status, 201);
  const clientId = clientRes.body.data._id;

  // Create invoice for Rs 29,500 (25,000 + 18% GST) with Initial Payment Rs 11,800 received -> Term 2 must auto-compute as Rs 17,700
  const invRes = await request(app)
    .post('/api/v1/invoices')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      clientId,
      invoiceType: 'Proforma Invoice',
      assignedTo: String(execUser._id),
      closedBy: String(closerUser._id),
      schemes: ['CGTMSE', 'SIDBI'],
      initialPaymentReceived: 11800,
      items: [
        {
          serviceId: serviceDoc?._id || null,
          description: 'SIDBI & CGTMSE Advisory',
          quantity: 1,
          unitPrice: 25000,
          gstPercent: 18,
        },
      ],
    });
  assert.equal(invRes.status, 201);
  const inv = invRes.body.data;
  assert.equal(inv.totalAmount, 29500);
  assert.equal(inv.paidAmount, 11800);
  assert.equal(inv.remainingAmount, 17700);
  assert.equal(inv.status, 'Partially Paid');
  assert.equal(inv.paymentTerms.length, 2);
  assert.equal(inv.paymentTerms[0].amount, 11800);
  assert.equal(inv.paymentTerms[0].status, 'Paid');
  assert.equal(inv.paymentTerms[1].amount, 17700);
  assert.equal(inv.paymentTerms[1].status, 'Pending');
  assert.equal(inv.clientAadhaar, '456789123456');
  assert.equal(inv.clientPan, 'ABBFB5329H');
  assert.equal(inv.clientGstin, '29ABBFB5329H1ZG');

  const pdfRes = await request(app)
    .get(`/api/v1/invoices/${inv._id}/pdf`)
    .set('Authorization', `Bearer ${execToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(pdfRes.status, 200);
  const { raw, decoded } = decodePdfHexText(pdfRes.body);
  assert.ok(raw.includes('/Count 1'), `Expected single-page PDF (/Count 1), got raw snippet`);
  assert.ok(decoded.includes('456789123456'), 'PDF must display Aadhaar number');
  assert.ok(decoded.includes('ABBFB5329H'), 'PDF must display PAN number');
  assert.ok(decoded.includes('29ABBFB5329H1ZG'), 'PDF must display GSTIN');
  assert.ok(decoded.includes('Prabhat Kumar'), 'PDF must display Client Owner');
  assert.ok(decoded.includes('Nishant Verma'), 'PDF must display Closed By employee');
  assert.ok(decoded.includes('CGTMSE, SIDBI'), 'PDF must display selected schemes');
  assert.ok(decoded.includes('Term 1: Rs 11,800'), 'PDF must display Term 1 paid amount');
  assert.ok(decoded.includes('Term 2: Rs 17,700'), 'PDF must auto-display Term 2 outstanding amount');
  assert.ok(decoded.includes('88881110051'), 'PDF must preserve bank account');
  assert.ok(decoded.includes('SCOPE OF SERVICES'), 'PDF must include Scope of Services section');
  assert.ok(decoded.includes('SCAN TO PAY'), 'PDF must include Scan to Pay QR section');

  // Convert Proforma -> Tax Invoice & verify ZERO double-counting on Client & Dashboard
  const taxRes = await request(app)
    .post(`/api/v1/invoices/${inv._id}/convert-to-tax`)
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(taxRes.status, 201);
  assert.equal(taxRes.body.data.invoiceType, 'Tax Invoice');
  assert.equal(taxRes.body.data.totalAmount, 29500);
  assert.equal(taxRes.body.data.paidAmount, 11800, 'Verified payment must carry forward to Tax Invoice');
  assert.equal(taxRes.body.data.remainingAmount, 17700, 'Outstanding must stay 17,700 (not 29,500)');

  const clientProfRes = await request(app)
    .get(`/api/v1/clients/${clientId}`)
    .set('Authorization', `Bearer ${execToken}`);
  assert.equal(clientProfRes.status, 200);
  assert.equal(clientProfRes.body.data.client.totalAgreedFees, 29500, 'Client agreed fees must NOT double after Tax Invoice conversion');
  assert.equal(clientProfRes.body.data.client.totalAmountPaid, 11800, 'Client paid amount must NOT double');
  assert.equal(clientProfRes.body.data.client.outstandingAmount, 17700, 'Client outstanding must NOT double');

  const execDash = await request(app)
    .get('/api/v1/dashboard')
    .set('Authorization', `Bearer ${execToken}`);
  assert.equal(execDash.status, 200);
  assert.equal(execDash.body.data.kpis.pendingPayments, 17700, 'Employee dashboard pendingPayments must NOT double-count Proforma + Tax Invoice');

  const taxPdfRes = await request(app)
    .get(`/api/v1/invoices/${taxRes.body.data._id}/pdf`)
    .set('Authorization', `Bearer ${execToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(taxPdfRes.status, 200);
  const taxPdf = decodePdfHexText(taxPdfRes.body);
  assert.ok(taxPdf.raw.includes('/Count 1'), 'Tax Invoice PDF must fit cleanly on 1 page');
  assert.ok(taxPdf.decoded.includes('TAX INVOICE'), 'Tax Invoice PDF must show TAX INVOICE header');
});

test('PAY-NEW-01 & EMP-OPT-01: Sales Executive can add a new client inline for payment link & fetch safe employee options', async () => {
  const optRes = await request(app)
    .get('/api/v1/employees/options')
    .set('Authorization', `Bearer ${execToken}`);
  assert.equal(optRes.status, 200);
  assert.ok(optRes.body.data.length >= 2);
  assert.equal(optRes.body.data[0].salary, undefined, 'Employee options must not leak salary');
  assert.equal(optRes.body.data[0].mobile, undefined, 'Employee options must not leak mobile');

  const prRes = await request(app)
    .post('/api/v1/payment-requests')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      newClient: {
        clientName: 'Surya Tech Manufacturing',
        contactPerson: 'Surya Prakash',
        mobile: '9876501234',
        email: 'surya@tech.in',
        pan: 'ABCDS1234F',
        aadhaarNumber: '987654321012',
        gstin: '09ABCDS1234F1Z2',
        state: 'Uttar Pradesh',
        closedBy: String(closerUser._id),
      },
      serviceId: serviceDoc?._id || null,
      schemes: ['CGTMSE', 'PMEGP'],
      description: 'CGTMSE + PMEGP Consultancy Payment Link',
      baseAmount: 20000,
      discountAmount: 0,
      gstPercent: 18,
    });
  assert.equal(prRes.status, 201);
  assert.equal(prRes.body.data.clientName, 'Surya Tech Manufacturing');
  assert.equal(prRes.body.data.amount, 23600);
  assert.deepEqual(prRes.body.data.schemes, ['CGTMSE', 'PMEGP']);
  assert.ok(prRes.body.data.paymentLink.includes('/pay/PR-'));
});

test('APP-MULTI-01 & APP-DEL-01: Multiple services + Share% on Application, and ONLY Super Admin can delete applications', async () => {
  const Service = require('../src/models/Service');
  const allSvcs = await Service.find({ isActive: true }).limit(2).lean();
  const s1 = allSvcs[0];
  const s2 = allSvcs[1] || allSvcs[0];

  const cRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'Multi Service Enterprises',
      contactPerson: 'Rajesh Sharma',
      mobile: '9811223344',
      state: 'Uttar Pradesh',
    });
  assert.equal(cRes.status, 201);
  const cId = cRes.body.data._id;

  const appRes = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientId: cId,
      services: [
        { serviceId: s1._id, serviceName: s1.name, quantity: 1, unitPrice: 15000, gstPercent: 18 },
        { serviceId: s2._id, serviceName: s2.name, quantity: 1, unitPrice: 10000, gstPercent: 18 },
      ],
      agreedAmount: 29500,
      gstMode: 'inclusive',
      gstPercent: 18,
      closeByEmployee: String(closerUser._id),
      shareGivenPercent: 20,
      paymentTerms: [{ termLabel: 'Term 1', amount: 29500, serviceId: s1._id }],
    });
  assert.equal(appRes.status, 201);
  const created = appRes.body.data;
  assert.equal(created.services.length, 2, 'Application must store both selected services');
  assert.equal(created.shareGivenPercent, 20);
  assert.equal(created.sharedGiven, 5000, '20% of 25,000 taxable fee = 5,000');
  assert.equal(created.proformaInvoice.items.length, 2, 'Auto-Proforma Invoice must include 2 line items');

  // Sales Executive CANNOT delete application
  const execDel = await request(app)
    .delete(`/api/v1/applications/${created._id}`)
    .set('Authorization', `Bearer ${execToken}`);
  assert.equal(execDel.status, 403);

  // Super Admin CAN delete application cleanly
  const saDel = await request(app)
    .delete(`/api/v1/applications/${created._id}`)
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(saDel.status, 200);

  const afterClient = await request(app)
    .get(`/api/v1/clients/${cId}`)
    .set('Authorization', `Bearer ${execToken}`);
  assert.equal(afterClient.body.data.client.totalAgreedFees, 0, 'Unpaid proforma removed cleanly upon app delete');
});
