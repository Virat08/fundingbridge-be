const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const Client = require('../models/Client');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const Service = require('../models/Service');
const Application = require('../models/Application');
const Payment = require('../models/Payment');
const Invoice = require('../models/Invoice');
const Document = require('../models/Document');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess } = require('../middleware/rbac');
const { nextSequenceId } = require('../utils/idGenerator');
const { normalizeMobile } = require('./leadService');
const { ROLES } = require('../config/roles');

async function convertLeadToClient(leadId, payload = {}, user) {
  const lead = await Lead.findOne({ _id: leadId, isDeleted: false });
  if (!lead) throw new AppError('Lead not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, lead.assignedTo);

  // If lead already linked to a client, return that client without duplicating
  if (lead.convertedClient) {
    const existing = await Client.findById(lead.convertedClient)
      .populate('assignedTo', 'fullName employeeId email')
      .lean();
    if (existing) {
      return { client: existing, created: false, message: 'Lead already linked to existing client' };
    }
  }

  const normMobile = normalizeMobile(payload.mobile || lead.mobile);
  const normEmail = (payload.email || lead.email || '').trim().toLowerCase();

  // Deduplicate customer by mobile or GSTIN or email
  const orConds = [{ mobile: normMobile }];
  if (normEmail) orConds.push({ email: normEmail });
  if (payload.gstin) orConds.push({ gstin: String(payload.gstin).toUpperCase().trim() });

  let client = await Client.findOne({ $or: orConds });
  let created = false;

  const serviceList = [];
  let totalAgreedFees = Number(payload.totalAgreedFees || 0);
  if (lead.interestedService) {
    const svc = await Service.findById(lead.interestedService).lean();
    if (svc) {
      const agreedFee = Number(payload.agreedFee ?? svc.basePrice);
      serviceList.push({
        service: svc._id,
        serviceName: svc.name,
        agreedFee,
        gstPercent: svc.gstPercent,
        purchasedAt: new Date(),
      });
      if (!totalAgreedFees) {
        totalAgreedFees = Math.round(agreedFee * (1 + svc.gstPercent / 100) * 100) / 100;
      }
    }
  }

  if (!client) {
    const clientId = await nextSequenceId('client', 'FB-CL');
    client = await Client.create({
      clientId,
      clientName: payload.clientName || lead.companyName || lead.businessName,
      contactPerson: payload.contactPerson || lead.contactPerson,
      mobile: normMobile,
      alternateMobile: lead.alternateMobile || '',
      email: normEmail,
      businessDetails: {
        businessType: lead.businessType || '',
        companyName: lead.companyName || lead.businessName,
        pan: payload.pan || '',
        aadhaar: payload.aadhaarNumber || payload.aadhaar || '',
        udyamNumber: payload.udyamNumber || '',
      },
      address: {
        line1: payload.addressLine1 || '',
        city: payload.city || lead.city || '',
        state: payload.state || lead.state || '',
        pincode: payload.pincode || '',
      },
      aadhaarNumber: payload.aadhaarNumber || payload.aadhaar || '',
      gstin: payload.gstin ? String(payload.gstin).toUpperCase().trim() : '',
      servicesPurchased: serviceList,
      assignedTo: lead.assignedTo || user._id,
      closedBy: payload.closedBy || user._id,
      sourceLead: lead._id,
      totalAgreedFees,
      totalAmountPaid: 0,
      outstandingAmount: totalAgreedFees,
      communicationHistory: [
        {
          channel: 'Note',
          summary: `Converted from Lead ${lead.leadId}`,
          loggedBy: user._id,
          loggedAt: new Date(),
        },
      ],
      createdBy: user._id,
    });
    created = true;
  } else {
    // Link without duplicating
    if (serviceList.length > 0) {
      client.servicesPurchased.push(...serviceList);
      client.totalAgreedFees = Math.round((client.totalAgreedFees + totalAgreedFees) * 100) / 100;
      client.outstandingAmount = Math.max(
        0,
        Math.round((client.totalAgreedFees - client.totalAmountPaid) * 100) / 100
      );
    }
    client.communicationHistory.push({
      channel: 'Note',
      summary: `Linked converted Lead ${lead.leadId} to existing Client ${client.clientId}`,
      loggedBy: user._id,
      loggedAt: new Date(),
    });
    await client.save();
  }

  lead.status = 'Converted';
  lead.convertedClient = client._id;
  lead.convertedAt = lead.convertedAt || new Date();
  await lead.save();

  await LeadActivity.create({
    lead: lead._id,
    actionType: 'converted',
    description: `Lead converted and linked to Client ${client.clientId} (${client.clientName})`,
    newValue: client._id,
    performedBy: user._id,
  });

  return { client, created };
}

async function checkDuplicateClient({ mobile, email, pan, gstin }, user) {
  const normMobile = mobile ? normalizeMobile(mobile) : '';
  const normEmail = email ? String(email).trim().toLowerCase() : '';
  const normPan = pan ? String(pan).trim().toUpperCase() : '';
  const normGstin = gstin ? String(gstin).trim().toUpperCase() : '';

  const orConds = [];
  if (normMobile && normMobile.length >= 10) orConds.push({ mobile: normMobile }, { alternateMobile: normMobile });
  if (normEmail) orConds.push({ email: normEmail });
  if (normPan) orConds.push({ 'businessDetails.pan': normPan });
  if (normGstin) orConds.push({ gstin: normGstin });
  if (orConds.length === 0) return { duplicate: null };

  const match = await Client.findOne({ $or: orConds })
    .select('clientId clientName contactPerson mobile email gstin aadhaarNumber businessDetails address assignedTo closedBy')
    .lean();
  if (!match) return { duplicate: null };

  const isOwned =
    [ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role) ||
    String(match.assignedTo) === String(user._id);

  if (!isOwned) {
    return {
      duplicate: {
        ownedByCaller: false,
        clientId: match.clientId,
        message: 'A client with matching mobile/email/PAN/GSTIN already exists under another executive.',
      },
    };
  }

  return {
    duplicate: {
      ownedByCaller: true,
      client: match,
    },
  };
}

async function createClient(data, user) {
  if (user.role === ROLES.SALES_EXECUTIVE && data.assignedTo && String(data.assignedTo) !== String(user._id)) {
    throw new AppError('Sales Executives cannot assign clients to other employees', 403, 'FORBIDDEN_ASSIGNMENT');
  }

  const normMobile = normalizeMobile(data.mobile);
  if (!normMobile || normMobile.length < 10) {
    throw new AppError('Valid 10-digit mobile number is required', 400, 'INVALID_MOBILE');
  }

  const dupCheck = await checkDuplicateClient(
    {
      mobile: normMobile,
      email: data.email,
      pan: data.businessDetails?.pan || data.pan,
      gstin: data.gstin,
    },
    user
  );
  if (dupCheck.duplicate) {
    throw new AppError(
      dupCheck.duplicate.ownedByCaller
        ? `Duplicate client detected (${dupCheck.duplicate.client.clientId} - ${dupCheck.duplicate.client.clientName})`
        : dupCheck.duplicate.message,
      409,
      'DUPLICATE_CLIENT',
      dupCheck.duplicate
    );
  }

  const clientId = await nextSequenceId('client', 'FB-CL');
  const totalAgreedFees = Number(data.totalAgreedFees || 0);
  const assignedTo = user.role === ROLES.SALES_EXECUTIVE ? user._id : data.assignedTo || user._id;

  const aadhaarClean = String(data.aadhaarNumber || data.businessDetails?.aadhaar || '').replace(/\s+/g, '').trim();
  const businessDetails = {
    ...(data.businessDetails || {}),
    ...(data.businessType ? { businessType: data.businessType } : {}),
    ...(data.pan ? { pan: String(data.pan).toUpperCase().trim() } : {}),
    ...(aadhaarClean ? { aadhaar: aadhaarClean } : {}),
  };

  const address = {
    ...(data.address || {}),
    ...(data.addressLine1 !== undefined ? { line1: data.addressLine1 } : {}),
    ...(data.city !== undefined ? { city: data.city } : {}),
    ...(data.state !== undefined ? { state: data.state } : {}),
    ...(data.pincode !== undefined ? { pincode: data.pincode } : {}),
  };

  const closedBy =
    data.closedBy && mongoose.isValidObjectId(data.closedBy)
      ? data.closedBy
      : assignedTo;

  return Client.create({
    clientId,
    clientName: data.clientName,
    contactPerson: data.contactPerson,
    mobile: normMobile,
    alternateMobile: data.alternateMobile ? normalizeMobile(data.alternateMobile) : '',
    email: data.email ? data.email.trim().toLowerCase() : '',
    businessDetails,
    address,
    aadhaarNumber: aadhaarClean,
    gstin: data.gstin ? String(data.gstin).toUpperCase().trim() : '',
    notes: data.notes || '',
    assignedTo,
    closedBy,
    totalAgreedFees,
    totalAmountPaid: 0,
    outstandingAmount: totalAgreedFees,
    createdBy: user._id,
  });
}

async function listClients(queryParams, user) {
  const scope = await buildOwnershipScope(user, 'assignedTo');
  const filter = { ...scope };

  if (queryParams.status) filter.status = queryParams.status;
  if (queryParams.assignedTo && mongoose.isValidObjectId(queryParams.assignedTo)) {
    if (user.role === ROLES.SALES_EXECUTIVE && String(queryParams.assignedTo) !== String(user._id)) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }
    filter.assignedTo = new mongoose.Types.ObjectId(queryParams.assignedTo);
  }
  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { clientId: rx },
      { clientName: rx },
      { contactPerson: rx },
      { mobile: rx },
      { email: rx },
      { gstin: rx },
    ];
  }

  const page = Math.max(parseInt(queryParams.page || '1', 10), 1);
  const limit = Math.min(Math.max(parseInt(queryParams.limit || '25', 10), 1), 200);
  const sortField = ['clientName', 'createdAt', 'joinedAt', 'status', 'outstandingAmount'].includes(queryParams.sortBy)
    ? queryParams.sortBy
    : 'createdAt';
  const sortOrder = queryParams.sortOrder === 'asc' ? 1 : -1;

  const [items, total] = await Promise.all([
    Client.find(filter)
      .populate('assignedTo', 'fullName employeeId email')
      .populate('closedBy', 'fullName employeeId email')
      .sort({ [sortField]: sortOrder })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Client.countDocuments(filter),
  ]);

  return { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } };
}

