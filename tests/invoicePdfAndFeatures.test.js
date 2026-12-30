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
  assert.ok(decoded.includes('PROFORMA INVOICE'), 'PDF must display PROFORMA INVOICE heading');
  assert.ok(decoded.includes('ABDUL RAQEEB JALEEL'), 'PDF must display Represented by contact person');
  assert.ok(decoded.includes('29ABBFB5329H1ZG'), 'PDF must display GSTIN');
  assert.ok(!decoded.includes('456789123456'), 'PDF BILLING TO must NOT include Aadhaar');
  assert.ok(!decoded.includes('AGTPJ1845R') && !decoded.includes('PAN:'), 'PDF BILLING TO must NOT include PAN');
  assert.ok(!decoded.includes('Idris Cottage') && !decoded.includes('560077'), 'PDF BILLING TO must NOT include address');
  assert.ok(!decoded.includes('Prabhat Kumar') && !decoded.includes('Nishant Verma'), 'PDF must NOT include Employee Ownership');
  assert.ok(!decoded.includes('CGTMSE, SIDBI') && !decoded.includes('OWNERSHIP'), 'PDF must NOT include Schemes / Ownership block');
  assert.ok(decoded.includes('CONSULTANCY & PROFESSIONAL SERVICE CHARGES'), 'PDF must match service charges header');
  assert.ok(decoded.includes('TOTAL AMOUNT PAID (TERM 1)'), 'PDF must show Term 1 initial payment received');
  assert.ok(decoded.includes('Balance Payable (Term 2)'), 'PDF must auto-display Term 2 outstanding balance');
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
  assert.ok(taxPdf.decoded.includes('29ABBFB5329H1ZG'), 'Tax Invoice PDF must display GSTIN');
  assert.ok(taxPdf.decoded.includes('TOTAL AMOUNT PAID (TERM 1)'), 'Tax Invoice PDF must reflect cleared Term 1 payment');
  assert.ok(taxPdf.decoded.includes('Balance Payable (Term 2)'), 'Tax Invoice PDF must show Term 2 balance due');
  assert.ok(!taxPdf.decoded.includes('456789123456'), 'Tax Invoice must NOT expose Aadhaar');
  assert.ok(!taxPdf.decoded.includes('Idris Cottage') && !taxPdf.decoded.includes('560077'), 'Tax Invoice must NOT expose Address');
  assert.ok(!taxPdf.decoded.includes('Prabhat Kumar') && !taxPdf.decoded.includes('Nishant Verma'), 'Tax Invoice must NOT show Employee Ownership');
  assert.ok(!taxPdf.decoded.includes('CGTMSE, SIDBI') && !taxPdf.decoded.includes('OWNERSHIP'), 'Tax Invoice must NOT show Schemes / Ownership');
});

