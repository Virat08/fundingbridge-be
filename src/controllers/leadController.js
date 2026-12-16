const asyncHandler = require('../utils/asyncHandler');
const leadService = require('../services/leadService');
const excelService = require('../services/excelService');
const ImportHistory = require('../models/ImportHistory');
const { buildOwnershipScope } = require('../middleware/rbac');
const { logAudit } = require('../middleware/audit');
const { AppError } = require('../middleware/errorHandler');
const { ROLES } = require('../config/roles');
const { getISTDayBounds } = require('../utils/dateUtils');

exports.list = asyncHandler(async (req, res) => {
  const data = await leadService.listLeads(req.query, req.user);
  res.json({ success: true, data });
});

exports.getStatuses = asyncHandler(async (_req, res) => {
  const configs = await leadService.getConfiguredLeadStatuses();
  res.json({ success: true, data: configs });
});

exports.updateStatuses = asyncHandler(async (req, res) => {
  if (req.user.role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Only Super Admin can manage lead status options', 403, 'FORBIDDEN');
  }
  const updated = await leadService.updateConfiguredLeadStatuses(req.body.statuses || []);
  await logAudit({
    req,
    action: 'UPDATE_LEAD_STATUSES',
    module: 'Leads',
    summary: `Updated lead status dropdown options (${updated.length} statuses)`,
  });
  res.json({ success: true, data: updated });
});

exports.create = asyncHandler(async (req, res) => {
  const lead = await leadService.createLead(req.body, req.user);
  await logAudit({
    req,
    action: 'CREATE_LEAD',
    module: 'Leads',
    targetType: 'Lead',
    targetId: lead._id,
    summary: `Created lead ${lead.leadId} (${lead.clientName || lead.businessName})`,
  });
  res.status(201).json({ success: true, data: lead });
});

exports.checkDuplicates = asyncHandler(async (req, res) => {
  const duplicates = await leadService.detectDuplicates(req.query);
  res.json({ success: true, data: { duplicates } });
});

exports.getById = asyncHandler(async (req, res) => {
  const data = await leadService.getLeadById(req.params.id, req.user);
  res.json({ success: true, data });
});

exports.update = asyncHandler(async (req, res) => {
  const data = await leadService.updateLead(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'UPDATE_LEAD',
    module: 'Leads',
    targetType: 'Lead',
    targetId: req.params.id,
    summary: `Updated lead ${data.lead.leadId} (Status: ${data.lead.status || 'Blank'})`,
  });
  res.json({ success: true, data });
});

exports.logFollowUp = asyncHandler(async (req, res) => {
  const data = await leadService.logFollowUp(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'LOG_LEAD_FOLLOWUP',
    module: 'Leads',
    targetType: 'Lead',
    targetId: req.params.id,
    summary: `Logged follow-up on ${data.lead.leadId} (Status: ${data.lead.status || 'Blank'})`,
  });
  res.json({ success: true, data });
});

exports.assign = asyncHandler(async (req, res) => {
  const lead = await leadService.assignLead(req.params.id, req.body.assignedTo, req.user);
  await logAudit({
    req,
    action: 'ASSIGN_LEAD',
    module: 'Leads',
    targetType: 'Lead',
    targetId: lead._id,
    summary: `Allotted lead ${lead.leadId} to ${lead.assignedTo?.fullName}`,
  });
  res.json({ success: true, data: lead });
});

exports.bulkAssign = asyncHandler(async (req, res) => {
  const result = await leadService.bulkAssignLeads(req.body.leadIds, req.body.assignedTo, req.user);
  await logAudit({
    req,
    action: 'BULK_ASSIGN_LEADS',
    module: 'Leads',
    summary: `Bulk allotted ${result.updatedCount} leads to ${result.assignedTo.fullName}`,
  });
  res.json({ success: true, data: result });
});

