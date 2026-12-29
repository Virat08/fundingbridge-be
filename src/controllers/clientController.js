const asyncHandler = require('../utils/asyncHandler');
const clientService = require('../services/clientService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const data = await clientService.listClients(req.query, req.user);
  res.json({ success: true, data });
});

exports.exportExcel = asyncHandler(async (req, res) => {
  const buffer = await clientService.exportClientsExcel(req.query, req.user);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="fundingbridge-clients.xlsx"');
  res.send(Buffer.from(buffer));
});

exports.create = asyncHandler(async (req, res) => {
  const client = await clientService.createClient(req.body, req.user);
  await logAudit({
    req,
    action: 'CREATE_CLIENT',
    module: 'Clients',
    targetType: 'Client',
    targetId: client._id,
    summary: `Created client ${client.clientId} (${client.clientName})`,
  });
  res.status(201).json({ success: true, data: client });
});

exports.checkDuplicates = asyncHandler(async (req, res) => {
  const data = await clientService.checkDuplicateClient(req.query, req.user);
  res.json({ success: true, data });
});

exports.convertFromLead = asyncHandler(async (req, res) => {
  const result = await clientService.convertLeadToClient(req.params.leadId, req.body, req.user);
  await logAudit({
    req,
    action: 'CONVERT_LEAD_TO_CLIENT',
    module: 'Clients',
    targetType: 'Client',
    targetId: result.client._id,
    summary: `Converted lead ${req.params.leadId} to client ${result.client.clientId}`,
  });
  res.status(result.created ? 201 : 200).json({ success: true, data: result });
});

exports.getProfile = asyncHandler(async (req, res) => {
  const data = await clientService.getClientProfile(req.params.id, req.user);
  res.json({ success: true, data });
});

exports.update = asyncHandler(async (req, res) => {
  const client = await clientService.updateClient(req.params.id, req.body, req.user);
  await logAudit({
    req,
    action: 'UPDATE_CLIENT',
    module: 'Clients',
    targetType: 'Client',
    targetId: client._id,
    summary: `Updated client ${client.clientId} (${client.clientName})`,
  });
  res.json({ success: true, data: client });
});

exports.addCommunication = asyncHandler(async (req, res) => {
  const history = await clientService.addClientCommunication(req.params.id, req.body, req.user);
  res.status(201).json({ success: true, data: history });
});

exports.remove = asyncHandler(async (req, res) => {
  const client = await clientService.deleteClient(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_CLIENT',
    module: 'Clients',
    targetType: 'Client',
    targetId: req.params.id,
    summary: `Super Admin deleted client ${client.clientId} (${client.clientName})`,
  });
  res.json({ success: true, message: `Client ${client.clientId} deleted` });
});
