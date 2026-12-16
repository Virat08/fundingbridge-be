const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.NODE_ENV = 'test';
process.env.STORAGE_PROVIDER = 'local';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_key_for_meta_excel_suite_12345';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_meta_excel_suite_12345';
process.env.DOCUMENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { connectDatabase } = require('../src/config/db');
const { ensureCoreSeeds } = require('../src/services/seedService');
const createApp = require('../src/app');
const User = require('../src/models/User');
const Lead = require('../src/models/Lead');
const { ROLES } = require('../src/config/roles');
const { nextSequenceId } = require('../src/utils/idGenerator');
const excelService = require('../src/services/excelService');

let replSet;
let app;
let superAdminToken;
let execs = [];

test.before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replSet.getUri());
  await ensureCoreSeeds();
  app = createApp();

  const hash = await bcrypt.hash('TestPass@2026', 10);
  await User.create({
    employeeId: await nextSequenceId('employee', 'FB-EMP'),
    fullName: 'Super Admin',
    email: 'super.meta@fundingbridge.co.in',
    mobile: '9800010000',
    passwordHash: hash,
    role: ROLES.SUPER_ADMIN,
  });

  for (let i = 1; i <= 3; i += 1) {
    const u = await User.create({
      employeeId: await nextSequenceId('employee', 'FB-EMP'),
      fullName: `Sales Exec ${i}`,
      email: `exec${i}.meta@fundingbridge.co.in`,
      mobile: `980001000${i}`,
      passwordHash: hash,
      role: ROLES.SALES_EXECUTIVE,
    });
    execs.push(u);
  }

  const loginRes = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'super.meta@fundingbridge.co.in', password: 'TestPass@2026' });
  superAdminToken = loginRes.body.data.accessToken;
});

test.after(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

test('META-01: Download Meta FB/IG template and verify 5-col & 8-col headers', async () => {
  assert.equal(excelService.parseFundingAmountRange('₹25_lakh_–_₹50_lakh'), 5000000);
  assert.equal(excelService.parseFundingAmountRange('₹1_crore_–_₹5_crore'), 50000000);
  assert.equal(excelService.parseFundingAmountRange('₹10_cr+'), 100000000);
  assert.equal(excelService.normalizePlatformSource('fb'), 'Facebook');
  assert.equal(excelService.normalizePlatformSource('ig'), 'Instagram');

  const res = await request(app)
    .get('/api/v1/leads/excel/template?template=meta')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .buffer(true)
    .parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(res.status, 200);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body);
  assert.equal(wb.worksheets.length, 2);
  assert.deepEqual(wb.worksheets[0].getRow(1).values.slice(1, 6), [
    'platform',
    'phone_number',
    'full_name',
    'email',
    'state',
  ]);
  assert.deepEqual(wb.worksheets[1].getRow(1).values.slice(1, 9), [
    'platform',
    'how_much_funding_do_you_require?',
    'what_is_your_company’s_annual_turnover?',
    'full_name',
    'phone_number',
    'email',
    'company_name',
    'state',
  ]);
});

