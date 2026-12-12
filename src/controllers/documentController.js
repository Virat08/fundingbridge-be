const asyncHandler = require('../utils/asyncHandler');
const documentService = require('../services/documentService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const items = await documentService.listDocuments(req.query, req.user);
  res.json({ success: true, data: items });
});

exports.summary = asyncHandler(async (req, res) => {
  const rows = await documentService.getClientDocumentSummary(req.query, req.user);
  res.json({ success: true, data: rows });
});

exports.updateMeta = asyncHandler(async (req, res) => {
  const doc = await documentService.updateDocumentMeta(req.params.id, req.body, req.user);
  res.json({ success: true, data: doc });
});

exports.upload = asyncHandler(async (req, res) => {
  const doc = await documentService.uploadDocument({
    file: req.file,
    body: req.body,
    user: req.user,
    ipAddress: req.ip,
  });
  await logAudit({
    req,
    action: 'UPLOAD_DOCUMENT',
    module: 'Documents',
    targetType: 'Document',
    targetId: doc._id,
    summary: `Uploaded document ${doc.documentCode} (${doc.title}, v${doc.currentVersion})`,
  });
  res.status(201).json({ success: true, data: doc });
});

exports.download = asyncHandler(async (req, res) => {
  const mode = req.query.mode === 'preview' ? 'preview' : 'download';
  const { buffer, filename, mimeType } = await documentService.getDocumentContent(req.params.id, {
    versionNumber: req.query.version,
    mode,
    user: req.user,
    ipAddress: req.ip,
  });
  await logAudit({
    req,
    action: mode === 'preview' ? 'PREVIEW_DOCUMENT' : 'DOWNLOAD_DOCUMENT',
    module: 'Documents',
    targetType: 'Document',
    targetId: req.params.id,
    summary: `${mode} document ${filename}`,
  });
  res.setHeader('Content-Type', mimeType);
  res.setHeader(
    'Content-Disposition',
    `${mode === 'preview' ? 'inline' : 'attachment'}; filename="${encodeURIComponent(filename)}"`
  );
  res.send(buffer);
});

exports.accessLogs = asyncHandler(async (req, res) => {
  const logs = await documentService.getDocumentAccessLogs(req.params.id, req.user);
  res.json({ success: true, data: logs });
});

exports.remove = asyncHandler(async (req, res) => {
  const result = await documentService.deleteDocument(req.params.id, req.user, req.ip);
  await logAudit({
    req,
    action: 'DELETE_DOCUMENT',
    module: 'Documents',
    targetType: 'Document',
    targetId: req.params.id,
    summary: `Deleted document ${req.params.id}`,
  });
  res.json({ success: true, data: result });
});
