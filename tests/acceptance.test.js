const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

process.env.NODE_ENV = 'test';
process.env.STORAGE_PROVIDER = 'local';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_key_for_acceptance_suite_12345';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_acceptance_suite_12345';
process.env.DOCUMENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { connectDatabase } = require('../src/config/db');
const { ensureCoreSeeds } = require('../src/services/seedService');
const createApp = require('../src/app');
const User = require('../src/models/User');
const Service = require('../src/models/Service');
const Commission = require('../src/models/Commission');
const Lead = require('../src/models/Lead');
const LeadActivity = require('../src/models/LeadActivity');
const FollowUp = require('../src/models/FollowUp');
const Notification = require('../src/models/Notification');
const { ROLES } = require('../src/config/roles');
const { nextSequenceId } = require('../src/utils/idGenerator');

let replSet;
let app;

let superAdminToken;
let adminToken;
let managerToken;
let exec1Token;
let exec2Token;

let superAdminUser;
let managerUser;
let exec1User;
let exec2User;
let sampleService;

// Shared entities created across sequential acceptance tests
let exec1LeadId;
let exec2LeadId;
let convertedClientId;
let app1Id;
let app2Id;
let invoiceId;
let partialPayment1Id;
let uploadedDocId;
let attendanceId;

async function loginAs(email, password) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

test.before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replSet.getUri());
  await ensureCoreSeeds();
  app = createApp();

  const passwordHash = await bcrypt.hash('TestPass@2026', 10);
  superAdminUser = await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Virat Singh',
    email: 'super@fundingbridge.co.in',
    mobile: '8510053500',
    passwordHash,
    role: ROLES.SUPER_ADMIN,
    designation: 'Director',
  });

  const saLogin = await loginAs('super@fundingbridge.co.in', 'TestPass@2026');
  superAdminToken = saLogin.accessToken;

  const svcCount = await Service.countDocuments();
  assert.equal(svcCount, 111, 'All 111 services from services_export_2026-12-09.csv must be imported');

  sampleService = await Service.findOne({ name: 'CGTMSE' }).lean();
  assert.ok(sampleService, 'CSV service CGTMSE should be seeded');
  assert.equal(sampleService.sellingPrice, null, 'CSV imported service sellingPrice must stay null until Admin sets it');
});

test.after(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

test('AT-01: Super Admin can create and manage employees (Admin, Sales Manager, Sales Executives)', async () => {
  // Create Admin
  const adminRes = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      fullName: 'Admin User',
      email: 'admin@fundingbridge.co.in',
      mobile: '9811000001',
      password: 'Password@123',
      role: 'ADMIN',
      designation: 'Operations Head',
    });
  assert.equal(adminRes.status, 201);

  // Create Sales Manager
  const mgrRes = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      fullName: 'Sales Manager One',
      email: 'manager@fundingbridge.co.in',
      mobile: '9811000002',
      password: 'Password@123',
      role: 'SALES_MANAGER',
      designation: 'Sales Manager',
    });
  assert.equal(mgrRes.status, 201);
  managerUser = mgrRes.body.data;

  // Create Exec 1 reporting to Manager
  const exec1Res = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      fullName: 'Sales Exec One',
      email: 'exec1@fundingbridge.co.in',
      mobile: '9811000003',
      password: 'Password@123',
      role: 'SALES_EXECUTIVE',
      reportingManager: managerUser._id,
    });
  assert.equal(exec1Res.status, 201);
  exec1User = exec1Res.body.data;

  // Create Exec 2 (NOT reporting to Manager One, to test team isolation too)
  const exec2Res = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      fullName: 'Sales Exec Two',
      email: 'exec2@fundingbridge.co.in',
      mobile: '9811000004',
      password: 'Password@123',
      role: 'SALES_EXECUTIVE',
    });
  assert.equal(exec2Res.status, 201);
  exec2User = exec2Res.body.data;

  adminToken = (await loginAs('admin@fundingbridge.co.in', 'Password@123')).accessToken;
  managerToken = (await loginAs('manager@fundingbridge.co.in', 'Password@123')).accessToken;
  exec1Token = (await loginAs('exec1@fundingbridge.co.in', 'Password@123')).accessToken;
  exec2Token = (await loginAs('exec2@fundingbridge.co.in', 'Password@123')).accessToken;

  // Verify Sales Exec cannot create employees
  const forbiddenRes = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      fullName: 'Unauthorized',
      email: 'unauth@fundingbridge.co.in',
      mobile: '9811000099',
      password: 'Password@123',
      role: 'SALES_EXECUTIVE',
    });
  assert.equal(forbiddenRes.status, 403);
});

