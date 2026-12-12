const asyncHandler = require('../utils/asyncHandler');
const Service = require('../models/Service');
const serviceCatalogService = require('../services/serviceCatalogService');
const { AppError } = require('../middleware/errorHandler');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.activeOnly === 'true') filter.isActive = true;
  if (req.query.category) filter.category = req.query.category;
  const items = await Service.find(filter).sort({ createdAt: 1, name: 1 }).lean();
  res.json({ success: true, data: items });
});

exports.create = asyncHandler(async (req, res) => {
  const payload = { ...req.body, createdBy: req.user._id };
  if (payload.sellingPrice !== undefined && payload.basePrice === undefined) {
    payload.basePrice = payload.sellingPrice;
  }
  const svc = await Service.create(payload);
  await logAudit({
    req,
    action: 'CREATE_SERVICE',
    module: 'Services',
    targetType: 'Service',
    targetId: svc._id,
    summary: `Created service ${svc.code} (${svc.name})`,
  });
  res.status(201).json({ success: true, data: svc });
});

exports.update = asyncHandler(async (req, res) => {
  const payload = { ...req.body };
  if (payload.sellingPrice !== undefined) {
    payload.basePrice = payload.sellingPrice;
  }
  const svc = await Service.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true });
  if (!svc) throw new AppError('Service not found', 404);
  await logAudit({
    req,
    action: 'UPDATE_SERVICE',
    module: 'Services',
    targetType: 'Service',
    targetId: svc._id,
    summary: `Updated service ${svc.code} (${svc.name})`,
  });
  res.json({ success: true, data: svc });
});

exports.importCsv = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('CSV file is required', 400, 'FILE_REQUIRED');
  const result = await serviceCatalogService.importServicesFromCsv(req.file.buffer, req.user);
  await logAudit({
    req,
    action: 'IMPORT_SERVICES_CSV',
    module: 'Services',
    summary: `Imported ${result.importedCount}/${result.totalInCsv} services from CSV (${result.duplicateCount} duplicates)`,
  });
  res.status(201).json({ success: true, data: result });
});

exports.exportCsv = asyncHandler(async (req, res) => {
  const services = await Service.find().sort({ name: 1 }).lean();
  const csv = serviceCatalogService.exportServicesCsvString(services);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="fundingbridge-services.csv"');
  res.send(csv);
});
