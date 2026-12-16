const ExcelJS = require('exceljs');
const Lead = require('../models/Lead');
const Client = require('../models/Client');
const Application = require('../models/Application');
const Payment = require('../models/Payment');
const Invoice = require('../models/Invoice');
const Commission = require('../models/Commission');
const Attendance = require('../models/Attendance');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope } = require('../middleware/rbac');
const { getSupersededProformaIds } = require('./financeService');
const { getDateRange, formatIST } = require('../utils/dateUtils');
const { generateReportPdfBuffer } = require('../utils/pdfGenerator');
const { ROLES } = require('../config/roles');

async function generateReport(reportType, queryParams, user) {
  const { start, end } = getDateRange(queryParams.datePreset || 'all', queryParams.startDate, queryParams.endDate);
  const leadScope = await buildOwnershipScope(user, 'assignedTo');
  const paymentScope = await buildOwnershipScope(user, 'assignedTo');
  const appScope = await buildOwnershipScope(user, 'assignedTo');
  const commScope = await buildOwnershipScope(user, 'employee');

  const dateFilter = (field) => (start && end ? { [field]: { $gte: start, $lte: end } } : {});

  switch (reportType) {
    case 'daily_leads':
    case 'monthly_leads': {
      const leads = await Lead.find({ ...leadScope, isDeleted: false, ...dateFilter('leadCreationDate') })
        .populate('assignedTo', 'fullName employeeId')
        .sort({ leadCreationDate: -1 })
        .lean();
      return {
        title: reportType === 'daily_leads' ? 'Daily Leads Report' : 'Monthly Leads Report',
        columns: [
          { key: 'leadId', label: 'Lead ID' },
          { key: 'businessName', label: 'Business Name' },
          { key: 'contactPerson', label: 'Contact' },
          { key: 'mobile', label: 'Mobile' },
          { key: 'leadSource', label: 'Source' },
          { key: 'status', label: 'Status' },
          { key: 'assignedToName', label: 'Assigned To' },
          { key: 'createdAtIST', label: 'Created (IST)' },
        ],
        rows: leads.map((l) => ({
          ...l,
          assignedToName: l.assignedTo?.fullName || 'Unassigned',
          createdAtIST: formatIST(l.leadCreationDate),
        })),
      };
    }

    case 'employee_leads': {
      const agg = await Lead.aggregate([
        { $match: { ...leadScope, isDeleted: false, assignedTo: { $ne: null }, ...dateFilter('leadCreationDate') } },
        {
          $group: {
            _id: '$assignedTo',
            totalLeads: { $sum: 1 },
            converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } },
            lost: { $sum: { $cond: [{ $in: ['$status', ['Lost', 'Not Interested']] }, 1, 0] } },
            interested: { $sum: { $cond: [{ $eq: ['$status', 'Interested'] }, 1, 0] } },
          },
        },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'emp' } },
        { $unwind: '$emp' },
        { $sort: { totalLeads: -1 } },
      ]);
      return {
        title: 'Employee-wise Leads Report',
        columns: [
          { key: 'employeeId', label: 'Emp ID' },
          { key: 'fullName', label: 'Employee' },
          { key: 'totalLeads', label: 'Total Leads' },
          { key: 'interested', label: 'Interested' },
          { key: 'converted', label: 'Converted' },
          { key: 'lost', label: 'Lost' },
          { key: 'conversionRate', label: 'Conv %' },
        ],
        rows: agg.map((r) => ({
          employeeId: r.emp.employeeId,
          fullName: r.emp.fullName,
          totalLeads: r.totalLeads,
          interested: r.interested,
          converted: r.converted,
          lost: r.lost,
          conversionRate: r.totalLeads ? `${Math.round((r.converted / r.totalLeads) * 100)}%` : '0%',
        })),
      };
    }

    case 'lead_conversion': {
      const leads = await Lead.find({ ...leadScope, isDeleted: false, status: 'Converted', ...dateFilter('convertedAt') })
        .populate('assignedTo', 'fullName')
        .populate('convertedClient', 'clientId clientName')
        .lean();
      return {
        title: 'Lead Conversion Report',
        columns: [
          { key: 'leadId', label: 'Lead ID' },
          { key: 'businessName', label: 'Business' },
          { key: 'clientId', label: 'Client ID' },
          { key: 'interestedServiceName', label: 'Service' },
          { key: 'assignedToName', label: 'Executive' },
          { key: 'convertedAtIST', label: 'Converted On' },
        ],
        rows: leads.map((l) => ({
          ...l,
          clientId: l.convertedClient?.clientId || '-',
          assignedToName: l.assignedTo?.fullName || '-',
          convertedAtIST: formatIST(l.convertedAt || l.updatedAt),
        })),
      };
    }

    case 'lost_leads': {
      const leads = await Lead.find({
        ...leadScope,
        isDeleted: false,
        status: { $in: ['Lost', 'Not Interested'] },
        ...dateFilter('leadCreationDate'),
      })
        .populate('assignedTo', 'fullName')
        .lean();
      return {
        title: 'Lost Leads Report',
        columns: [
          { key: 'leadId', label: 'Lead ID' },
          { key: 'businessName', label: 'Business Name' },
          { key: 'mobile', label: 'Mobile' },
          { key: 'status', label: 'Status' },
          { key: 'lostReason', label: 'Reason' },
          { key: 'assignedToName', label: 'Assigned To' },
        ],
        rows: leads.map((l) => ({ ...l, assignedToName: l.assignedTo?.fullName || 'Unassigned' })),
      };
    }

    case 'service_sales': {
      const agg = await Payment.aggregate([
        { $match: { ...paymentScope, verificationStatus: 'verified', ...dateFilter('paymentDate') } },
        {
          $group: {
            _id: { $ifNull: ['$serviceName', 'Advisory Service'] },
            transactions: { $sum: 1 },
            totalCollected: { $sum: '$amountReceived' },
          },
        },
        { $sort: { totalCollected: -1 } },
      ]);
      return {
        title: 'Service-wise Sales Report',
        columns: [
          { key: 'service', label: 'Service' },
          { key: 'transactions', label: 'Verified Payments' },
          { key: 'totalCollected', label: 'Revenue (INR)' },
        ],
        rows: agg.map((r) => ({ service: r._id, transactions: r.transactions, totalCollected: r.totalCollected })),
      };
    }

    case 'client_acquisition': {
      const clients = await Client.find({ ...(await buildOwnershipScope(user, 'assignedTo')), ...dateFilter('createdAt') })
        .populate('assignedTo', 'fullName')
        .sort({ createdAt: -1 })
        .lean();
      return {
        title: 'Client Acquisition Report',
        columns: [
          { key: 'clientId', label: 'Client ID' },
          { key: 'clientName', label: 'Client Name' },
          { key: 'mobile', label: 'Mobile' },
          { key: 'totalAgreedFees', label: 'Agreed Fees' },
          { key: 'totalAmountPaid', label: 'Paid' },
          { key: 'outstandingAmount', label: 'Outstanding' },
          { key: 'assignedToName', label: 'Manager' },
        ],
        rows: clients.map((c) => ({ ...c, assignedToName: c.assignedTo?.fullName || '-' })),
      };
    }

    case 'application_performance': {
      const apps = await Application.find({ ...appScope, ...dateFilter('applicationDate') })
        .populate('assignedTo', 'fullName')
        .sort({ applicationDate: -1 })
        .lean();
      return {
        title: 'Application Performance Report',
        columns: [
          { key: 'applicationId', label: 'App ID' },
          { key: 'clientName', label: 'Client' },
          { key: 'serviceName', label: 'Service' },
          { key: 'schemeName', label: 'Scheme' },
          { key: 'currentStatus', label: 'Status' },
          { key: 'fundingRequired', label: 'Funding Req.' },
          { key: 'assignedToName', label: 'Owner' },
        ],
        rows: apps.map((a) => ({ ...a, assignedToName: a.assignedTo?.fullName || '-' })),
      };
    }

    case 'payment_collection': {
      const payments = await Payment.find({ ...paymentScope, ...dateFilter('paymentDate') })
        .populate('assignedTo', 'fullName')
        .sort({ paymentDate: -1 })
        .lean();
      return {
        title: 'Payment Collection Report',
        columns: [
          { key: 'paymentId', label: 'Payment ID' },
          { key: 'invoiceNumber', label: 'Invoice' },
          { key: 'clientName', label: 'Client' },
          { key: 'amountReceived', label: 'Amount' },
          { key: 'paymentMode', label: 'Mode' },
          { key: 'verificationStatus', label: 'Verification' },
          { key: 'paymentDateIST', label: 'Date (IST)' },
        ],
        rows: payments.map((p) => ({ ...p, paymentDateIST: formatIST(p.paymentDate) })),
      };
    }

    case 'outstanding_payments': {
      const invScope = await buildOwnershipScope(user, 'assignedTo');
      const supersededIds = await getSupersededProformaIds(invScope);
      const invoices = await Invoice.find({
        ...invScope,
        remainingAmount: { $gt: 0 },
        status: { $nin: ['Cancelled', 'Refunded'] },
        supersededByTaxInvoice: { $ne: true },
        ...(supersededIds.length > 0 ? { _id: { $nin: supersededIds } } : {}),
      })
        .populate('assignedTo', 'fullName')
        .sort({ dueDate: 1 })
        .lean();
      return {
        title: 'Outstanding Payments Report',
        columns: [
          { key: 'invoiceNumber', label: 'Invoice #' },
          { key: 'clientName', label: 'Client' },
          { key: 'totalAmount', label: 'Total' },
          { key: 'paidAmount', label: 'Paid' },
          { key: 'remainingAmount', label: 'Outstanding' },
          { key: 'status', label: 'Status' },
          { key: 'dueDateIST', label: 'Due Date' },
        ],
        rows: invoices.map((i) => ({ ...i, dueDateIST: formatIST(i.dueDate) })),
      };
    }

    case 'employee_commissions': {
      const comms = await Commission.find({ ...commScope, ...dateFilter('createdAt') })
        .populate('employee', 'fullName employeeId')
        .populate('client', 'clientName')
        .sort({ createdAt: -1 })
        .lean();
      return {
        title: 'Employee Commissions Report',
        columns: [
          { key: 'commissionId', label: 'Comm ID' },
          { key: 'employeeName', label: 'Employee' },
          { key: 'clientName', label: 'Client' },
          { key: 'eligibleRevenue', label: 'Eligible Rev' },
          { key: 'rateApplied', label: 'Rate' },
          { key: 'amount', label: 'Commission' },
          { key: 'status', label: 'Status' },
        ],
        rows: comms.map((c) => ({
          ...c,
          employeeName: c.employee?.fullName || '-',
          clientName: c.client?.clientName || '-',
        })),
      };
    }

    case 'attendance': {
      const attScope =
        user.role === ROLES.SALES_EXECUTIVE ? { employee: user._id } : {};
      const records = await Attendance.find(attScope)
        .populate('employee', 'fullName employeeId designation')
        .sort({ dateKey: -1 })
        .limit(500)
        .lean();
      return {
        title: 'Employee Attendance Report',
        columns: [
          { key: 'dateKey', label: 'Date (IST)' },
          { key: 'employeeId', label: 'Emp ID' },
          { key: 'employeeName', label: 'Name' },
          { key: 'status', label: 'Status' },
          { key: 'checkInIST', label: 'Check In' },
          { key: 'checkOutIST', label: 'Check Out' },
          { key: 'workMinutes', label: 'Minutes' },
          { key: 'isLateText', label: 'Late' },
        ],
        rows: records.map((r) => ({
          dateKey: r.dateKey,
          employeeId: r.employee?.employeeId || '-',
          employeeName: r.employee?.fullName || '-',
          status: r.status,
          checkInIST: formatIST(r.checkInTime),
          checkOutIST: formatIST(r.checkOutTime),
          workMinutes: r.workMinutes || 0,
          isLateText: r.isLate ? `Yes (${r.lateByMinutes}m)` : 'No',
        })),
      };
    }

    default:
      throw new AppError(`Unknown report type: ${reportType}`, 400, 'INVALID_REPORT_TYPE');
  }
}

async function exportReport(reportType, format, queryParams, user) {
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('Only Super Admin or authorized Admin can export reports', 403, 'EXPORT_FORBIDDEN');
  }

  const report = await generateReport(reportType, queryParams, user);

  if (format === 'pdf') {
    const buffer = await generateReportPdfBuffer(report.title, report.columns, report.rows, user.fullName);
    return { buffer, mimeType: 'application/pdf', filename: `${reportType}.pdf` };
  }

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(report.title.slice(0, 31));
  ws.columns = report.columns.map((c) => ({ header: c.label, key: c.key, width: 20 }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2547' } };
  report.rows.forEach((r) => ws.addRow(r));

  const buffer = await wb.xlsx.writeBuffer();
  return {
    buffer,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `${reportType}.xlsx`,
  };
}

module.exports = { generateReport, exportReport };
