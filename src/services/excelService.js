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

async function generateTemplateBuffer() {
  const wb = new ExcelJS.Workbook();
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

async function parseAndValidateExcel(buffer, options = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) {
    throw new AppError('Excel workbook contains no worksheets', 400, 'EMPTY_WORKBOOK');
  }

  const headerRow = ws.getRow(1);
  const colIndexMap = {};
  headerRow.eachCell((cell, colNumber) => {
    const raw = extractCellText(cell.value).toLowerCase().replace(/\*/g, '').trim();
    if (raw === 'date' || raw === 'lead date') colIndexMap.date = colNumber;
    else if (raw === 'client name' || raw.includes('contact person')) colIndexMap.clientName = colNumber;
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
    else if (raw.includes('funding')) colIndexMap.requiredFundingAmount = colNumber;
    else if (raw.includes('service')) colIndexMap.interestedServiceName = colNumber;
    else if (raw.includes('source')) colIndexMap.leadSource = colNumber;
    else if (raw.includes('priority')) colIndexMap.priority = colNumber;
  });

  if (!colIndexMap.clientName && !colIndexMap.businessName) {
    throw new AppError(
      'Missing required columns. Reference template expects: Date, Client Name, Contact No., Email, Company Name, Address, Alloted To, Status, Remarks, Remarks II, Remarks III',
      400,
      'INVALID_TEMPLATE_HEADERS'
    );
  }
  if (!colIndexMap.contactNo) {
    throw new AppError('Missing required Contact No. column header', 400, 'INVALID_TEMPLATE_HEADERS');
  }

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

  const importHistoricalStatusRemarks = Boolean(options.importHistoricalStatusRemarks);

  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const rawDate = colIndexMap.date ? extractCellText(row.getCell(colIndexMap.date).value) : '';
    const clientName = colIndexMap.clientName
      ? extractCellText(row.getCell(colIndexMap.clientName).value)
      : extractCellText(row.getCell(colIndexMap.businessName).value);
    const businessName =
      (colIndexMap.businessName ? extractCellText(row.getCell(colIndexMap.businessName).value) : '') ||
      (colIndexMap.companyName ? extractCellText(row.getCell(colIndexMap.companyName).value) : '') ||
      clientName;
    const rawContactNo = extractCellText(row.getCell(colIndexMap.contactNo).value);
    const mobile = normalizeMobile(rawContactNo);
    const alternateMobile = colIndexMap.alternateMobile
      ? normalizeMobile(extractCellText(row.getCell(colIndexMap.alternateMobile).value))
      : '';
    const email = colIndexMap.email ? extractCellText(row.getCell(colIndexMap.email).value).toLowerCase() : '';
    const companyName = colIndexMap.companyName ? extractCellText(row.getCell(colIndexMap.companyName).value) : '';
    const city = colIndexMap.city ? extractCellText(row.getCell(colIndexMap.city).value) : '';
    const state = colIndexMap.state ? extractCellText(row.getCell(colIndexMap.state).value) : '';
    const address =
      (colIndexMap.address ? extractCellText(row.getCell(colIndexMap.address).value) : '') ||
      [city, state].filter(Boolean).join(', ');
    const allottedToRaw = colIndexMap.allottedTo ? extractCellText(row.getCell(colIndexMap.allottedTo).value) : '';
    const matchedEmp = allottedToRaw ? empByName.get(allottedToRaw.toLowerCase()) : null;

    const sheetStatus = colIndexMap.status ? extractCellText(row.getCell(colIndexMap.status).value) : '';
    const sheetRemarks = colIndexMap.remarks ? extractCellText(row.getCell(colIndexMap.remarks).value) : '';
    const sheetRemarks2 = colIndexMap.remarks2 ? extractCellText(row.getCell(colIndexMap.remarks2).value) : '';
    const sheetRemarks3 = colIndexMap.remarks3 ? extractCellText(row.getCell(colIndexMap.remarks3).value) : '';

    // By default new uploaded leads keep Status and Remarks blank unless historical import is enabled
    const status = importHistoricalStatusRemarks ? sheetStatus : '';
    const remarks = importHistoricalStatusRemarks ? sheetRemarks : '';
    const remarks2 = importHistoricalStatusRemarks ? sheetRemarks2 : '';
    const remarks3 = importHistoricalStatusRemarks ? sheetRemarks3 : '';

    const amountRaw = colIndexMap.requiredFundingAmount
      ? extractCellText(row.getCell(colIndexMap.requiredFundingAmount).value)
      : '0';
    const requiredFundingAmount = Number(String(amountRaw).replace(/[^0-9.]/g, '')) || 0;
    const interestedServiceName = colIndexMap.interestedServiceName
      ? extractCellText(row.getCell(colIndexMap.interestedServiceName).value)
      : '';
    const leadSource = colIndexMap.leadSource
      ? extractCellText(row.getCell(colIndexMap.leadSource).value) || 'Excel Import'
      : 'Excel Import';
    const rawPriority = colIndexMap.priority ? extractCellText(row.getCell(colIndexMap.priority).value) : 'Medium';
    const priority = ['Low', 'Medium', 'High', 'Urgent'].includes(rawPriority) ? rawPriority : 'Medium';

    if (!clientName && !rawContactNo && !email && !companyName) {
      return;
    }

    const errors = [];
    if (!clientName) errors.push('Missing Client Name');
    if (!mobile || !isValidPhone(rawContactNo)) errors.push('Invalid Contact No.');
    if (email && !isValidEmail(email)) errors.push('Invalid Email address');

    const isDupDb =
      (mobile && existingMobileSet.has(mobile)) || (email && existingEmailSet.has(email));
    const isDupFile =
      (mobile && seenMobilesInFile.has(mobile)) || (email && seenEmailsInFile.has(email));

    if (mobile) seenMobilesInFile.add(mobile);
    if (email) seenEmailsInFile.add(email);

    const matchedService = interestedServiceName ? serviceMap.get(interestedServiceName.toLowerCase()) : null;

    const record = {
      rowNumber,
      leadCreationDate: parseExcelDate(rawDate),
      dateLabel: rawDate || formatExcelDateDisplay(new Date()),
      clientName,
      businessName,
      contactPerson: clientName,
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
  });

  return {
    summary: {
      totalRows: rows.length,
      validCount: validRows.length,
      duplicateCount: duplicateRows.length,
      errorCount: invalidRows.length,
    },
    rows,
    validRows,
    duplicateRows,
    invalidRows,
  };
}