test('AT-02 & AT-03: Super Admin can upload Excel leads (with validation, duplicates, equal distribution) and assign leads', async () => {
  // Download template
  const tplRes = await request(app)
    .get('/api/v1/leads/excel/template')
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(tplRes.status, 200);

  // Build Excel buffer with 2 valid rows, 1 invalid mobile row, 1 in-file duplicate
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Leads');
  ws.addRow(['Business Name*', 'Contact Person*', 'Mobile Number*', 'Email', 'City', 'State', 'Required Funding Amount', 'Interested Service']);
  ws.addRow(['Alpha Steel Works', 'Ramesh Kumar', '9810000011', 'ramesh@alphasteel.in', 'Ghaziabad', 'Uttar Pradesh', 2000000, 'MSME Funding Consultancy']);
  ws.addRow(['Beta Tech Pvt Ltd', 'Sita Verma', '9810000012', 'sita@betatech.in', 'Noida', 'Uttar Pradesh', 3500000, 'MSME Funding Consultancy']);
  ws.addRow(['Broken Lead', 'No Phone', '123', 'bad-email', 'Delhi', 'Delhi', 0, '']);
  ws.addRow(['Duplicate Alpha', 'Ramesh Clone', '9810000011', 'ramesh@alphasteel.in', 'Ghaziabad', 'Uttar Pradesh', 1000000, '']);
  const excelBuf = Buffer.from(await wb.xlsx.writeBuffer());

  // Preview
  const prevRes = await request(app)
    .post('/api/v1/leads/excel/preview')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .attach('file', excelBuf, 'batch.xlsx');
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.body.data.summary.validCount, 2);
  assert.equal(prevRes.body.data.summary.errorCount, 1);
  assert.equal(prevRes.body.data.summary.duplicateCount, 1);

  // Commit with equal distribution between exec1 and exec2
  const impRes = await request(app)
    .post('/api/v1/leads/excel/import')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .field('distributionMode', 'equal_distribution')
    .field('employeeIds', JSON.stringify([exec1User._id, exec2User._id]))
    .attach('file', excelBuf, 'batch.xlsx');

  assert.equal(impRes.status, 201);
  assert.equal(impRes.body.data.importedCount, 2);
  assert.equal(impRes.body.data.distributionSummary[0].assignedCount, 1);
  assert.equal(impRes.body.data.distributionSummary[1].assignedCount, 1);

  // Also create & assign explicit leads for exec1 and exec2
  const l1 = await request(app)
    .post('/api/v1/leads')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      businessName: 'Gamma Exports Pvt Ltd',
      contactPerson: 'Vikram Sethi',
      mobile: '9820000001',
      email: 'vikram@gammaexports.in',
      city: 'Ghaziabad',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 4000000,
      interestedService: sampleService._id,
      leadSource: 'Website',
      assignedTo: exec1User._id,
    });
  assert.equal(l1.status, 201);
  exec1LeadId = l1.body.data._id;

  const l2 = await request(app)
    .post('/api/v1/leads')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      businessName: 'Delta Pharma LLP',
      contactPerson: 'Neha Joshi',
      mobile: '9820000002',
      email: 'neha@deltapharma.in',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      requiredFundingAmount: 1500000,
      interestedService: sampleService._id,
      leadSource: 'Referral',
      assignedTo: exec2User._id,
    });
  assert.equal(l2.status, 201);
  exec2LeadId = l2.body.data._id;
});

test('AT-04, AT-05, AT-06, AT-07, AT-19: Strict RBAC & DB ownership filtering for Sales Executive', async () => {
  // Exec1 sees only their own leads (2 total: 1 from equal dist + Gamma Exports)
  const listRes = await request(app)
    .get('/api/v1/leads')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(listRes.status, 200);
  assert.ok(listRes.body.data.items.every((l) => String(l.assignedTo._id) === String(exec1User._id)));

  // Exec1 CANNOT access Exec2's lead via direct API URL
  const directRes = await request(app)
    .get(`/api/v1/leads/${exec2LeadId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(directRes.status, 403);

  // Exec1 CANNOT export leads Excel
  const exportRes = await request(app)
    .get('/api/v1/leads/export/excel')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(exportRes.status, 403);

  // Exec1 CANNOT add or delete leads or modify service pricing or access settings/audit logs
  const createLeadRes = await request(app)
    .post('/api/v1/leads')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ businessName: 'Test', contactPerson: 'Test', mobile: '9999999999' });
  assert.equal(createLeadRes.status, 403);

  const deleteLeadRes = await request(app)
    .delete(`/api/v1/leads/${exec1LeadId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(deleteLeadRes.status, 403);

  const settingsRes = await request(app)
    .get('/api/v1/settings')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(settingsRes.status, 403);

  const auditRes = await request(app)
    .get('/api/v1/audit-logs')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(auditRes.status, 403);

  // Exec1 CANNOT see company-wide revenue on dashboard
  const dashRes = await request(app)
    .get('/api/v1/dashboard')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(dashRes.status, 200);
  assert.equal(dashRes.body.data.scope, 'self');
  assert.equal(dashRes.body.data.kpis.totalRevenue, null);
  assert.equal(dashRes.body.data.charts.monthlyRevenue.length, 0);

  // Admin also cannot access Super Admin audit logs or settings update
  const adminAudit = await request(app)
    .get('/api/v1/audit-logs')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(adminAudit.status, 403);
});

test('AT-08: Employees can create follow-ups and reminders (including overdue alerts)', async () => {
  const pastDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const fuRes = await request(app)
    .post('/api/v1/follow-ups')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      leadId: exec1LeadId,
      type: 'Callback',
      title: 'Verify GST certificate and turnover details',
      scheduledAt: pastDate,
    });
  assert.equal(fuRes.status, 201);

  const remRes = await request(app)
    .get('/api/v1/follow-ups/reminders')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(remRes.status, 200);
  assert.equal(remRes.body.data.overdue.length, 1);
  assert.equal(remRes.body.data.totalAlerts, 1);
});

test('AT-09: Converted leads become client records without duplicating customer', async () => {
  const conv1 = await request(app)
    .post(`/api/v1/clients/convert/${exec1LeadId}`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ gstin: '09AABCG1234A1Z5', agreedFee: 25000 });
  assert.equal(conv1.status, 201);
  convertedClientId = conv1.body.data.client._id;
  assert.equal(conv1.body.data.created, true);

  // Converting again returns same client without duplicate
  const conv2 = await request(app)
    .post(`/api/v1/clients/convert/${exec1LeadId}`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({});
  assert.equal(conv2.status, 200);
  assert.equal(conv2.body.data.created, false);
  assert.equal(conv2.body.data.client._id, convertedClientId);

  // Exec2 CANNOT access Exec1's client via direct API
  const forbiddenClient = await request(app)
    .get(`/api/v1/clients/${convertedClientId}`)
    .set('Authorization', `Bearer ${exec2Token}`);
  assert.equal(forbiddenClient.status, 403);
});

test('AT-10 & AT-11: Clients can have multiple applications with complete status history', async () => {
  const a1 = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientId: convertedClientId,
      serviceId: sampleService._id,
      schemeName: 'CGTMSE Credit Guarantee',
      applicationTitle: 'Working Capital Loan Application',
      fundingRequired: 4000000,
    });
  assert.equal(a1.status, 201);
  app1Id = a1.body.data._id;

  const a2 = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientId: convertedClientId,
      serviceName: 'MSME / Udyam Registration',
      applicationTitle: 'Udyam Registration Renewal',
    });
  assert.equal(a2.status, 201);
  app2Id = a2.body.data._id;

  // Progress status of app1 twice and verify full activity history
  const st1 = await request(app)
    .patch(`/api/v1/applications/${app1Id}/status`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ status: 'Eligibility Checking', remark: 'Checked CIBIL and Udyam' });
  assert.equal(st1.status, 200);

  const st2 = await request(app)
    .patch(`/api/v1/applications/${app1Id}/status`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ status: 'Application Submitted', portalReferenceNumber: 'CGTMSE-2026-9988' });
  assert.equal(st2.status, 200);
  assert.equal(st2.body.data.application.currentStatus, 'Application Submitted');
  assert.equal(st2.body.data.activities.length, 3); // created + 2 status changes
});

