const asyncHandler = require('../utils/asyncHandler');
const financeService = require('../services/financeService');
const { logAudit } = require('../middleware/audit');

exports.list = asyncHandler(async (req, res) => {
  const items = await financeService.listInvoices(req.query, req.user);
  res.json({ success: true, data: items });
});

exports.create = asyncHandler(async (req, res) => {
  const invoice = await financeService.createInvoice(req.body, req.user);
  await logAudit({
    req,
    action: 'CREATE_INVOICE',
    module: 'Invoices',
    targetType: 'Invoice',
    targetId: invoice._id,
    summary: `Created invoice ${invoice.invoiceNumber} for ${invoice.clientName} (INR ${invoice.totalAmount})`,
  });
  res.status(201).json({ success: true, data: invoice });
});

exports.downloadPdf = asyncHandler(async (req, res) => {
  const { buffer, filename } = await financeService.getInvoicePdf(req.params.id, req.user);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
});

exports.convertToTax = asyncHandler(async (req, res) => {
  const taxInv = await financeService.convertProformaToTaxInvoice(req.params.id, req.user);
  await logAudit({
    req,
    action: 'CONVERT_PROFORMA_TO_TAX',
    module: 'Invoices',
    targetType: 'Invoice',
    targetId: taxInv._id,
    summary: `Generated Tax Invoice ${taxInv.invoiceNumber} from Proforma ${req.params.id}`,
  });
  res.status(201).json({ success: true, data: taxInv });
});

exports.emailInvoice = asyncHandler(async (req, res) => {
  const result = await financeService.emailInvoicePdf(req.params.id, req.body?.email, req.user);
  res.json({ success: true, data: result });
});

exports.remove = asyncHandler(async (req, res) => {
  const invoice = await financeService.deleteInvoice(req.params.id, req.user);
  await logAudit({
    req,
    action: 'DELETE_INVOICE',
    module: 'Invoices',
    targetType: 'Invoice',
    targetId: req.params.id,
    summary: `Super Admin deleted invoice ${invoice.invoiceNumber} (${invoice.clientName})`,
  });
  res.json({ success: true, message: `Invoice ${invoice.invoiceNumber} deleted` });
});
