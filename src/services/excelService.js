const { Readable } = require('stream');
const ExcelJS = require('exceljs');
const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const Service = require('../models/Service');
const User = require('../models/User');
const ImportHistory = require('../models/ImportHistory');
const { AppError } = require('../middleware/errorHandler');
const { nextSequenceId } = require('../utils/idGenerator');
const { normalizeMobile, isValidPhone } = require('./leadService');
const { createNotification } = require('./notificationService');
const { ROLES } = require('../config/roles');
const { formatIST } = require('../utils/dateUtils');

// Exact 11-column structure from "Funding Bridge Leads - Prabhat.pdf"
const EXACT_11_COLUMNS = [
  { header: 'Date', key: 'date', width: 15 },
  { header: 'Client Name', key: 'clientName', width: 26 },
  { header: 'Contact No.', key: 'contactNo', width: 18 },
  { header: 'Email', key: 'email', width: 28 },
  { header: 'Company Name', key: 'companyName', width: 26 },
  { header: 'Address', key: 'address', width: 28 },
  { header: 'Alloted To', key: 'allottedTo', width: 20 },
  { header: 'Status', key: 'status', width: 18 },
  { header: 'Remarks', key: 'remarks', width: 32 },
  { header: 'Remarks II', key: 'remarks2', width: 28 },
  { header: 'Remarks III', key: 'remarks3', width: 28 },
];

// Meta (Facebook / Instagram) Lead Ads 5-column & 8-column templates
const META_5_COLUMNS = [
  { header: 'platform', key: 'platform', width: 12 },
  { header: 'phone_number', key: 'phone_number', width: 20 },
  { header: 'full_name', key: 'full_name', width: 26 },
  { header: 'email', key: 'email', width: 30 },
  { header: 'state', key: 'state', width: 22 },
];

const META_8_COLUMNS = [
  { header: 'platform', key: 'platform', width: 12 },
  { header: 'how_much_funding_do_you_require?', key: 'funding', width: 32 },
  { header: 'what_is_your_company’s_annual_turnover?', key: 'turnover', width: 34 },
  { header: 'full_name', key: 'full_name', width: 26 },
  { header: 'phone_number', key: 'phone_number', width: 20 },
  { header: 'email', key: 'email', width: 30 },
  { header: 'company_name', key: 'company_name', width: 28 },
  { header: 'state', key: 'state', width: 22 },
];

async function generateTemplateBuffer(templateType = '11col') {
  const wb = new ExcelJS.Workbook();

  if (String(templateType).toLowerCase() === 'meta') {
    const wsSimple = wb.addWorksheet('Meta Leads');
    wsSimple.columns = META_5_COLUMNS;
    wsSimple.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    wsSimple.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF142B45' } };
    wsSimple.addRow({
      platform: 'fb',
      phone_number: 'p:+919876543210',
      full_name: 'Rajesh Sharma',
      email: 'rajesh@apexprecision.in',
      state: 'Uttar Pradesh',
    });
    wsSimple.addRow({
      platform: 'ig',
      phone_number: 'p:+919811223344',
      full_name: 'Meera Kapoor',
      email: 'meera@kinetixrobotics.in',
      state: 'Delhi',
    });

    const wsExtended = wb.addWorksheet('Meta Leads (With Funding)');
    wsExtended.columns = META_8_COLUMNS;
    wsExtended.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    wsExtended.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF142B45' } };
    wsExtended.addRow({
      platform: 'fb',
      funding: '₹50_lakh_–_₹1_crore',
      turnover: '₹1_crore_–_₹5_crore',
      full_name: 'Vikram Sethi',
      phone_number: 'p:+919820000001',
      email: 'vikram@gammaexports.in',
      company_name: 'Gamma Exports Pvt Ltd',
      state: 'Maharashtra',
    });

    return wb.xlsx.writeBuffer();
  }

  const ws = wb.addWorksheet('Leads Template');
  ws.columns = EXACT_11_COLUMNS;

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF142B45' } };

  ws.addRow({
    date: '10-Dec-2026',
    clientName: 'Rajesh Sharma',
    contactNo: '+919876543210',
    email: 'rajesh@apexprecision.in',
    companyName: 'Apex Precision Components Pvt Ltd',
    address: 'Plot 14, Industrial Area, Ghaziabad, Uttar Pradesh',
    allottedTo: 'Priya Sharma',
    status: '',
    remarks: '',
    remarks2: '',
    remarks3: '',
  });

  return wb.xlsx.writeBuffer();
}