test('AT-12: Documents are encrypted in private vault, access-controlled, and access-logged', async () => {
  const pdfSample = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF');
  const upRes = await request(app)
    .post('/api/v1/documents')
    .set('Authorization', `Bearer ${exec1Token}`)
    .field('title', 'Gamma Exports PAN Card')
    .field('category', 'PAN')
    .field('clientId', convertedClientId)
    .field('applicationId', app1Id)
    .attach('file', pdfSample, { filename: 'pan-card.pdf', contentType: 'application/pdf' });

  assert.equal(upRes.status, 201);
  uploadedDocId = upRes.body.data._id;

  // Exec2 CANNOT download Exec1's document
  const forbiddenDoc = await request(app)
    .get(`/api/v1/documents/${uploadedDocId}/download`)
    .set('Authorization', `Bearer ${exec2Token}`);
  assert.equal(forbiddenDoc.status, 403);

  // Exec1 CAN download and decrypted bytes match original PDF
  const dlRes = await request(app)
    .get(`/api/v1/documents/${uploadedDocId}/download`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(dlRes.status, 200);
  assert.ok(Buffer.from(dlRes.body).equals(pdfSample));

  // Access logs recorded upload + download
  const logRes = await request(app)
    .get(`/api/v1/documents/${uploadedDocId}/access-logs`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(logRes.status, 200);
  assert.ok(logRes.body.data.some((l) => l.action === 'download'));
});

test('AT-13, AT-14, AT-15: GST Invoices, partial payment verification, PDF invoice, and non-duplicated Commission ledger', async () => {
  // Create GST Invoice: 25,000 + 18% GST = 29,500
  const invRes = await request(app)
    .post('/api/v1/invoices')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      clientId: convertedClientId,
      applicationId: app1Id,
      items: [{ serviceId: sampleService._id, description: sampleService.name, quantity: 1, unitPrice: 25000, gstPercent: 18 }],
    });
  assert.equal(invRes.status, 201);
  invoiceId = invRes.body.data._id;
  assert.equal(invRes.body.data.subtotal, 25000);
  assert.equal(invRes.body.data.totalGstAmount, 4500);
  assert.equal(invRes.body.data.cgstAmount, 2250);
  assert.equal(invRes.body.data.sgstAmount, 2250);
  assert.equal(invRes.body.data.totalAmount, 29500);

  // Download Invoice PDF
  const pdfRes = await request(app)
    .get(`/api/v1/invoices/${invoiceId}/pdf`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers['content-type'], 'application/pdf');

  // Exec1 submits manual partial payment of 10,000 -> starts as pending_verification (does NOT credit balance yet!)
  const pay1Res = await request(app)
    .post('/api/v1/payments')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      invoiceId,
      amountReceived: 10000,
      paymentMode: 'UPI',
      transactionReference: 'UPI-REF-10001',
    });
  assert.equal(pay1Res.status, 201);
  partialPayment1Id = pay1Res.body.data._id;
  assert.equal(pay1Res.body.data.verificationStatus, 'pending_verification');

  // Check client outstanding is still 29,500 until verified
  const profBefore = await request(app)
    .get(`/api/v1/clients/${convertedClientId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(profBefore.body.data.client.totalAmountPaid, 0);
  assert.equal(profBefore.body.data.client.outstandingAmount, 29500);

  // Super Admin verifies partial payment -> outstanding becomes 19,500 and commission created once!
  const verRes = await request(app)
    .patch(`/api/v1/payments/${partialPayment1Id}/verify`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ action: 'verify' });
  assert.equal(verRes.status, 200);
  assert.equal(verRes.body.data.verificationStatus, 'verified');
  assert.equal(verRes.body.data.paymentStatus, 'Partially Paid');

  // Re-verifying same payment must remain idempotent and NOT duplicate commission
  const verResDup = await request(app)
    .patch(`/api/v1/payments/${partialPayment1Id}/verify`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ action: 'verify' });
  assert.equal(verResDup.status, 200);

  const comms = await Commission.find({ payment: partialPayment1Id }).lean();
  assert.equal(comms.length, 1, 'Commission must never be calculated twice for the same payment');

  // Check client balance updated accurately: 29,500 - 10,000 = 19,500
  const profAfter = await request(app)
    .get(`/api/v1/clients/${convertedClientId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(profAfter.body.data.client.totalAmountPaid, 10000);
  assert.equal(profAfter.body.data.client.outstandingAmount, 19500);

  // Exec2 CANNOT access Exec1's payment directly
  const forbiddenPay = await request(app)
    .get(`/api/v1/payments/${partialPayment1Id}`)
    .set('Authorization', `Bearer ${exec2Token}`);
  assert.equal(forbiddenPay.status, 403);
});

