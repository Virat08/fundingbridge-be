const asyncHandler = require('../utils/asyncHandler');
const reportService = require('../services/reportService');

exports.getReport = asyncHandler(async (req, res) => {
  const data = await reportService.generateReport(req.params.type, req.query, req.user);
  res.json({ success: true, data });
});

exports.exportReport = asyncHandler(async (req, res) => {
  const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
  const { buffer, mimeType, filename } = await reportService.exportReport(
    req.params.type,
    format,
    req.query,
    req.user
  );
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
});