function isValidEmail(email) {
  if (!email) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function extractCellText(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val.text) return String(val.text).trim();
  if (typeof val === 'object' && val.result !== undefined) return String(val.result).trim();
  return String(val).trim();
}

function parseExcelDate(raw) {
  if (!raw) return new Date();
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) return d;
  return new Date();
}

function formatExcelDateDisplay(date) {
  if (!date) return '';
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
    .format(d)
    .replace(/\s+/g, '-');
}

function normalizePlatformSource(raw = '') {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'Excel Import';
  if (s === 'fb' || s === 'facebook') return 'Facebook';
  if (s === 'ig' || s === 'instagram') return 'Instagram';
  if (s === 'an' || s === 'meta' || s === 'meta ads') return 'Meta Ads';
  return String(raw).trim();
}

function formatMetaLabel(raw = '') {
  return String(raw || '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFundingAmountRange(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return 0;

  // Plain numeric value (e.g. "2000000" or "35,00,000")
  if (!/[a-z₹]/i.test(str)) {
    const plain = Number(str.replace(/[^0-9.]/g, ''));
    return Number.isFinite(plain) ? plain : 0;
  }

  const normalized = str.toLowerCase().replace(/_/g, ' ');
  if (normalized.includes('lakh') || normalized.includes('crore') || /\bcr\b/.test(normalized) || /cr\+/.test(normalized)) {
    const parts = normalized.split(/[–—-]+|\bto\b/).map((p) => p.trim()).filter(Boolean);
    const parsedBounds = [];
    for (const part of parts) {
      const numMatch = part.match(/(\d+(?:\.\d+)?)/);
      if (!numMatch) continue;
      const num = parseFloat(numMatch[1]);
      let mult = 1;
      if (part.includes('crore') || /cr/.test(part)) mult = 10000000;
      else if (part.includes('lakh')) mult = 100000;
      else if (normalized.includes('crore') || /cr/.test(normalized)) mult = 10000000;
      else if (normalized.includes('lakh')) mult = 100000;
      parsedBounds.push(Math.round(num * mult));
    }
    if (parsedBounds.length > 0) {
      return Math.max(...parsedBounds);
    }
  }

  const fallback = Number(str.replace(/[^0-9.]/g, ''));
  return Number.isFinite(fallback) ? fallback : 0;
}

function looksLikePhoneToken(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (/^p:/i.test(s)) return true;
  if (/^don'?t\s*call$/i.test(s)) return true;
  const digits = s.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 && !/[a-z]{3,}/i.test(s);
}

function looksLikeRangeOrStageToken(raw = '') {
  const s = String(raw || '').toLowerCase().replace(/_/g, ' ').trim();
  if (!s) return false;
  return (
    s.includes('₹') ||
    s.includes('lakh') ||
    s.includes('crore') ||
    /\bcr\b/.test(s) ||
    ['idea stage', 'revenue generating', 'scaling business', 'registered but not operational'].includes(s)
  );
}

function looksLikePlatformToken(raw = '') {
  const s = String(raw || '').trim().toLowerCase();
  return ['fb', 'ig', 'an', 'facebook', 'instagram', 'meta', 'meta ads'].includes(s);
}

function buildColIndexMap(headerRow) {
  const colIndexMap = {};
  headerRow.eachCell((cell, colNumber) => {
    const raw = extractCellText(cell.value).toLowerCase().replace(/\*/g, '').replace(/_/g, ' ').trim();
    if (raw === 'date' || raw === 'lead date') colIndexMap.date = colNumber;
    else if (raw === 'client name' || raw === 'full name' || raw.includes('contact person')) colIndexMap.clientName = colNumber;
    else if (raw === 'business name') colIndexMap.businessName = colNumber;
    else if (
      raw === 'contact no.' ||
      raw === 'contact no' ||
      raw === 'mobile' ||
      raw.includes('mobile number') ||
      raw.includes('phone')
    ) {
      colIndexMap.contactNo = colNumber;
    } else if (raw.includes('alternate')) colIndexMap.alternateMobile = colNumber;
    else if (raw.includes('email')) colIndexMap.email = colNumber;
    else if (raw === 'company name' || raw === 'company') colIndexMap.companyName = colNumber;
    else if (raw === 'address' || raw.includes('location')) colIndexMap.address = colNumber;
    else if (raw === 'city') colIndexMap.city = colNumber;
    else if (raw === 'state') colIndexMap.state = colNumber;
    else if (raw.includes('alloted') || raw.includes('allotted') || raw.includes('assigned')) colIndexMap.allottedTo = colNumber;
    else if (raw === 'status') colIndexMap.status = colNumber;
    else if (raw === 'remarks iii' || raw === 'remarks 3' || raw === 'remarks3') colIndexMap.remarks3 = colNumber;
    else if (raw === 'remarks ii' || raw === 'remarks 2' || raw === 'remarks2') colIndexMap.remarks2 = colNumber;
    else if (raw === 'remarks' || raw.includes('note')) colIndexMap.remarks = colNumber;
    else if (raw.includes('turnover')) colIndexMap.annualTurnover = colNumber;
    else if (raw.includes('funding')) colIndexMap.requiredFundingAmount = colNumber;
    else if (raw.includes('service')) colIndexMap.interestedServiceName = colNumber;
    else if (raw === 'platform' || raw.includes('source')) colIndexMap.leadSource = colNumber;
    else if (raw.includes('priority')) colIndexMap.priority = colNumber;
  });
  return colIndexMap;
}

function getRowValuesArray(row) {
  const maxCol = Math.max(row.cellCount || 0, 12);
  const vals = [];
  for (let c = 1; c <= maxCol; c += 1) {
    vals.push(extractCellText(row.getCell(c).value));
  }
  while (vals.length > 0 && !vals[vals.length - 1]) {
    vals.pop();
  }
  return vals;
}

function isDividerRow(vals) {
  if (!vals.length) return true;
  const first = String(vals[0] || '').trim();
  if (/^date\s*[-:]/i.test(first) && !vals.some((v) => looksLikePhoneToken(v) || v.includes('@'))) {
    return true;
  }
  return false;
}

function parseMetaDynamicRow(vals) {
  const phoneIdx = vals.findIndex((v) => looksLikePhoneToken(v));
  const emailIdx = vals.findIndex((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || v.includes('@'));
  const platformVal = looksLikePlatformToken(vals[0]) ? vals[0] : '';

  let rawContactNo = phoneIdx >= 0 ? vals[phoneIdx] : '';
  let clientName = '';
  let email = emailIdx >= 0 ? vals[emailIdx].toLowerCase() : '';
  let companyName = '';
  let state = '';
  let fundingRaw = '';
  let turnoverRaw = '';
  let stageRaw = '';
  let status = '';
  let remarks = '';

  const rangeCells = [];
  for (let i = 0; i < vals.length; i += 1) {
    if (i === phoneIdx || i === emailIdx) continue;
    if (i === 0 && platformVal) continue;
    if (looksLikeRangeOrStageToken(vals[i])) {
      rangeCells.push({ idx: i, val: vals[i] });
    }
  }

  if (rangeCells.length >= 1) fundingRaw = rangeCells[0].val;
  if (rangeCells.length >= 2) turnoverRaw = rangeCells[1].val;
  if (rangeCells.length >= 3) stageRaw = rangeCells[2].val;

  if (phoneIdx >= 0) {
    // Pattern A (Sheet17 / Sheet28 style): platform, [funding, turnover, stage], full_name, phone, email, [company], state
    // Pattern B (Sheet8/11 shifted): platform, funding, turnover, stage, phone, full_name, email, state
    // Pattern C (Sheet1 / Nishant): platform, phone, full_name, email, state, [status, remarks...]
    const beforePhoneNameCandidates = [];
    for (let i = platformVal ? 1 : 0; i < phoneIdx; i += 1) {
      if (vals[i] && !looksLikeRangeOrStageToken(vals[i])) {
        beforePhoneNameCandidates.push(vals[i]);
      }
    }

    const afterPhone = [];
    for (let i = phoneIdx + 1; i < vals.length; i += 1) {
      if (i === emailIdx) continue;
      if (vals[i]) afterPhone.push({ idx: i, val: vals[i] });
    }

    if (beforePhoneNameCandidates.length > 0 && emailIdx > phoneIdx) {
      // Name sits before phone (Sheet17/28 or Nishant row 113)
      clientName = beforePhoneNameCandidates[beforePhoneNameCandidates.length - 1];
      const postEmail = afterPhone.filter((x) => x.idx > emailIdx).map((x) => x.val);
      if (postEmail.length === 1) {
        state = postEmail[0];
      } else if (postEmail.length >= 2) {
        companyName = postEmail[0];
        state = postEmail[1];
        if (postEmail[2]) status = postEmail[2];
        if (postEmail[3]) remarks = postEmail.slice(3).join(' · ');
      }
    } else {
      // Name sits after phone (Sheet1, Sheet8 shifted, Sheet11 shifted, Nishant)
      const betweenPhoneAndEmail = afterPhone.filter((x) => (emailIdx > phoneIdx ? x.idx < emailIdx : true));
      if (betweenPhoneAndEmail.length > 0) {
        clientName = betweenPhoneAndEmail[0].val;
      }
      const postEmail = afterPhone.filter((x) => (emailIdx > phoneIdx ? x.idx > emailIdx : x.idx > phoneIdx + 1)).map((x) => x.val);
      if (postEmail.length >= 1) state = postEmail[0];
      if (postEmail.length >= 2) status = postEmail[1];
      if (postEmail.length >= 3) remarks = postEmail.slice(2).join(' · ');
    }
  } else if (emailIdx >= 0) {
    // Fallback when phone number is missing/invalid (e.g. "don't call")
    clientName = vals[emailIdx - 1] || vals[1] || '';
    state = vals[emailIdx + 1] || '';
    rawContactNo = vals[1] || '';
  }

  return {
    leadSource: normalizePlatformSource(platformVal),
    rawContactNo,
    clientName,
    email,
    companyName,
    state,
    fundingRaw,
    turnoverRaw,
    stageRaw,
    sheetStatus: status,
    sheetRemarks: remarks,
  };
}

async function loadWorkbookFromBuffer(buffer, fileName = '') {
  const wb = new ExcelJS.Workbook();
  if (String(fileName).toLowerCase().endsWith('.csv')) {
    await wb.csv.read(Readable.from(buffer));
  } else {
    await wb.xlsx.load(buffer);
  }
  return wb;
}

async function parseAndValidateExcel(buffer, options = {}) {
  const wb = await loadWorkbookFromBuffer(buffer, options.fileName);
  const nonEmptySheets = wb.worksheets.filter((ws) => ws && ws.actualRowCount > 0);
  if (nonEmptySheets.length === 0) {
    throw new AppError('Excel workbook contains no lead data rows', 400, 'EMPTY_WORKBOOK');
  }

  const sheetScope = options.sheetScope || 'all';
  const targetSheets = sheetScope === 'first' ? [nonEmptySheets[0]] : nonEmptySheets;

  const [existingLeads, services, employees] = await Promise.all([
    Lead.find({ isDeleted: false }).select('mobile email leadId').lean(),
    Service.find({ isActive: true }).select('_id name').lean(),
    User.find({ status: 'active' }).select('_id fullName employeeId email').lean(),
  ]);

  const existingMobileSet = new Set(existingLeads.map((l) => normalizeMobile(l.mobile)).filter(Boolean));
  const existingEmailSet = new Set(existingLeads.map((l) => l.email).filter(Boolean));
  const serviceMap = new Map(services.map((s) => [s.name.toLowerCase(), s]));
  const empByName = new Map();
  employees.forEach((u) => {
    empByName.set(u.fullName.toLowerCase(), u);
    if (u.employeeId) empByName.set(u.employeeId.toLowerCase(), u);
    const first = u.fullName.split(/\s+/)[0]?.toLowerCase();
    if (first && !empByName.has(first)) empByName.set(first, u);
  });

  const seenMobilesInFile = new Set();
  const seenEmailsInFile = new Set();

  const rows = [];
  const validRows = [];
  const invalidRows = [];
  const duplicateRows = [];
  const sheetSummaries = [];
  let detectedTemplate = '11col';

  const importHistoricalStatusRemarks = Boolean(options.importHistoricalStatusRemarks);

  for (const ws of targetSheets) {
    const headerRow = ws.getRow(1);
    const colIndexMap = buildColIndexMap(headerRow);
    const hasStandardHeaders = Boolean((colIndexMap.clientName || colIndexMap.businessName) && colIndexMap.contactNo);
    const row1Vals = getRowValuesArray(headerRow);
    const isHeaderlessMeta =
      !hasStandardHeaders &&
      (row1Vals.some((v) => looksLikePhoneToken(v)) || looksLikePlatformToken(row1Vals[0]));

    if (!hasStandardHeaders && !isHeaderlessMeta) {
      if (targetSheets.length === 1) {
        if (!colIndexMap.clientName && !colIndexMap.businessName) {
          throw new AppError(
            'Missing required columns. Expected 11-column template (Date, Client Name, Contact No., ...) or Meta template (platform, phone_number, full_name, email, state)',
            400,
            'INVALID_TEMPLATE_HEADERS'
          );
        }
        throw new AppError('Missing required Contact No. / phone_number column header', 400, 'INVALID_TEMPLATE_HEADERS');
      }
      continue;
    }

    const isMetaHeaderSheet = Boolean(colIndexMap.leadSource || colIndexMap.annualTurnover || isHeaderlessMeta);
    if (isMetaHeaderSheet) detectedTemplate = 'meta';

    let sheetRowCount = 0;

    ws.eachRow((row, rowNumber) => {
      if (!isHeaderlessMeta && rowNumber === 1) return;

      const rowVals = getRowValuesArray(row);
      if (rowVals.length === 0 || isDividerRow(rowVals)) return;

      let rawDate = '';
      let clientName = '';
      let businessName = '';
      let rawContactNo = '';
      let alternateMobile = '';
      let email = '';
      let companyName = '';
      let city = '';
      let state = '';
      let address = '';
      let allottedToRaw = '';
      let sheetStatus = '';
      let sheetRemarks = '';
      let sheetRemarks2 = '';
      let sheetRemarks3 = '';
      let amountRaw = '0';
      let turnoverRaw = '';
      let stageRaw = '';
      let interestedServiceName = '';
      let leadSource = 'Excel Import';
      let rawPriority = 'Medium';

      const mappedPhoneVal = colIndexMap.contactNo ? extractCellText(row.getCell(colIndexMap.contactNo).value) : '';
      const mappedEmailVal = colIndexMap.email ? extractCellText(row.getCell(colIndexMap.email).value) : '';
      const mappedNameVal = colIndexMap.clientName ? extractCellText(row.getCell(colIndexMap.clientName).value) : '';
      const shiftedPhone =
        mappedPhoneVal && !looksLikePhoneToken(mappedPhoneVal) && rowVals.some((v) => looksLikePhoneToken(v));
      const shiftedEmail =
        colIndexMap.email && mappedEmailVal && !mappedEmailVal.includes('@') && rowVals.some((v) => v.includes('@'));
      const stageInNameCol = colIndexMap.clientName && looksLikeRangeOrStageToken(mappedNameVal);
      const useDynamicMeta = isHeaderlessMeta || (isMetaHeaderSheet && (shiftedPhone || shiftedEmail || stageInNameCol));

      if (useDynamicMeta) {
        detectedTemplate = 'meta';
        const parsedMeta = parseMetaDynamicRow(rowVals);
        clientName = parsedMeta.clientName;
        rawContactNo = parsedMeta.rawContactNo;
        email = parsedMeta.email;
        companyName = parsedMeta.companyName;
        state = parsedMeta.state;
        address = state;
        businessName = companyName || clientName;
        amountRaw = parsedMeta.fundingRaw || '0';
        turnoverRaw = parsedMeta.turnoverRaw;
        stageRaw = parsedMeta.stageRaw;
        leadSource = parsedMeta.leadSource;
        sheetStatus = parsedMeta.sheetStatus;
        sheetRemarks = parsedMeta.sheetRemarks;
      } else {
        rawDate = colIndexMap.date ? extractCellText(row.getCell(colIndexMap.date).value) : '';
        clientName = colIndexMap.clientName
          ? extractCellText(row.getCell(colIndexMap.clientName).value)
          : extractCellText(row.getCell(colIndexMap.businessName).value);
        companyName = colIndexMap.companyName ? extractCellText(row.getCell(colIndexMap.companyName).value) : '';
        businessName =
          (colIndexMap.businessName ? extractCellText(row.getCell(colIndexMap.businessName).value) : '') ||
          companyName ||
          clientName;
        rawContactNo = mappedPhoneVal;
        alternateMobile = colIndexMap.alternateMobile
          ? normalizeMobile(extractCellText(row.getCell(colIndexMap.alternateMobile).value))
          : '';
        email = colIndexMap.email ? extractCellText(row.getCell(colIndexMap.email).value).toLowerCase() : '';
        city = colIndexMap.city ? extractCellText(row.getCell(colIndexMap.city).value) : '';
        state = colIndexMap.state ? extractCellText(row.getCell(colIndexMap.state).value) : '';
        address =
          (colIndexMap.address ? extractCellText(row.getCell(colIndexMap.address).value) : '') ||
          [city, state].filter(Boolean).join(', ');
        allottedToRaw = colIndexMap.allottedTo ? extractCellText(row.getCell(colIndexMap.allottedTo).value) : '';

        sheetStatus = colIndexMap.status ? extractCellText(row.getCell(colIndexMap.status).value) : '';
        sheetRemarks = colIndexMap.remarks ? extractCellText(row.getCell(colIndexMap.remarks).value) : '';
        sheetRemarks2 = colIndexMap.remarks2 ? extractCellText(row.getCell(colIndexMap.remarks2).value) : '';
        sheetRemarks3 = colIndexMap.remarks3 ? extractCellText(row.getCell(colIndexMap.remarks3).value) : '';

        amountRaw = colIndexMap.requiredFundingAmount
          ? extractCellText(row.getCell(colIndexMap.requiredFundingAmount).value)
          : '0';
        turnoverRaw = colIndexMap.annualTurnover
          ? extractCellText(row.getCell(colIndexMap.annualTurnover).value)
          : '';
        interestedServiceName = colIndexMap.interestedServiceName
          ? extractCellText(row.getCell(colIndexMap.interestedServiceName).value)
          : '';
        leadSource = colIndexMap.leadSource
          ? normalizePlatformSource(extractCellText(row.getCell(colIndexMap.leadSource).value))
          : 'Excel Import';
        rawPriority = colIndexMap.priority ? extractCellText(row.getCell(colIndexMap.priority).value) : 'Medium';
      }

      if (!clientName && !rawContactNo && !email && !companyName) {
        return;
      }

      const mobile = normalizeMobile(rawContactNo);
      const matchedEmp = allottedToRaw ? empByName.get(allottedToRaw.toLowerCase()) : null;

      // By default new uploaded leads keep Status and Remarks blank unless historical import is enabled
      const status = importHistoricalStatusRemarks ? sheetStatus : '';
      const remarks = importHistoricalStatusRemarks ? sheetRemarks : '';
      const remarks2 = importHistoricalStatusRemarks ? sheetRemarks2 : '';
      const remarks3 = importHistoricalStatusRemarks ? sheetRemarks3 : '';

      const requiredFundingAmount = parseFundingAmountRange(amountRaw);
      const fundingLabel = looksLikeRangeOrStageToken(amountRaw) ? formatMetaLabel(amountRaw) : '';
      const turnoverLabel = turnoverRaw ? formatMetaLabel(turnoverRaw) : '';
      const stageLabel = stageRaw ? formatMetaLabel(stageRaw) : '';
      const businessType = [
        turnoverLabel ? `Turnover: ${turnoverLabel}` : '',
        stageLabel ? `Stage: ${stageLabel}` : '',
        fundingLabel ? `Funding Req: ${fundingLabel}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const priority = ['Low', 'Medium', 'High', 'Urgent'].includes(rawPriority) ? rawPriority : 'Medium';

      const errors = [];
      if (!clientName) errors.push('Missing Client Name');
      if (!mobile || !isValidPhone(rawContactNo)) errors.push('Invalid Contact No.');
      if (email && !isValidEmail(email)) errors.push('Invalid Email address');

      const isDupDb = (mobile && existingMobileSet.has(mobile)) || (email && existingEmailSet.has(email));
      const isDupFile = (mobile && seenMobilesInFile.has(mobile)) || (email && seenEmailsInFile.has(email));

      if (mobile) seenMobilesInFile.add(mobile);
      if (email) seenEmailsInFile.add(email);

      const matchedService = interestedServiceName ? serviceMap.get(interestedServiceName.toLowerCase()) : null;

      const record = {
        sheetName: ws.name,
        rowNumber,
        leadCreationDate: parseExcelDate(rawDate),
        dateLabel: rawDate || formatExcelDateDisplay(new Date()),
        clientName,
        businessName: businessName || clientName,
        contactPerson: clientName,
        businessType,
        mobile,
        contactNo: mobile,
        alternateMobile,
        email,
        companyName,
        address,
        city,
        state,
        allottedToName: allottedToRaw,
        matchedEmployeeId: matchedEmp ? matchedEmp._id : null,
        status,
        remarks,
        remarks2,
        remarks3,
        requiredFundingAmount,
        fundingLabel,
        turnoverLabel,
        interestedService: matchedService ? matchedService._id : null,
        interestedServiceName: matchedService ? matchedService.name : interestedServiceName,
        leadSource,
        priority,
        rowState: 'valid',
        errors,
      };

      if (errors.length > 0) {
        record.rowState = 'error';
        invalidRows.push(record);
      } else if (isDupDb || isDupFile) {
        record.rowState = 'duplicate';
        record.errors.push(isDupDb ? 'Already exists in CRM database' : 'Duplicate within Excel file');
        duplicateRows.push(record);
      } else {
        validRows.push(record);
      }

      rows.push(record);
      sheetRowCount += 1;
    });

    if (sheetRowCount > 0) {
      sheetSummaries.push({ name: ws.name, rowCount: sheetRowCount });
    }
  }

  return {
    templateType: detectedTemplate,
    sheets: sheetSummaries,
    summary: {
      totalRows: rows.length,
      validCount: validRows.length,
      duplicateCount: duplicateRows.length,
      errorCount: invalidRows.length,
      sheetCount: sheetSummaries.length,
    },
    rows,
    validRows,
    duplicateRows,
    invalidRows,
  };
}

async function resolveDistributionAssignees(distributionMode, employeeIds = []) {
  if (['unassigned', 'from_sheet'].includes(distributionMode)) {
    return [];
  }

  const validIds = Array.isArray(employeeIds)
    ? employeeIds.filter((id) => mongoose.isValidObjectId(id))
    : [];

  if (validIds.length > 0 && distributionMode !== 'all_employees') {
    return User.find({ _id: { $in: validIds }, status: 'active' })
      .select('_id fullName email role')
      .sort({ fullName: 1 })
      .lean();
  }

  // When all_employees is chosen OR equal_distribution is requested without an explicit subset,
  // automatically distribute across all active Sales Executives (falling back to sales managers/admins if none).
  if (distributionMode === 'all_employees' || distributionMode === 'equal_distribution') {
    const execs = await User.find({ role: ROLES.SALES_EXECUTIVE, status: 'active' })
      .select('_id fullName email role')
      .sort({ fullName: 1 })
      .lean();
    if (execs.length > 0) return execs;

    return User.find({
      role: { $in: [ROLES.SALES_MANAGER, ROLES.ADMIN] },
      status: 'active',
    })
      .select('_id fullName email role')
      .sort({ fullName: 1 })
      .lean();
  }

  return [];
}

async function commitExcelImport({
  buffer,
  fileName,
  distributionMode = 'equal_distribution',
  employeeIds = [],
  skipDuplicates = true,
  importHistoricalStatusRemarks = false,
  sheetScope = 'all',
  user,
}) {
  const parsed = await parseAndValidateExcel(buffer, {
    fileName,
    importHistoricalStatusRemarks,
    sheetScope,
  });
  const toImport = skipDuplicates ? parsed.validRows : [...parsed.validRows, ...parsed.duplicateRows];

  const assignees = await resolveDistributionAssignees(distributionMode, employeeIds);
  const storedDistMode = distributionMode === 'all_employees' ? 'equal_distribution' : distributionMode;

  const batchCode = await nextSequenceId('import', 'FB-IMP');
  const history = await ImportHistory.create({
    batchCode,
    fileName: fileName || 'leads-import.xlsx',
    uploadedBy: user._id,
    totalRows: parsed.summary.totalRows,
    importedCount: 0,
    duplicateCount: parsed.summary.duplicateCount,
    errorCount: parsed.summary.errorCount,
    distributionMode: storedDistMode === 'from_sheet' ? 'single' : storedDistMode,
    assignedEmployees: assignees.map((a) => a._id),
    rowErrors: [...parsed.invalidRows, ...parsed.duplicateRows].map((r) => ({
      rowNumber: r.rowNumber,
      reason: r.errors.join('; '),
      mobile: r.mobile,
      email: r.email,
    })),
  });

  const createdLeads = [];
  const assigneeCounts = new Map(assignees.map((a) => [String(a._id), 0]));

  for (let i = 0; i < toImport.length; i += 1) {
    const row = toImport[i];
    let assignedId = row.matchedEmployeeId || null;
    let allottedToName = row.allottedToName || '';

    if (distributionMode === 'single' && assignees.length > 0) {
      assignedId = assignees[0]._id;
      allottedToName = assignees[0].fullName;
    } else if (
      ['equal_distribution', 'all_employees'].includes(distributionMode) &&
      assignees.length > 0
    ) {
      const pick = assignees[i % assignees.length];
      assignedId = pick._id;
      allottedToName = pick.fullName;
    } else if (distributionMode === 'unassigned') {
      assignedId = null;
      allottedToName = '';
    }

    const importNow = new Date();
    const leadId = await nextSequenceId('lead', 'FB-LD');
    const lead = await Lead.create({
      leadId,
      leadCreationDate: row.leadCreationDate || importNow,
      clientName: row.clientName,
      businessName: row.businessName || row.clientName,
      contactPerson: row.contactPerson || row.clientName,
      businessType: row.businessType || '',
      mobile: row.mobile,
      alternateMobile: row.alternateMobile,
      email: row.email,
      companyName: row.companyName,
      address: row.address,
      city: row.city,
      state: row.state,
      requiredFundingAmount: row.requiredFundingAmount,
      interestedService: row.interestedService,
      interestedServiceName: row.interestedServiceName,
      leadSource: row.leadSource || 'Excel Import',
      priority: row.priority,
      assignedTo: assignedId,
      allottedToName,
      assignedAt: assignedId ? importNow : null,
      lastActivityAt: importNow,
      activityCount: 1,
      status: row.status || '',
      remarks: row.remarks || '',
      remarks2: row.remarks2 || '',
      remarks3: row.remarks3 || '',
      importBatchId: history._id,
      createdBy: user._id,
    });

    await LeadActivity.create({
      lead: lead._id,
      leadCode: lead.leadId,
      clientName: lead.clientName || lead.businessName,
      actionType: 'imported',
      activityType: 'Other',
      description: `Imported via Excel batch ${batchCode}${row.sheetName ? ` (${row.sheetName})` : ''}${
        allottedToName ? ` · Allotted to ${allottedToName}` : ''
      }`,
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      previousStatus: '',
      updatedStatus: lead.status || '',
      remarksEntered: lead.remarks || '',
      performedBy: user._id,
    });

    if (assignedId) {
      assigneeCounts.set(String(assignedId), (assigneeCounts.get(String(assignedId)) || 0) + 1);
    }

    createdLeads.push(lead);
  }

  history.importedCount = createdLeads.length;
  await history.save();

  for (const emp of assignees) {
    const count = assigneeCounts.get(String(emp._id)) || 0;
    if (count > 0) {
      await createNotification({
        recipient: emp._id,
        recipientEmail: emp.email,
        type: 'lead_assigned',
        title: `${count} Leads Allotted via Bulk Import`,
        message: `${count} new leads from Excel batch ${batchCode} have been allotted to you.`,
        entityType: 'ImportHistory',
        entityId: history._id,
        actionUrl: '/leads',
        actor: user._id,
      });
    }
  }

  return {
    history,
    templateType: parsed.templateType,
    sheets: parsed.sheets,
    importedCount: createdLeads.length,
    duplicateCount: parsed.summary.duplicateCount,
    errorCount: parsed.summary.errorCount,
    distributionSummary: assignees.map((a) => ({
      employeeId: a._id,
      fullName: a.fullName,
      assignedCount: assigneeCounts.get(String(a._id)) || 0,
    })),
  };
}

async function exportLeadsExcel(filterQuery, user) {
  if (user.role === ROLES.SALES_EXECUTIVE) {
    throw new AppError('Sales Executives are not allowed to export the leads database', 403, 'EXPORT_FORBIDDEN');
  }

  const leads = await Lead.find({ ...filterQuery, isDeleted: false })
    .populate('assignedTo', 'fullName employeeId')
    .sort({ leadCreationDate: -1, createdAt: -1 })
    .lean();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('FundingBridge Leads');
  ws.columns = EXACT_11_COLUMNS;

  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF142B45' } };

  for (const l of leads) {
    ws.addRow({
      date: formatExcelDateDisplay(l.leadCreationDate || l.createdAt) || formatIST(l.createdAt, false),
      clientName: l.clientName || l.contactPerson || l.businessName || '',
      contactNo: l.mobile || '',
      email: l.email || '',
      companyName: l.companyName || '',
      address: l.address || [l.city, l.state].filter(Boolean).join(', ') || '',
      allottedTo: l.assignedTo ? l.assignedTo.fullName : l.allottedToName || 'Unassigned',
      status: l.status || '',
      remarks: l.remarks || '',
      remarks2: l.remarks2 || '',
      remarks3: l.remarks3 || '',
    });
  }

  return wb.xlsx.writeBuffer();
}

module.exports = {
  EXACT_11_COLUMNS,
  META_5_COLUMNS,
  META_8_COLUMNS,
  generateTemplateBuffer,
  parseAndValidateExcel,
  commitExcelImport,
  exportLeadsExcel,
  parseFundingAmountRange,
  normalizePlatformSource,
};