exports.addNote = asyncHandler(async (req, res) => {
  const data = await leadService.addLeadNote(req.params.id, req.body.text, req.user);
  res.status(201).json({ success: true, data });
});

exports.addManagementNote = asyncHandler(async (req, res) => {
  const data = await leadService.addManagementNote(req.params.id, req.body.text, req.user);
  await logAudit({
    req,
    action: 'ADD_MANAGEMENT_NOTE',
    module: 'Leads',
    targetType: 'Lead',
    targetId: req.params.id,
    summary: `Added management supervision note on lead ${data.lead.leadId}`,
  });
  res.status(201).json({ success: true, data });
});

exports.remove = asyncHandler(async (req, res) => {
  const result = await leadService.deleteLead(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_LEAD',
    module: 'Leads',
    targetType: 'Lead',
    targetId: req.params.id,
    summary: `Deleted lead ${result.leadId}`,
  });
  res.json({ success: true, data: result });
});

exports.downloadTemplate = asyncHandler(async (req, res) => {
  const templateType = String(req.query.template || '11col').toLowerCase();
  const buffer = await excelService.generateTemplateBuffer(templateType);
  const filename =
    templateType === 'meta'
      ? 'fundingbridge-meta-leads-template.xlsx'
      : 'fundingbridge-leads-template.xlsx';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
});

exports.previewExcel = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('Excel file is required', 400, 'FILE_REQUIRED');
  const preview = await excelService.parseAndValidateExcel(req.file.buffer, {
    fileName: req.file.originalname,
    sheetScope: req.body?.sheetScope || 'all',
    importHistoricalStatusRemarks: req.body?.importHistoricalStatusRemarks === 'true',
  });
  res.json({ success: true, data: preview });
});

exports.importExcel = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('Excel file is required', 400, 'FILE_REQUIRED');
  let employeeIds = [];
  if (req.body.employeeIds) {
    employeeIds = Array.isArray(req.body.employeeIds)
      ? req.body.employeeIds
      : JSON.parse(req.body.employeeIds);
  }
  const result = await excelService.commitExcelImport({
    buffer: req.file.buffer,
    fileName: req.file.originalname,
    distributionMode: req.body.distributionMode || 'equal_distribution',
    employeeIds,
    skipDuplicates: req.body.skipDuplicates !== 'false',
    importHistoricalStatusRemarks: req.body.importHistoricalStatusRemarks === 'true',
    sheetScope: req.body?.sheetScope || 'all',
    user: req.user,
  });
  await logAudit({
    req,
    action: 'BULK_IMPORT_LEADS',
    module: 'Leads',
    targetType: 'ImportHistory',
    targetId: result.history._id,
    summary: `Imported ${result.importedCount} leads from ${req.file.originalname}`,
  });
  res.status(201).json({ success: true, data: result });
});

exports.importHistory = asyncHandler(async (_req, res) => {
  const items = await ImportHistory.find()
    .populate('uploadedBy', 'fullName employeeId')
    .populate('assignedEmployees', 'fullName employeeId')
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  res.json({ success: true, data: items });
});

exports.exportExcel = asyncHandler(async (req, res) => {
  const scope = await buildOwnershipScope(req.user, 'assignedTo');
  const filter = { ...scope };
  if (req.query.status) {
    filter.status = req.query.status === '__BLANK__' ? { $in: ['', null] } : req.query.status;
  }
  if (req.query.assignedTo) filter.assignedTo = req.query.assignedTo;
  if (req.query.exactDate) {
    const { start, end } = getISTDayBounds(req.query.exactDate);
    filter.leadCreationDate = { $gte: start, $lte: end };
  }
  const buffer = await excelService.exportLeadsExcel(filter, req.user);
  await logAudit({
    req,
    action: 'EXPORT_LEADS',
    module: 'Leads',
    summary: 'Exported leads database to 11-column Excel',
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="fundingbridge-leads.xlsx"');
  res.send(Buffer.from(buffer));
});