test('TAX-SYNC-01: Tax Invoice created before or alongside Term 1 Verification Queue approval reflects Term 1 Paid & Term 2 Pending', async () => {
  const cRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'Barakah Verify Client',
      contactPerson: 'Abdul Jaleel',
      mobile: '9448389999',
      gstin: '29AABCT1234F1Z5',
      state: 'Karnataka',
    });
  assert.equal(cRes.status, 201);
  const cId = cRes.body.data._id;

  const appRes = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientId: cId,
      services: [{ serviceId: serviceDoc?._id, serviceName: 'SIDBI', quantity: 1, unitPrice: 25000, gstPercent: 18 }],
      agreedAmount: 29500,
      gstMode: 'inclusive',
      gstPercent: 18,
      paymentTerms: [
        { termLabel: 'Term 1', amount: 11800, serviceId: serviceDoc?._id },
        { termLabel: 'Term 2', amount: 17700, serviceId: serviceDoc?._id },
      ],
    });
  assert.equal(appRes.status, 201);
  const appId = appRes.body.data._id;
  const piId = appRes.body.data.proformaInvoice._id;

  // Convert Proforma -> Tax Invoice FIRST while unpaid (0 paid)
  const taxRes = await request(app)
    .post(`/api/v1/invoices/${piId}/convert-to-tax`)
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(taxRes.status, 201);
  const taxId = taxRes.body.data._id;

  // Exec submits Verification Proof for Term 1 (11,800) referencing Application
  const proofRes = await request(app)
    .post('/api/v1/verification-queue')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      applicationId: appId,
      clientId: cId,
      amount: 11800,
      paymentMode: 'UPI',
      transactionReference: 'UTR-TERM1-CLEAR',
      screenshotUrl: 'https://example.com/receipt.png',
    });
  assert.equal(proofRes.status, 201);

  // Admin approves Term 1 payment
  const approveRes = await request(app)
    .patch(`/api/v1/verification-queue/${proofRes.body.data._id}/review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ status: 'Approved', adminRemarks: 'Term 1 cleared in bank' });
  assert.equal(approveRes.status, 200);

  // List invoices and verify Tax Invoice immediately shows 11,800 paid, 17,700 due, Term 1 Paid, Term 2 Pending
  const listRes = await request(app)
    .get('/api/v1/invoices')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .query({ clientId: cId });
  assert.equal(listRes.status, 200);
  const taxInv = listRes.body.data.find((i) => String(i._id) === String(taxId));
  assert.ok(taxInv, 'Converted Tax Invoice must be listed');
  assert.equal(taxInv.paidAmount, 11800, 'Tax Invoice must show Term 1 paid (11,800)');
  assert.equal(taxInv.remainingAmount, 17700, 'Tax Invoice balance due must be 17,700 (not 29,500)');
  assert.equal(taxInv.status, 'Partially Paid');
  assert.equal(taxInv.paymentTerms[0].status, 'Paid', 'Term 1 must be marked Paid');
  assert.equal(taxInv.paymentTerms[1].status, 'Pending', 'Term 2 must remain Pending with 17,700');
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
  assert.equal(prRes.body.data.gatewayProvider, 'razorpay');
  const prData = prRes.body.data;
  assert.equal(prData.paymentLink, 'https://razorpay.me/@fundingbridgebusinesssolution');
  assert.ok(!prData.paymentLink.includes('?amount='), 'Must NEVER append ?amount= to razorpay.me/@handle');
  assert.ok(prData.greetingMessage.includes('https://razorpay.me/@fundingbridgebusinesssolution'));
  assert.ok(prData.greetingMessage.includes('Surya Prakash'));
  assert.ok(prData.greetingMessage.includes('23,600'));

  // Public portal rejects tampered signature and serves clean razorpayMeFallbackUrl without ?amount=
  const badPub = await request(app).get(`/api/v1/public/payment-requests/${prData.requestId}?sig=tampered`);
  assert.equal(badPub.status, 401);

  const pubRes = await request(app).get(`/api/v1/public/payment-requests/${prData.requestId}?sig=${prData.gatewaySignature}`);
  assert.equal(pubRes.status, 200);
  assert.equal(pubRes.body.data.amount, 23600);
  assert.equal(pubRes.body.data.amountLocked, true);
  assert.equal(pubRes.body.data.razorpayMeFallbackUrl, 'https://razorpay.me/@fundingbridgebusinesssolution');

  // Even if third-party .env RAZORPAY keys exist, default direct_razorpay_me keeps Direct Razorpay API disabled
  const { resolveRazorpayCredentials } = require('../src/services/razorpayService');
  const defaultCreds = resolveRazorpayCredentials({
    paymentSettings: { paymentGatewayMode: 'direct_razorpay_me', razorpayKeyId: 'rzp_other', razorpayKeySecret: 'sec_other' },
  });
  assert.equal(defaultCreds.enabled, false, 'Must NOT invoke third-party Razorpay API unless razorpay_api mode is explicitly enabled');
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

test('VQ-REJ-01 & PAY-GST-01: Rejected Verification Proofs lock finalized state; Employees can choose With GST vs Without GST when recording payments', async () => {
  const cRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'GST Choice Builders Pvt Ltd',
      contactPerson: 'Rohit Mehta',
      mobile: '9822334455',
      state: 'Uttar Pradesh',
    });
  assert.equal(cRes.status, 201);
  const cId = cRes.body.data._id;

  // 1. Application created Without GST (gstMode: 'none')
  const appRes = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientId: cId,
      services: [{ serviceId: serviceDoc?._id, serviceName: 'Udyam Registration', quantity: 1, unitPrice: 10000, gstPercent: 0 }],
      agreedAmount: 10000,
      gstMode: 'none',
      gstPercent: 0,
      paymentTerms: [
        { termLabel: 'Term 1', amount: 5000, serviceId: serviceDoc?._id },
        { termLabel: 'Term 2', amount: 5000, serviceId: serviceDoc?._id },
      ],
    });
  assert.equal(appRes.status, 201);
  const appId = appRes.body.data._id;
  const invId = appRes.body.data.proformaInvoice._id;
  assert.equal(appRes.body.data.proformaInvoice.totalGstAmount, 0, 'Without-GST application proforma must have 0 GST');
  assert.equal(appRes.body.data.proformaInvoice.gstType, 'NONE');

  // 2. Submit Proof #1 -> Reject -> ensure finalized proof cannot be re-reviewed
  const proof1 = await request(app)
    .post('/api/v1/verification-queue')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      applicationId: appId,
      amount: 5000,
      withGst: false,
      gstPercent: 0,
      paymentMode: 'Bank Transfer',
      transactionReference: 'REF-REJECT-ME',
    });
  assert.equal(proof1.status, 201);
  assert.equal(proof1.body.data.withGst, false);
  assert.equal(proof1.body.data.gstPercent, 0);

  const rejectRes = await request(app)
    .patch(`/api/v1/verification-queue/${proof1.body.data._id}/review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ status: 'Rejected', adminRemarks: 'Screenshot unclear' });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.body.data.status, 'Rejected');

  const retryAfterReject = await request(app)
    .patch(`/api/v1/verification-queue/${proof1.body.data._id}/review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ status: 'Approved', adminRemarks: 'Should be blocked' });
  assert.equal(retryAfterReject.status, 400, 'Rejected verification proof must remain cancelled/finalized');

  // 3. Submit Proof #2 Explicitly Without GST -> Approve -> Payment & ScoreLedger have 0 GST deduction
  const proof2 = await request(app)
    .post('/api/v1/verification-queue')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      applicationId: appId,
      amount: 5000,
      withGst: false,
      gstPercent: 0,
      paymentMode: 'UPI',
      transactionReference: 'UTR-NOGST-5000',
    });
  assert.equal(proof2.status, 201);

  const approveNoGst = await request(app)
    .patch(`/api/v1/verification-queue/${proof2.body.data._id}/review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ status: 'Approved', adminRemarks: 'Verified Without GST' });
  assert.equal(approveNoGst.status, 200);

  const paysRes = await request(app)
    .get('/api/v1/payments')
    .set('Authorization', `Bearer ${execToken}`)
    .query({ clientId: cId });
  assert.equal(paysRes.status, 200);
  const pNoGst = paysRes.body.data.items.find((p) => p.transactionReference === 'UTR-NOGST-5000');
  assert.ok(pNoGst, 'Approved Without-GST payment must exist');
  assert.equal(pNoGst.withGst, false);
  assert.equal(pNoGst.gstPercent, 0);
  assert.equal(pNoGst.gstAmount, 0);

  // 4. Record another payment via /payments choosing With GST (18%) explicitly
  const payWithGstRes = await request(app)
    .post('/api/v1/payments')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      invoiceId: invId,
      amountReceived: 2360,
      withGst: true,
      gstPercent: 18,
      paymentMode: 'NEFT',
      transactionReference: 'NEFT-WITHGST-2360',
    });
  assert.equal(payWithGstRes.status, 201);
  assert.equal(payWithGstRes.body.data.withGst, true);
  assert.equal(payWithGstRes.body.data.gstPercent, 18);
  assert.equal(payWithGstRes.body.data.gstAmount, 360);
});