test('META-02: Multi-sheet Meta workbook preview, shifted/headerless rows, and equal distribution across all employees', async () => {
  const wb = new ExcelJS.Workbook();

  // Sheet 1: 5-col Meta leads
  const s1 = wb.addWorksheet('Sheet1');
  s1.addRow(['platform', 'phone_number', 'full_name', 'email', 'state']);
  s1.addRow(['fb', 'p:+919497720839', 'Abdul Rasheed', 'abdul@thibah.in', 'Kerala']);
  s1.addRow(['ig', 'p:+17077060600', 'Biswanath Behera', 'biswanath@test.com', 'Odisha']);

  // Sheet 2: 8-col Meta leads with funding & turnover
  const s2 = wb.addWorksheet('Sheet28');
  s2.addRow([
    'platform',
    'how_much_funding_do_you_require?',
    'what_is_your_company’s_annual_turnover?',
    'full_name',
    'phone_number',
    'email',
    'company_name',
    'state',
  ]);
  s2.addRow([
    'fb',
    '₹25_lakh_–_₹50_lakh',
    '₹50_lakh_–_₹1_crore',
    'Arindam Manna',
    'p:+918145552578',
    'arindam@test.in',
    'Manna Tech',
    'West Bengal',
  ]);
  // Shifted row like Sheet8/Sheet11 + duplicate of s1 row 1
  s2.addRow([
    'ig',
    '₹5–10_lakh',
    'below_₹25_lakh',
    'idea_stage',
    'p:+919841944575',
    'Konar Kannan',
    'konar@test.in',
    'Tamil Nadu',
  ]);
  s2.addRow([
    'fb',
    '₹1_crore_–_₹5_crore',
    '₹1_crore_–_₹5_crore',
    'Abdul Clone',
    'p:+919497720839',
    'abdul@thibah.in',
    'Clone Co',
    'Kerala',
  ]);

  // Sheet 3: Headerless sheet like Sheet17 + invalid/divider rows like Nishant
  const s3 = wb.addWorksheet('Sheet17');
  s3.addRow(['ig', '₹50_lakhs_–_₹2_crore', '₹50_lakhs_–_₹5_crore', 'Ali Khan', 'p:+917760852571', 'ali@khan.in', 'Self-employed', 'Karnataka']);
  s3.addRow(['fb', 'up_to_₹50_lakhs', 'less_than_₹50_lakhs', 'Aashutosh Raj', 'p:7544001023', 'zentrix@test.in', 'Zentrix Agro', 'Bihar']);
  s3.addRow(['Date - 21-11-2026', '', '', '', '', 'Date - 21-11-2026', '', 'notes']);
  s3.addRow(['ig', '', '', 'Invalid Phone Lead', "don't call", 'nophone@test.in', '', 'Andhra Pradesh']);

  // Sheet 4: Empty sheet (should be ignored cleanly)
  wb.addWorksheet('Sheet30');

  const buf = Buffer.from(await wb.xlsx.writeBuffer());

  // Preview
  const prevRes = await request(app)
    .post('/api/v1/leads/excel/preview')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .attach('file', buf, 'meta-leads.xlsx');

  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.body.data.templateType, 'meta');
  assert.equal(prevRes.body.data.summary.sheetCount, 3);
  assert.equal(prevRes.body.data.summary.validCount, 6);
  assert.equal(prevRes.body.data.summary.duplicateCount, 1);
  assert.equal(prevRes.body.data.summary.errorCount, 1);

  // Commit with all_employees distribution (without passing employeeIds) -> 6 leads across 3 execs = 2 each!
  const impRes = await request(app)
    .post('/api/v1/leads/excel/import')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .field('distributionMode', 'all_employees')
    .attach('file', buf, 'meta-leads.xlsx');

  assert.equal(impRes.status, 201);
  assert.equal(impRes.body.data.importedCount, 6);
  assert.equal(impRes.body.data.distributionSummary.length, 3);
  for (const d of impRes.body.data.distributionSummary) {
    assert.equal(d.assignedCount, 2);
  }

  // Check funding amount parsing & source mapping in DB
  const arindam = await Lead.findOne({ email: 'arindam@test.in' }).lean();
  assert.equal(arindam.requiredFundingAmount, 5000000);
  assert.equal(arindam.leadSource, 'Facebook');
  assert.ok(arindam.businessType.includes('Turnover: ₹50 lakh – ₹1 crore'));
  assert.equal(arindam.state, 'West Bengal');

  const konar = await Lead.findOne({ email: 'konar@test.in' }).lean();
  assert.equal(konar.clientName, 'Konar Kannan');
  assert.equal(konar.leadSource, 'Instagram');
  assert.equal(konar.requiredFundingAmount, 1000000);
});
