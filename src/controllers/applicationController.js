const asyncHandler = require('../utils/asyncHandler');
const applicationService = require('../services/applicationService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const data = await applicationService.listApplications(req.query, req.user);
  res.json({ success: true, data });
});

exports.exportExcel = asyncHandler(async (req, res) => {
  const buffer = await applicationService.exportApplicationsExcel(req.query, req.user);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="fundingbridge-applications.xlsx"');
  res.send(Buffer.from(buffer));
});

exports.create = asyncHandler(async (req, res) => {
  const app = await applicationService.createApplication(req.body, req.user);
  await logAudit({
    req,
    action: 'CREATE_APPLICATION',
    module: 'Applications',
    targetType: 'Application',
    targetId: app._id,
    summary: `Created application ${app.applicationId} for ${app.clientName}`,
  });
  res.status(201).json({ success: true, data: app });
});

exports.getById = asyncHandler(async (req, res) => {
  const data = await applicationService.getApplicationById(req.params.id, req.user);
  res.json({ success: true, data });
});

exports.updateStatus = asyncHandler(async (req, res) => {
  const data = await applicationService.updateApplicationStatus(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'APPLICATION_STATUS_CHANGE',
    module: 'Applications',
    targetType: 'Application',
    targetId: req.params.id,
    summary: `Updated application ${data.application.applicationId} status to ${req.body.status}`,
  });
  res.json({ success: true, data });
});

exports.update = asyncHandler(async (req, res) => {
  const data = await applicationService.updateApplication(req.params.id, req.body, req.user);
  res.json({ success: true, data });
});

exports.addRemark = asyncHandler(async (req, res) => {
  const data = await applicationService.addApplicationRemark(req.params.id, req.body, req.user);
  res.status(201).json({ success: true, data });
});

exports.remove = asyncHandler(async (req, res) => {
  const result = await applicationService.deleteApplication(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_APPLICATION',
    module: 'Applications',
    targetType: 'Application',
    targetId: req.params.id,
    summary: `Super Admin deleted application ${result.applicationId} (${result.clientName})`,
  });
  res.json({ success: true, data: result });
});