test('CLIENT-EDIT-01: Employee & Admin can edit Client details & Total Agreed Fees (syncing active Invoice/Application), while enforcing ownership RBAC', async () => {
  const cRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'Livin Hospitality Typo',
      contactPerson: 'Audumbar Vaze',
      mobile: '9420696639',
      state: 'Maharashtra',
    });
  assert.equal(cRes.status, 201);
  const cId = cRes.body.data._id;

  // Create application with wrong initial agreedAmount = 12500
  const appRes = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientId: cId,
      services: [{ serviceId: serviceDoc?._id, serviceName: 'Consultancy', quantity: 1, unitPrice: 12500, gstPercent: 0 }],
      agreedAmount: 12500,
      gstMode: 'none',
      gstPercent: 0,
      paymentTerms: [{ termLabel: 'Term 1', amount: 12500, serviceId: serviceDoc?._id }],
    });
  assert.equal(appRes.status, 201);
  const appId = appRes.body.data._id;

  // Approve 2 payments totaling 25,000 via Verification Queue (simulating totalAmountPaid = 25000 vs wrong agreed 12500)
  for (const ref of ['LIVIIN-T1', 'LIVIIN-T2']) {
    const pReq = await request(app)
      .post('/api/v1/verification-queue')
      .set('Authorization', `Bearer ${execToken}`)
      .send({ applicationId: appId, amount: 12500, withGst: false, gstPercent: 0, transactionReference: ref });
    assert.equal(pReq.status, 201);
    const rev = await request(app)
      .patch(`/api/v1/verification-queue/${pReq.body.data._id}/review`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'Approved' });
    assert.equal(rev.status, 200);
  }

  // Other Sales Executive CANNOT edit this client
  const otherLogin = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'nishant@fundingbridge.co.in', password: 'Test@12345' });
  const otherForbidden = await request(app)
    .patch(`/api/v1/clients/${cId}`)
    .set('Authorization', `Bearer ${otherLogin.body.data.accessToken}`)
    .send({ clientName: 'Hijack' });
  assert.equal(otherForbidden.status, 403);

  // Owning Employee CAN edit wrong details & fix Total Agreed Fees 12500 -> 25000
  const empEdit = await request(app)
    .patch(`/api/v1/clients/${cId}`)
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'Liviin Hospitality Pvt Ltd',
      contactPerson: 'Audumbar Nagnathappa Vaze',
      businessType: 'Private Limited',
      pan: 'AAACL1234F',
      aadhaarNumber: '123412341234',
      gstin: '27AAACL1234F1Z2',
      totalAgreedFees: 25000,
    });
  assert.equal(empEdit.status, 200);
  assert.equal(empEdit.body.data.clientName, 'Liviin Hospitality Pvt Ltd');
  assert.equal(empEdit.body.data.totalAgreedFees, 25000);
  assert.equal(empEdit.body.data.totalAmountPaid, 25000);
  assert.equal(empEdit.body.data.outstandingAmount, 0);

  // Verify synced Profile, Invoice & Application all reflect 25000
  const profRes = await request(app)
    .get(`/api/v1/clients/${cId}`)
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(profRes.status, 200);
  assert.equal(profRes.body.data.client.totalAgreedFees, 25000);
  assert.equal(profRes.body.data.invoices[0].totalAmount, 25000);
  assert.equal(profRes.body.data.invoices[0].status, 'Paid');
  assert.equal(profRes.body.data.applications[0].agreedAmount, 25000);
});