async function commitExcelImport({
  buffer,
  fileName,
  distributionMode = 'unassigned',
  employeeIds = [],
  skipDuplicates = true,
  importHistoricalStatusRemarks = false,
  user,
}) {
  const parsed = await parseAndValidateExcel(buffer, { importHistoricalStatusRemarks });
  const toImport = skipDuplicates ? parsed.validRows : [...parsed.validRows, ...parsed.duplicateRows];

  let assignees = [];
  if (!['unassigned', 'from_sheet'].includes(distributionMode) && employeeIds.length > 0) {
    assignees = await User.find({
      _id: { $in: employeeIds.filter((id) => mongoose.isValidObjectId(id)) },
      status: 'active',
    })
      .select('_id fullName email')
      .lean();
  }

  const batchCode = await nextSequenceId('import', 'FB-IMP');
  const history = await ImportHistory.create({
    batchCode,
    fileName: fileName || 'leads-import.xlsx',
    uploadedBy: user._id,
    totalRows: parsed.summary.totalRows,
    importedCount: 0,
    duplicateCount: parsed.summary.duplicateCount,
    errorCount: parsed.summary.errorCount,
    distributionMode: distributionMode === 'from_sheet' ? 'single' : distributionMode,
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
    } else if (distributionMode === 'equal_distribution' && assignees.length > 0) {
      const pick = assignees[i % assignees.length];
      assignedId = pick._id;
      allottedToName = pick.fullName;
    } else if (distributionMode === 'unassigned') {
      assignedId = null;
    }

    const importNow = new Date();
    const leadId = await nextSequenceId('lead', 'FB-LD');
    const lead = await Lead.create({
      leadId,
      leadCreationDate: row.leadCreationDate || importNow,
      clientName: row.clientName,
      businessName: row.businessName || row.clientName,
      contactPerson: row.contactPerson || row.clientName,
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
      description: `Imported via Excel batch ${batchCode}${allottedToName ? ` · Allotted to ${allottedToName}` : ''}`,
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
  generateTemplateBuffer,
  parseAndValidateExcel,
  commitExcelImport,
  exportLeadsExcel,
};