test('AT-16: Attendance check-in, check-out, correction request & admin approval in IST', async () => {
  const inRes = await request(app)
    .post('/api/v1/attendance/check-in')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ notes: 'Morning login' });
  assert.equal(inRes.status, 201);
  attendanceId = inRes.body.data._id;
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(inRes.body.data.dateKey));

  const outRes = await request(app)
    .post('/api/v1/attendance/check-out')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ notes: 'Day end' });
  assert.equal(outRes.status, 200);
  assert.ok(outRes.body.data.checkOutTime);

  const corrRes = await request(app)
    .post(`/api/v1/attendance/${attendanceId}/correction`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ requestedStatus: 'Present', reason: 'Field visit before office check-in' });
  assert.equal(corrRes.status, 200);

  const revRes = await request(app)
    .patch(`/api/v1/attendance/${attendanceId}/correction-review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ decision: 'approve', comment: 'Approved by MD' });
  assert.equal(revRes.status, 200);
  assert.equal(revRes.body.data.status, 'Present');
});

test('AT-17 & AT-18: Dashboard metrics match DB records & Search/Sort/Filter/Pagination/Reports work', async () => {
  const dashRes = await request(app)
    .get('/api/v1/dashboard?datePreset=all')
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(dashRes.status, 200);
  const { kpis } = dashRes.body.data;

  assert.equal(kpis.totalLeads, 4); // 2 imported + 2 created
  assert.equal(kpis.convertedLeads, 1);
  assert.equal(kpis.totalClients, 1);
  assert.equal(kpis.activeApplications, 2);
  assert.equal(kpis.totalPaymentsReceived, 10000);
  assert.equal(kpis.pendingPayments, 19500);
  assert.equal(kpis.totalRevenue, 10000);
  assert.equal(kpis.employeeCount, 5);

  // Search, sort, filter, pagination on leads
  const searchRes = await request(app)
    .get('/api/v1/leads?search=Gamma&page=1&limit=5&sortBy=createdAt&sortOrder=desc')
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.body.data.items.length, 1);
  assert.equal(searchRes.body.data.items[0].businessName, 'Gamma Exports Pvt Ltd');

  // Global search scoped by permission
  const gSearchExec2 = await request(app)
    .get('/api/v1/search?q=Gamma')
    .set('Authorization', `Bearer ${exec2Token}`);
  assert.equal(gSearchExec2.status, 200);
  assert.equal(gSearchExec2.body.data.leads.length, 0);
  assert.equal(gSearchExec2.body.data.clients.length, 0);

  // Reports export Excel & PDF for Super Admin
  const repXlsx = await request(app)
    .get('/api/v1/reports/payment_collection/export?format=xlsx')
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(repXlsx.status, 200);

  const repPdf = await request(app)
    .get('/api/v1/reports/payment_collection/export?format=pdf')
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(repPdf.status, 200);
});

test('AT-20 (Sales Executive Panel): Overview, Verification Queue, Documents Summary, Payment Requests & My Score Ledger', async () => {
  // 1. Check Sales Exec Overview & My Score after verified partial payment of 10,000 (on 25000 + 4500 GST invoice)
  const ovRes = await request(app)
    .get('/api/v1/sales-exec/overview')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(ovRes.status, 200);
  assert.equal(ovRes.body.data.kpis.receivedCredits, 10000);
  assert.equal(ovRes.body.data.scoreTrend.length, 6);

  const scoreRes = await request(app)
    .get('/api/v1/sales-exec/my-score')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(scoreRes.status, 200);
  assert.equal(scoreRes.body.data.kpis.payments, 10000);
  assert.ok(scoreRes.body.data.entries.length >= 1);

  // 2. Exec1 submits payment proof to Verification Queue
  const proofRes = await request(app)
    .post('/api/v1/verification-queue')
    .set('Authorization', `Bearer ${exec1Token}`)
    .field('applicationId', app1Id)
    .field('amount', '5900')
    .field('paymentMode', 'UPI')
    .field('transactionReference', 'UPI-PROOF-5900');
  assert.equal(proofRes.status, 201);
  const proofId = proofRes.body.data._id;

  // Exec1 CANNOT approve their own payment proof!
  const selfApproveRes = await request(app)
    .patch(`/api/v1/verification-queue/${proofId}/review`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ status: 'Approved' });
  assert.equal(selfApproveRes.status, 403);

  // Super Admin approves the proof -> updates ScoreLedger
  const adminApproveRes = await request(app)
    .patch(`/api/v1/verification-queue/${proofId}/review`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ status: 'Approved', adminRemarks: 'Verified in HDFC statement' });
  assert.equal(adminApproveRes.status, 200);
  assert.equal(adminApproveRes.body.data.status, 'Approved');

  // 3. Payment Requests: Exec1 cannot exceed Admin discount limit; cannot mark Paid directly
  const overDiscountRes = await request(app)
    .post('/api/v1/payment-requests')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientId: convertedClientId,
      applicationId: app1Id,
      serviceId: sampleService._id,
      description: 'Excessive discount attempt',
      baseAmount: 25000,
      discountAmount: 20000, // exceeds 15% maxDiscountPercent
    });
  assert.equal(overDiscountRes.status, 403);

  const prRes = await request(app)
    .post('/api/v1/payment-requests')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientId: convertedClientId,
      applicationId: app1Id,
      serviceId: sampleService._id,
      description: 'Remaining Milestone Fee',
      baseAmount: 5000,
      discountAmount: 0,
      gstPercent: 18,
    });
  assert.equal(prRes.status, 201);
  assert.equal(prRes.body.data.status, 'Link Created');
  const prId = prRes.body.data._id;

  // Exec1 CANNOT reconcile/mark payment request Paid directly
  const execReconcileRes = await request(app)
    .post(`/api/v1/payment-requests/${prId}/reconcile`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({});
  assert.equal(execReconcileRes.status, 403);

  // Admin reconciles Payment Request -> settled & credited
  const adminReconcileRes = await request(app)
    .post(`/api/v1/payment-requests/${prId}/reconcile`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ gatewayPaymentId: 'GW-TEST-991' });
  assert.equal(adminReconcileRes.status, 200);
  assert.equal(adminReconcileRes.body.data.status, 'Paid');

  // 4. Documents summary returns authorized client document counters
  const docSumRes = await request(app)
    .get('/api/v1/documents/summary')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(docSumRes.status, 200);
  assert.equal(docSumRes.body.data.length, 1);

  // Exec2 sees 0 clients in document summary
  const docSumExec2 = await request(app)
    .get('/api/v1/documents/summary')
    .set('Authorization', `Bearer ${exec2Token}`);
  assert.equal(docSumExec2.status, 200);
  assert.equal(docSumExec2.body.data.length, 0);

  // Application ID format starts with APP-YYYYMMDD-
  const appsExec1 = await request(app)
    .get('/api/v1/applications')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.ok(/^APP-\d{8}-\d{4}$/.test(appsExec1.body.data.items[0].applicationId));
});

test('AT-21 (Update): 111 CSV Services, Exec Client Creation, 4-Tab Application with Payment Terms, & FundingBridge Proforma Invoice PDF', async () => {
  // 1. Verify CSV preservation & re-import idempotency
  const pmfme = await Service.findOne({ name: 'PMFME' }).lean();
  assert.equal(pmfme.serviceDeduction, null, 'Blank CSV deduction must be preserved as null');
  const aim = await Service.findOne({ name: 'Atal Innovation Mission (AIM)' }).lean();
  assert.equal(aim.serviceDeduction, 0, 'Zero CSV deduction must be preserved as 0');
  assert.equal(aim.color, '#9d2020');

  const csvPath = path.resolve(__dirname, '../data/services_export_2026-12-09.csv');
  const csvBuf = fs.readFileSync(csvPath);
  const reimportRes = await request(app)
    .post('/api/v1/services/import/csv')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .attach('file', csvBuf, 'services_export_2026-12-09.csv');
  assert.equal(reimportRes.status, 201);
  assert.equal(reimportRes.body.data.totalInCsv, 111);
  assert.equal(reimportRes.body.data.importedCount, 0);
  assert.equal(reimportRes.body.data.duplicateCount, 111);

  // Admin configures selling price for CGTMSE; Sales Exec cannot modify pricing
  const execPriceFail = await request(app)
    .patch(`/api/v1/services/${sampleService._id}`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ sellingPrice: 50000 });
  assert.equal(execPriceFail.status, 403);

  const adminPriceOk = await request(app)
    .patch(`/api/v1/services/${sampleService._id}`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ sellingPrice: 50000, serviceDeduction: 0 });
  assert.equal(adminPriceOk.status, 200);
  assert.equal(adminPriceOk.body.data.sellingPrice, 50000);

  // 2. Sales Exec creates a new client directly (auto-assigned to self; cannot assign to exec2)
  const badAssignClient = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientName: 'Unauthorized Assign Test',
      contactPerson: 'Test',
      mobile: '9830000009',
      assignedTo: exec2User._id,
    });
  assert.equal(badAssignClient.status, 403);

  const newClientRes = await request(app)
    .post('/api/v1/clients')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientName: 'Jamna Pal Agro Industries',
      contactPerson: 'Jamna Pal',
      mobile: '9830000001',
      email: 'jamna@agroind.in',
      businessType: 'Proprietorship',
      pan: 'JNDPP3621K',
      gstin: '23JNDPP3621K1ZV',
      addressLine1: 'Gangayach, VTC: Karree, PO: Karri',
      city: 'Chhatarpur',
      state: 'Madhya Pradesh',
      pincode: '471105',
      notes: 'Created from Create Application + modal',
    });
  assert.equal(newClientRes.status, 201);
  const newClientId = newClientRes.body.data._id;
  assert.equal(String(newClientRes.body.data.assignedTo), String(exec1User._id));

  // Duplicate check returns existing owned client
  const dupRes = await request(app)
    .get('/api/v1/clients/check-duplicates?mobile=9830000001')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.body.data.duplicate.ownedByCaller, true);
  assert.equal(dupRes.body.data.duplicate.client._id, newClientId);

  // 3. Create Application with 3 Payment Terms (17700 + 17700 + 23600 = 59000 GST-inclusive)
  const appCreateRes = await request(app)
    .post('/api/v1/applications')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      clientId: newClientId,
      serviceId: sampleService._id,
      applicationTitle: 'Consulting Service - CGTMSE Mandate',
      gstMode: 'inclusive',
      gstPercent: 18,
      agreedAmount: 59000,
      paymentTerms: [
        { termLabel: 'Term 1', amount: 17700, serviceId: sampleService._id },
        { termLabel: 'Term 2', amount: 17700, serviceId: sampleService._id },
        { termLabel: 'Term 3', amount: 23600, serviceId: sampleService._id },
      ],
      owners: [{ name: 'Jamna Pal', designation: 'Proprietor', ownershipPercent: 100, contact: '9830000001' }],
      identification: { pan: 'JNDPP3621K', gstin: '23JNDPP3621K1ZV', udyamNumber: 'UDYAM-MP-01-0001234' },
      projectDetails: 'Working capital expansion unit',
    });
  assert.equal(appCreateRes.status, 201);
  assert.equal(appCreateRes.body.data.totalExclGst, 50000);
  assert.equal(appCreateRes.body.data.totalGstAmount, 9000);
  assert.equal(appCreateRes.body.data.paymentTerms.length, 3);
  const proforma = appCreateRes.body.data.proformaInvoice;
  assert.ok(proforma, 'Auto-generated Proforma Invoice must be returned');
  assert.equal(proforma.invoiceType, 'Proforma Invoice');
  assert.ok(proforma.invoiceNumber.startsWith('FB/PI/'));
  assert.equal(proforma.totalAmount, 59000);

  // 4. Download Proforma PDF & verify FundingBridge IDFC FIRST Bank Details and NO old Farsight details
  const pdfRes = await request(app)
    .get(`/api/v1/invoices/${proforma._id}/pdf`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers['content-type'], 'application/pdf');
  const pdfBuf = pdfRes.body;
  const rawPdf = pdfBuf.toString('latin1');
  assert.ok(rawPdf.includes('%PDF-'), 'Valid PDF buffer');
  assert.ok(rawPdf.includes('/MediaBox [0 0 595.28 841.89]'), 'Must render in A4 page dimensions');
  // Decode PDFKit hex-encoded TJ chunks
  let decodedPdfText = '';
  const hexMatches = rawPdf.matchAll(/<([0-9a-fA-F]+)>/g);
  for (const m of hexMatches) {
    decodedPdfText += Buffer.from(m[1], 'hex').toString('latin1');
  }
  assert.ok(decodedPdfText.includes('88881110051'), 'Must include exact FundingBridge IDFC FIRST account number');
  assert.ok(decodedPdfText.includes('IDFB0021424'), 'Must include exact IFSC code');
  assert.ok(decodedPdfText.includes('IDFBINBBMUM'), 'Must include exact SWIFT code');
  assert.ok(decodedPdfText.includes('GHAZIABAD - INDIRAPURAM 2 BRANCH'), 'Must include exact branch');
  assert.ok(decodedPdfText.includes('PROFORMA INVOICE'), 'Must include PROFORMA INVOICE header');
  assert.ok(!decodedPdfText.includes('Farsight'), 'Must not contain Farsight text');
  assert.ok(!decodedPdfText.includes('6200331997'), 'Must not contain old bank account number');

  // 5. Sales Exec CANNOT convert Proforma to Tax Invoice; Super Admin CAN
  const execTaxFail = await request(app)
    .post(`/api/v1/invoices/${proforma._id}/convert-to-tax`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(execTaxFail.status, 403);

  const adminTaxOk = await request(app)
    .post(`/api/v1/invoices/${proforma._id}/convert-to-tax`)
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(adminTaxOk.status, 201);
  assert.equal(adminTaxOk.body.data.invoiceType, 'Tax Invoice');
  assert.ok(adminTaxOk.body.data.invoiceNumber.startsWith('FB/TI/'));
});

test('AT-22 (Hierarchy & Permissions): 3-Level Hierarchy, Admin Scope Isolation, & Privilege Escalation Prevention', async () => {
  // 1. Admin CANNOT create another Admin or Super Admin
  const adminCreateAdminFail = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      fullName: 'Rogue Admin',
      email: 'rogue@fundingbridge.co.in',
      mobile: '9899000011',
      password: 'Password@123',
      role: 'ADMIN',
    });
  assert.equal(adminCreateAdminFail.status, 403);

  // 2. Admin CAN create a Sales Executive -> automatically bound to Admin's reportingManager scope
  const adminCreateExec = await request(app)
    .post('/api/v1/employees')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      fullName: 'Admin Team Exec',
      email: 'adminteamexec@fundingbridge.co.in',
      mobile: '9899000012',
      password: 'Password@123',
      role: 'SALES_EXECUTIVE',
    });
  assert.equal(adminCreateExec.status, 201);
  const newExecId = adminCreateExec.body.data._id;

  // 3. Admin CANNOT modify Super Admin or grant permissions Admin doesn't hold
  const adminEditSaFail = await request(app)
    .patch(`/api/v1/employees/${superAdminUser._id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ status: 'inactive' });
  assert.equal(adminEditSaFail.status, 403);

  const adminEscalateFail = await request(app)
    .patch(`/api/v1/employees/${newExecId}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ customPermissions: ['audit:read'] });
  assert.equal(adminEscalateFail.status, 403);

  // 4. Admin CANNOT access leads/clients of exec1 (who reports to Sales Manager, not Admin)
  const adminSeeExec1LeadFail = await request(app)
    .get(`/api/v1/leads/${exec1LeadId}`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(adminSeeExec1LeadFail.status, 403);

  // 5. Super Admin CAN view hierarchy & reassign Admin Team Exec & view login history
  const hierRes = await request(app)
    .get('/api/v1/hierarchy')
    .set('Authorization', `Bearer ${superAdminToken}`);
  assert.equal(hierRes.status, 200);
  assert.ok(hierRes.body.data.users.some((u) => u.email === 'super@fundingbridge.co.in' && (u.loginHistory || []).length >= 1));

  // Admin CANNOT update Super Admin role permissions
  const roles = hierRes.body.data.roles;
  const saRole = roles.find((r) => r.name === 'SUPER_ADMIN');
  const adminRoleMutFail = await request(app)
    .patch(`/api/v1/settings/roles/${saRole._id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ permissions: [] });
  assert.equal(adminRoleMutFail.status, 403);

  // Super Admin CANNOT downgrade Super Admin role permissions either
  const saRoleDowngradeFail = await request(app)
    .patch(`/api/v1/settings/roles/${saRole._id}`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ permissions: [] });
  assert.equal(saRoleDowngradeFail.status, 403);

  // Global search includes invoices & services
  const gSearch = await request(app)
    .get('/api/v1/search?q=CGTMSE')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(gSearch.status, 200);
  assert.ok(gSearch.body.data.services.length >= 1);
});