async function exportClientsExcel(queryParams, user) {
  const scope = await buildOwnershipScope(user, 'assignedTo');
  const filter = { ...scope };
  if (queryParams.status) filter.status = queryParams.status;

  const items = await Client.find(filter)
    .populate('assignedTo', 'fullName employeeId')
    .sort({ createdAt: -1 })
    .lean();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Clients');
  ws.columns = [
    { header: 'Client ID', key: 'clientId', width: 16 },
    { header: 'Client Name', key: 'clientName', width: 26 },
    { header: 'Contact Person', key: 'contactPerson', width: 20 },
    { header: 'Email', key: 'email', width: 24 },
    { header: 'Mobile', key: 'mobile', width: 15 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Agreed Fees', key: 'totalAgreedFees', width: 15 },
    { header: 'Paid', key: 'totalAmountPaid', width: 15 },
    { header: 'Outstanding', key: 'outstandingAmount', width: 15 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2547' } };
  items.forEach((c) => ws.addRow(c));
  return wb.xlsx.writeBuffer();
}

async function getClientProfile(id, user) {
  if (!mongoose.isValidObjectId(id)) throw new AppError('Invalid client ID', 400, 'INVALID_ID');
  const client = await Client.findById(id)
    .populate('assignedTo', 'fullName employeeId email mobile')
    .populate('closedBy', 'fullName employeeId email')
    .populate('servicesPurchased.service', 'name category basePrice gstPercent')
    .populate('communicationHistory.loggedBy', 'fullName employeeId');
  if (!client) throw new AppError('Client not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, client.assignedTo?._id || client.assignedTo);

  const [applications, payments, rawInvoices, documents] = await Promise.all([
    Application.find({ client: client._id }).populate('assignedTo', 'fullName employeeId').populate('closeByEmployee', 'fullName employeeId').sort({ createdAt: -1 }).lean(),
    Payment.find({ client: client._id }).populate('assignedTo', 'fullName employeeId').sort({ paymentDate: -1 }).lean(),
    Invoice.find({ client: client._id }).sort({ issueDate: -1 }).lean(),
    Document.find({ client: client._id, isDeleted: false }).populate('uploadedBy', 'fullName employeeId').sort({ createdAt: -1 }).lean(),
  ]);

  const taxParentIds = new Set(
    rawInvoices
      .filter((i) => i.parentProformaInvoice && !['Cancelled', 'Refunded'].includes(i.status))
      .map((i) => String(i.parentProformaInvoice))
  );
  const invoices = rawInvoices.map((inv) => ({
    ...inv,
    supersededByTaxInvoice: Boolean(inv.supersededByTaxInvoice || taxParentIds.has(String(inv._id))),
  }));

  return { client, applications, payments, invoices, documents };
}

async function updateClient(id, updates, user) {
  const client = await Client.findById(id);
  if (!client) throw new AppError('Client not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, client.assignedTo);

  const allowed = ['clientName', 'contactPerson', 'alternateMobile', 'email', 'businessDetails', 'address', 'gstin', 'aadhaarNumber', 'closedBy', 'status'];
  if (user.role !== ROLES.SALES_EXECUTIVE) {
    allowed.push('assignedTo', 'totalAgreedFees');
  }
  for (const f of allowed) {
    if (updates[f] !== undefined) client[f] = updates[f];
  }
  if (updates.pan !== undefined) {
    client.businessDetails = client.businessDetails || {};
    client.businessDetails.pan = String(updates.pan || '').toUpperCase().trim();
  }
  if (updates.aadhaarNumber !== undefined) {
    client.businessDetails = client.businessDetails || {};
    client.businessDetails.aadhaar = String(updates.aadhaarNumber || '').replace(/\s+/g, '').trim();
    client.aadhaarNumber = client.businessDetails.aadhaar;
  }
  client.outstandingAmount = Math.max(0, Math.round((client.totalAgreedFees - client.totalAmountPaid) * 100) / 100);
  await client.save();
  return client;
}

async function addClientCommunication(id, { channel, summary }, user) {
  const client = await Client.findById(id);
  if (!client) throw new AppError('Client not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, client.assignedTo);

  client.communicationHistory.push({
    channel: channel || 'Note',
    summary,
    loggedBy: user._id,
    loggedAt: new Date(),
  });
  await client.save();
  return client.communicationHistory;
}

module.exports = {
  convertLeadToClient,
  checkDuplicateClient,
  createClient,
  listClients,
  exportClientsExcel,
  getClientProfile,
  updateClient,
  addClientCommunication,
};