test('SA-DEL-ALL-01: ONLY Super Admin can delete Payment Requests, Verification Queue, Payments, Invoices, and Clients', async () => {
  // Create temporary Client + Application + Proforma + Verification Proof + Payment Request
  const cRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientName: 'Delete Test Co',
      contactPerson: 'Shantanu Test',
      mobile: '9833445566',
      state: 'Uttar Pradesh',
    });
  assert.equal(cRes.status, 201);
  const cId = cRes.body.data._id;

  const appRes = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientId: cId,
      services: [{ serviceId: serviceDoc?._id, serviceName: 'PMFME', quantity: 1, unitPrice: 10000, gstPercent: 0 }],
      agreedAmount: 10000,
      gstMode: 'none',
      gstPercent: 0,
      paymentTerms: [{ termLabel: 'Term 1', amount: 10000, serviceId: serviceDoc?._id }],
    });
  assert.equal(appRes.status, 201);
  const appId = appRes.body.data._id;
  const invId = appRes.body.data.proformaInvoice._id;

  const prRes = await request(app)
    .post('/api/v1/payment-requests')
    .set('Authorization', `Bearer ${execToken}`)
    .send({
      clientId: cId,
      description: 'PMFME Consultancy Fee',
      baseAmount: 10000,
      gstPercent: 0,
    });
  assert.equal(prRes.status, 201);
  const prId = prRes.body.data._id;

  // Cancel the Payment Request first (like Shantanu in screenshot), verify Exec CANNOT delete, Super Admin CAN delete
  await request(app).patch(`/api/v1/payment-requests/${prId}/cancel`).set('Authorization', `Bearer ${execToken}`);
  const execDelPr = await request(app).delete(`/api/v1/payment-requests/${prId}`).set('Authorization', `Bearer ${execToken}`);
  assert.equal(execDelPr.status, 403);
  const saDelPr = await request(app).delete(`/api/v1/payment-requests/${prId}`).set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(saDelPr.status, 200);

  // Submit & approve verification proof, verify Exec CANNOT delete proof/payment/invoice/client, Super Admin CAN delete cleanly
  const vqRes = await request(app)
    .post('/api/v1/verification-queue')
    .set('Authorization', `Bearer ${execToken}`)
    .send({ applicationId: appId, amount: 5000, withGst: false, gstPercent: 0, transactionReference: 'DEL-VQ-1' });
  assert.equal(vqRes.status, 201);
  const vqId = vqRes.body.data._id;

  await request(app)
    .patch(`/api/v1/verification-queue/${vqId}/review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ status: 'Approved' });

  assert.equal((await request(app).delete(`/api/v1/verification-queue/${vqId}`).set('Authorization', `Bearer ${execToken}`)).status, 403);
  assert.equal((await request(app).delete(`/api/v1/invoices/${invId}`).set('Authorization', `Bearer ${execToken}`)).status, 403);
  assert.equal((await request(app).delete(`/api/v1/clients/${cId}`).set('Authorization', `Bearer ${execToken}`)).status, 403);

  // Delete approved verification proof -> reverses credited amount on Invoice & Client back to 0 paid / 10000 due
  assert.equal((await request(app).delete(`/api/v1/verification-queue/${vqId}`).set('Authorization', `Bearer ${superAdminToken}`)).status, 200);
  const afterVqDel = await request(app).get(`/api/v1/clients/${cId}`).set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(afterVqDel.body.data.client.totalAmountPaid, 0);
  assert.equal(afterVqDel.body.data.client.outstandingAmount, 10000);

  // Record a direct verified payment -> delete it via /payments/:id -> resyncs back to 0
  const payRes = await request(app)
    .post('/api/v1/payments')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ invoiceId: invId, amountReceived: 4000, withGst: false, gstPercent: 0, confirmVerification: true });
  assert.equal(payRes.status, 201);
  const payId = payRes.body.data._id;
  assert.equal((await request(app).delete(`/api/v1/payments/${payId}`).set('Authorization', `Bearer ${execToken}`)).status, 403);
  assert.equal((await request(app).delete(`/api/v1/payments/${payId}`).set('Authorization', `Bearer ${superAdminToken}`)).status, 200);

  // Super Admin deletes Invoice, then deletes Client
  assert.equal((await request(app).delete(`/api/v1/invoices/${invId}`).set('Authorization', `Bearer ${superAdminToken}`)).status, 200);
  assert.equal((await request(app).delete(`/api/v1/clients/${cId}`).set('Authorization', `Bearer ${superAdminToken}`)).status, 200);
  assert.equal((await request(app).get(`/api/v1/clients/${cId}`).set('Authorization', `Bearer ${superAdminToken}`)).status, 404);
});

test('PAYLINK-ORIGIN-01: Default mode uses clean razorpay.me/@fundingbridgebusinesssolution; crm_locked_portal never emits your-frontend-domain.com', async () => {
  const PaymentRequest = require('../src/models/PaymentRequest');
  const Setting = require('../src/models/Setting');
  const envCfg = require('../src/config/env');
  const origClientUrl = envCfg.CLIENT_URL;
  envCfg.CLIENT_URL = 'https://your-frontend-domain.com';

  try {
    // 1. Default direct_razorpay_me issues clean https://razorpay.me/@fundingbridgebusinesssolution and rewrites legacy DB records
    const directRes = await request(app)
      .post('/api/v1/payment-requests')
      .set('Authorization', `Bearer ${execToken}`)
      .set('Origin', 'https://crm.fundingbridge.co.in')
      .send({
        newClient: { clientName: 'Origin Test Co', contactPerson: 'Ravi', mobile: '9811220099' },
        description: 'MSME Udyam Consultancy',
        baseAmount: 10000,
        gstPercent: 18,
      });
    assert.equal(directRes.status, 201);
    const pr = directRes.body.data;
    assert.equal(pr.paymentLink, 'https://razorpay.me/@fundingbridgebusinesssolution');
    assert.ok(pr.greetingMessage.includes('https://razorpay.me/@fundingbridgebusinesssolution'));

    // Simulate legacy DB record saved previously with your-frontend-domain.com or rzp.io or ?amount=
    await PaymentRequest.findByIdAndUpdate(pr._id, {
      paymentLink: `https://your-frontend-domain.com/pay/${pr.requestId}?sig=${pr.gatewaySignature}`,
      greetingMessage: `Pay Now: https://your-frontend-domain.com/pay/${pr.requestId}?sig=${pr.gatewaySignature}`,
    });

    const listDirect = await request(app)
      .get('/api/v1/payment-requests')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .set('Origin', 'https://crm.fundingbridge.co.in');
    assert.equal(listDirect.status, 200);
    const fixedDirect = listDirect.body.data.find((r) => r._id === pr._id);
    assert.equal(fixedDirect.paymentLink, 'https://razorpay.me/@fundingbridgebusinesssolution');
    assert.ok(!fixedDirect.greetingMessage.includes('your-frontend-domain.com'));

    // 2. When switched to crm_locked_portal, uses live origin (never your-frontend-domain.com) and clean razorpayMeFallbackUrl
    await Setting.findOneAndUpdate({ key: 'global' }, { $set: { 'paymentSettings.paymentGatewayMode': 'crm_locked_portal' } });
    const listPortal = await request(app)
      .get('/api/v1/payment-requests')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .set('Origin', 'https://crm.fundingbridge.co.in');
    const fixedPortal = listPortal.body.data.find((r) => r._id === pr._id);
    assert.ok(fixedPortal.paymentLink.startsWith('https://crm.fundingbridge.co.in/pay/'));
    assert.ok(!fixedPortal.paymentLink.includes('your-frontend-domain.com'));

    const pubRes = await request(app).get(`/api/v1/public/payment-requests/${pr.requestId}?sig=${pr.gatewaySignature}`);
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.data.amount, 11800);
    assert.equal(pubRes.body.data.razorpayMeFallbackUrl, 'https://razorpay.me/@fundingbridgebusinesssolution');
  } finally {
    await Setting.findOneAndUpdate({ key: 'global' }, { $set: { 'paymentSettings.paymentGatewayMode': 'direct_razorpay_me' } });
    envCfg.CLIENT_URL = origClientUrl;
  }
});