test('AT-23 (Lead Reference Format & Follow-ups): 11-Col Excel Template/Import/Export, Blank Status, Remarks I/II/III, Immutable History & Sales Exec Dashboard', async () => {
  const EXPECTED_HEADERS = [
    'Date',
    'Client Name',
    'Contact No.',
    'Email',
    'Company Name',
    'Address',
    'Alloted To',
    'Status',
    'Remarks',
    'Remarks II',
    'Remarks III',
  ];

  // 1. Download template & verify exact 11 headers in exact sequence
  const tplRes = await request(app)
    .get('/api/v1/leads/excel/template')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(tplRes.status, 200);
  const tplWb = new ExcelJS.Workbook();
  await tplWb.xlsx.load(tplRes.body);
  const tplHeaders = tplWb.worksheets[0].getRow(1).values.slice(1, 12);
  assert.deepEqual(tplHeaders, EXPECTED_HEADERS);

  // 2. Import 11-column spreadsheet with Indian p:+91 and international +1 numbers; leave Status & Remarks blank by default
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(EXPECTED_HEADERS);
  ws.addRow([
    '8-Oct-2026',
    'Karanjeet Singh',
    'p:+919876501122',
    'karanjeet@transport.in',
    'Dumper Transport Corp',
    'Himachal Pradesh',
    '',
    'Busy',
    'Should stay blank when importHistoricalStatusRemarks is false',
    '',
    '',
  ]);
  ws.addRow([
    '14-Oct-2026',
    'Naufal Kollaparambil',
    'p:+17012734654',
    'naufal@globalventures.com',
    'Global Ventures LLC',
    'Kerala',
    '',
    '',
    '',
    '',
    '',
  ]);
  const importBuf = Buffer.from(await wb.xlsx.writeBuffer());

  const impRes = await request(app)
    .post('/api/v1/leads/excel/import')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .field('distributionMode', 'single')
    .field('employeeIds', JSON.stringify([exec1User._id]))
    .field('importHistoricalStatusRemarks', 'false')
    .attach('file', importBuf, 'prabhat-batch.xlsx');
  assert.equal(impRes.status, 201);
  assert.equal(impRes.body.data.importedCount, 2);

  // Verify imported leads have blank status/remarks & separate Company Name vs Address
  const execLeadsRes = await request(app)
    .get('/api/v1/leads?search=Karanjeet')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(execLeadsRes.status, 200);
  const importedLead = execLeadsRes.body.data.items[0];
  assert.equal(importedLead.clientName, 'Karanjeet Singh');
  assert.equal(importedLead.companyName, 'Dumper Transport Corp');
  assert.equal(importedLead.address, 'Himachal Pradesh');
  assert.equal(importedLead.status, '');
  assert.equal(importedLead.remarks, '');

  // 3. Employee updates Status & 3 Remarks twice -> permanent immutable LeadActivity records created
  const fu1 = await request(app)
    .post(`/api/v1/leads/${importedLead._id}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      status: 'Busy',
      remarks: 'Called client, line busy',
      remarks2: 'Will retry post lunch',
      nextFollowUpDate: new Date(Date.now() + 3600 * 1000).toISOString(),
    });
  assert.equal(fu1.status, 200);
  assert.equal(fu1.body.data.lead.status, 'Busy');

  const fu2 = await request(app)
    .post(`/api/v1/leads/${importedLead._id}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      status: 'Docs Recieve',
      remarks: '10 cr proprietor.. asked to share docs',
      remarks2: 'Docs received on WhatsApp',
      remarks3: 'Ready for evaluation',
    });
  assert.equal(fu2.status, 200);
  assert.equal(fu2.body.data.lead.status, 'Docs Recieve');
  assert.equal(fu2.body.data.lead.remarks3, 'Ready for evaluation');
  assert.ok(fu2.body.data.activities.length >= 3); // imported + fu1 + fu2 preserved!
  const latestAct = fu2.body.data.activities[0];
  assert.equal(latestAct.previousStatus, 'Busy');
  assert.equal(latestAct.updatedStatus, 'Docs Recieve');
  assert.ok(latestAct.employeeName);

  // 4. Sales Exec CANNOT bulk assign or update another exec's lead
  const bulkFail = await request(app)
    .post('/api/v1/leads/bulk-assign')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ leadIds: [importedLead._id], assignedTo: exec2User._id });
  assert.equal(bulkFail.status, 403);

  const otherLeadFail = await request(app)
    .post(`/api/v1/leads/${exec2LeadId}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ status: 'DND', remarks: 'Unauthorized' });
  assert.equal(otherLeadFail.status, 403);

  // 5. Super Admin CAN export exact 11-column Excel with updated Status & Remarks
  const expRes = await request(app)
    .get('/api/v1/leads/export/excel')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(expRes.status, 200);
  const expWb = new ExcelJS.Workbook();
  await expWb.xlsx.load(expRes.body);
  const expHeaders = expWb.worksheets[0].getRow(1).values.slice(1, 12);
  assert.deepEqual(expHeaders, EXPECTED_HEADERS);

  // 6. Super Admin CAN manage dynamic Lead Status options; Sales Exec blocked
  const stDeny = await request(app)
    .patch('/api/v1/leads/statuses')
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ statuses: [{ name: 'Hack', isActive: true }] });
  assert.equal(stDeny.status, 403);

  const stGet = await request(app)
    .get('/api/v1/leads/statuses')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(stGet.status, 200);
  assert.ok(stGet.body.data.some((s) => s.name === 'Docs Recieve'));

  // 7. Employee Overview exposes real DB leadStats
  const ovRes = await request(app)
    .get('/api/v1/sales-exec/overview')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(ovRes.status, 200);
  assert.ok(ovRes.body.data.leadStats.totalAssignedLeads >= 2);
  assert.ok(ovRes.body.data.leadStats.docsReceived >= 1);
});

test('AT-24 (Update): Intelligent Lead Follow-up, Accountability, Ageing, Calendar & Performance Monitoring', async () => {
  // 1. Create a fresh lead assigned to exec1 -> Workflow A notification & activity
  const leadCreate = await request(app)
    .post('/api/v1/leads')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({
      clientName: 'Raghav Textiles Pvt Ltd',
      mobile: '9871122334',
      email: 'raghav@textiles.in',
      companyName: 'Raghav Textiles Pvt Ltd',
      address: 'Surat, Gujarat',
      assignedTo: exec1User._id,
    });
  assert.equal(leadCreate.status, 201);
  const leadId = leadCreate.body.data._id;
  assert.ok(leadCreate.body.data.assignedAt);

  // Verify Workflow A notification generated for exec1
  const exec1Notifs = await Notification.find({ recipient: exec1User._id, entityId: leadId }).lean();
  assert.ok(exec1Notifs.length >= 1);

  // 2. Mandatory Update Validations: Call Back requires date & time; Contact activity requires remarks; No-Contact allows blank remarks
  const missingRemarkRes = await request(app)
    .post(`/api/v1/leads/${leadId}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      activityType: 'Follow-up Call',
      status: 'Busy',
      remarks: '',
    });
  assert.equal(missingRemarkRes.status, 400);
  assert.equal(missingRemarkRes.body.code, 'REMARK_REQUIRED');

  // No-Contact Attempt / Not Answered allowed without forced remarks
  const noContactRes = await request(app)
    .post(`/api/v1/leads/${leadId}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      activityType: 'No-Contact Attempt',
      status: 'Not Answered',
      remarks: '',
    });
  assert.equal(noContactRes.status, 200);
  assert.equal(noContactRes.body.data.lead.status, 'Not Answered');

  // Call Back without date+time must fail
  const callBackNoTimeRes = await request(app)
    .post(`/api/v1/leads/${leadId}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      activityType: 'Callback Scheduled',
      status: 'Call Back',
      remarks: 'Client wants callback',
      nextFollowUpDate: '2026-12-20',
    });
  assert.equal(callBackNoTimeRes.status, 400);
  assert.equal(callBackNoTimeRes.body.code, 'CALLBACK_SCHEDULE_REQUIRED');

  // 3. Valid Call Back with date + time -> creates scheduled FollowUp reminder, notification & permanent history
  const validCallBack = await request(app)
    .post(`/api/v1/leads/${leadId}/followup`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      activityType: 'Callback Scheduled',
      status: 'Call Back',
      remarks: 'Call tomorrow at 2:30 PM',
      nextFollowUpDate: '2026-12-20',
      nextFollowUpTime: '14:30',
    });
  assert.equal(validCallBack.status, 200);
  assert.equal(validCallBack.body.data.lead.followUpStatus, 'Scheduled');
  assert.equal(validCallBack.body.data.lead.nextFollowUpTime, '14:30');
  assert.ok(validCallBack.body.data.activities.length >= 4);
  const cbActivity = validCallBack.body.data.activities[0];
  assert.equal(cbActivity.activityType, 'Callback Scheduled');
  assert.equal(cbActivity.previousStatus, 'Not Answered');
  assert.equal(cbActivity.updatedStatus, 'Call Back');
  assert.equal(cbActivity.followUpTime, '14:30');
  assert.equal(cbActivity.leadCode, validCallBack.body.data.lead.leadId);
  assert.equal(cbActivity.clientName, 'Raghav Textiles Pvt Ltd');
  assert.ok(cbActivity.employeeCode);

  // 4. Calendar & Follow-up Completion workflow
  const calRes = await request(app)
    .get('/api/v1/follow-ups/calendar')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(calRes.status, 200);
  const scheduledCalItem = calRes.body.data.find((e) => String(e.lead?._id || e.lead) === String(leadId));
  assert.ok(scheduledCalItem, 'Callback should appear in Follow-up Calendar');
  assert.equal(scheduledCalItem.followUpTime, '14:30');

  // Reschedule callback -> preserves old record as Rescheduled & creates new Scheduled
  const reschedRes = await request(app)
    .patch(`/api/v1/follow-ups/${scheduledCalItem._id}`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      status: 'Rescheduled',
      scheduledAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(), // make it overdue intentionally to test overdue visibility!
      followUpTime: '11:00',
      notes: 'Moved to earlier slot',
    });
  assert.equal(reschedRes.status, 200);
  const rescheduledFuId = reschedRes.body.data._id;
  assert.equal(reschedRes.body.data.displayStatus, 'Overdue');

  // Overdue callback appears in /follow-ups/reminders and /follow-ups/dashboard
  const remRes = await request(app)
    .get('/api/v1/follow-ups/reminders')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(remRes.status, 200);
  assert.ok(remRes.body.data.overdue.some((f) => String(f._id) === String(rescheduledFuId)));

  // Complete follow-up updates FollowUp + Lead + permanent history
  const completeFuRes = await request(app)
    .patch(`/api/v1/follow-ups/${rescheduledFuId}`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({
      status: 'Completed',
      outcome: 'Spoke with Raghav, docs promised',
      leadStatus: 'Docs Recieve',
      remarks: 'Documents shared via email',
    });
  assert.equal(completeFuRes.status, 200);
  assert.equal(completeFuRes.body.data.status, 'Completed');

  // 5. Lead Ageing & Neglected Lead Alerts (never auto-marks Lost)
  await Lead.findByIdAndUpdate(leadId, {
    lastActivityAt: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000),
    leadCreationDate: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
  });
  const agedLeadRes = await request(app)
    .get(`/api/v1/leads/${leadId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(agedLeadRes.status, 200);
  assert.equal(agedLeadRes.body.data.lead.ageing.category, 'Overdue Attention');
  assert.notEqual(agedLeadRes.body.data.lead.status, 'Lost');

  // 6. Admin Supervision Management Note: visible to Admin/Super Admin, hidden from Sales Exec!
  const mgmtNoteDeny = await request(app)
    .post(`/api/v1/leads/${leadId}/management-note`)
    .set('Authorization', `Bearer ${exec1Token}`)
    .send({ text: 'Exec attempt' });
  assert.equal(mgmtNoteDeny.status, 403);

  const mgmtNoteOk = await request(app)
    .post(`/api/v1/leads/${leadId}/management-note`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ text: 'Supervisor review: prioritize financial docs' });
  assert.equal(mgmtNoteOk.status, 201);
  assert.equal(mgmtNoteOk.body.data.lead.managementNotes.length, 1);

  const execReadLead = await request(app)
    .get(`/api/v1/leads/${leadId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(execReadLead.status, 200);
  assert.equal(execReadLead.body.data.lead.managementNotes, undefined, 'Management notes must not be leaked to Sales Exec');
  assert.ok(!execReadLead.body.data.activities.some((a) => a.actionType === 'management_note'));

  // 7. Reassignment (Workflow E) preserves ALL prior activities & transfers ownership cleanly
  const activityCountBeforeReassign = mgmtNoteOk.body.data.activities.length;
  const reassignRes = await request(app)
    .patch(`/api/v1/leads/${leadId}/assign`)
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ assignedTo: exec2User._id });
  assert.equal(reassignRes.status, 200);

  // exec1 no longer accesses reassigned lead
  const exec1Denied = await request(app)
    .get(`/api/v1/leads/${leadId}`)
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(exec1Denied.status, 403);

  // exec2 sees full preserved history
  const exec2Read = await request(app)
    .get(`/api/v1/leads/${leadId}`)
    .set('Authorization', `Bearer ${exec2Token}`);
  assert.equal(exec2Read.status, 200);
  assert.ok(exec2Read.body.data.activities.length >= activityCountBeforeReassign);

  // 8. Follow-up & Performance Dashboards + Excel Export RBAC
  const [execDash, superDash] = await Promise.all([
    request(app).get('/api/v1/follow-ups/dashboard').set('Authorization', `Bearer ${exec2Token}`),
    request(app).get('/api/v1/follow-ups/dashboard').set('Authorization', `Bearer ${superAdminToken}`),
  ]);
  assert.equal(execDash.status, 200);
  assert.equal(execDash.body.data.employeeComparison.length, 1);
  assert.equal(superDash.status, 200);
  assert.ok(superDash.body.data.employeeComparison.length >= 2);
  assert.ok(superDash.body.data.summary.totalAssignedLeads >= 1);

  const exportDeny = await request(app)
    .get('/api/v1/follow-ups/report/export')
    .set('Authorization', `Bearer ${exec1Token}`);
  assert.equal(exportDeny.status, 403);

  const exportOk = await request(app)
    .get('/api/v1/follow-ups/report/export')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(exportOk.status, 200);
  const repWb = new ExcelJS.Workbook();
  await repWb.xlsx.load(exportOk.body);
  assert.equal(repWb.worksheets[0].name, 'Employee Performance');
  assert.equal(repWb.worksheets[1].name, 'Follow-ups Schedule');
});
