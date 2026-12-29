const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const Client = require('../models/Client');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const Service = require('../models/Service');
const Application = require('../models/Application');
const ApplicationActivity = require('../models/ApplicationActivity');
const Payment = require('../models/Payment');
const Invoice = require('../models/Invoice');
const Document = require('../models/Document');
const VerificationProof = require('../models/VerificationProof');
const PaymentRequest = require('../models/PaymentRequest');
const ScoreLedger = require('../models/ScoreLedger');
const Commission = require('../models/Commission');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess } = require('../middleware/rbac');
const { withOptionalTransaction } = require('../config/db');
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

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

async function updateClient(id, updates, user) {
  const client = await Client.findById(id);
  if (!client) throw new AppError('Client not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, client.assignedTo);

  const prevAgreed = round2(client.totalAgreedFees);
  const changedFields = [];

  if (updates.mobile !== undefined) {
    const normNewMobile = normalizeMobile(updates.mobile);
    if (!normNewMobile || normNewMobile.length < 10) {
      throw new AppError('Valid 10-digit mobile number is required', 400, 'INVALID_MOBILE');
    }
    if (normNewMobile !== client.mobile) {
      const existingDup = await Client.findOne({
        _id: { $ne: client._id },
        $or: [{ mobile: normNewMobile }, { alternateMobile: normNewMobile }],
      })
        .select('clientId clientName')
        .lean();
      if (existingDup) {
        throw new AppError(
          `Mobile number already registered to ${existingDup.clientId} (${existingDup.clientName})`,
          409,
          'DUPLICATE_CLIENT'
        );
      }
      client.mobile = normNewMobile;
      changedFields.push('mobile');
    }
  }

  const allowed = ['clientName', 'contactPerson', 'alternateMobile', 'email', 'gstin', 'closedBy', 'notes'];
  if (user.role !== ROLES.SALES_EXECUTIVE) {
    allowed.push('assignedTo', 'status');
  }
  for (const f of allowed) {
    if (updates[f] !== undefined) {
      let nextVal = updates[f];
      if (f === 'alternateMobile') nextVal = nextVal ? normalizeMobile(nextVal) : '';
      if (f === 'email') nextVal = nextVal ? String(nextVal).trim().toLowerCase() : '';
      if (f === 'gstin') nextVal = nextVal ? String(nextVal).toUpperCase().trim() : '';
      if (f === 'closedBy' && !nextVal) nextVal = null;
      if (f === 'assignedTo' && !nextVal) continue;
      if (String(client[f] ?? '') !== String(nextVal ?? '')) {
        changedFields.push(f);
      }
      client[f] = nextVal;
    }
  }

  // Merge businessDetails & address without wiping unedited keys
  client.businessDetails = client.businessDetails || {};
  if (updates.businessDetails && typeof updates.businessDetails === 'object') {
    Object.assign(client.businessDetails, updates.businessDetails);
    changedFields.push('businessDetails');
  }
  if (updates.businessType !== undefined) {
    client.businessDetails.businessType = String(updates.businessType || '').trim();
    changedFields.push('businessType');
  }
  if (updates.pan !== undefined) {
    client.businessDetails.pan = String(updates.pan || '').toUpperCase().trim();
    changedFields.push('pan');
  }
  if (updates.aadhaarNumber !== undefined) {
    const cleanAadhaar = String(updates.aadhaarNumber || '').replace(/\s+/g, '').trim();
    client.businessDetails.aadhaar = cleanAadhaar;
    client.aadhaarNumber = cleanAadhaar;
    changedFields.push('aadhaarNumber');
  }
  if (updates.udyamNumber !== undefined) {
    client.businessDetails.udyamNumber = String(updates.udyamNumber || '').toUpperCase().trim();
  }

  client.address = client.address || {};
  if (updates.address && typeof updates.address === 'object') {
    Object.assign(client.address, updates.address);
    changedFields.push('address');
  }
  if (updates.addressLine1 !== undefined) client.address.line1 = String(updates.addressLine1 || '').trim();
  if (updates.city !== undefined) client.address.city = String(updates.city || '').trim();
  if (updates.state !== undefined) client.address.state = String(updates.state || '').trim();
  if (updates.pincode !== undefined) client.address.pincode = String(updates.pincode || '').trim();

  // Propagate identity edits onto non-cancelled Invoices & Applications
  const invIdentitySet = {};
  const appIdentitySet = {};
  if (updates.clientName !== undefined) {
    invIdentitySet.clientName = client.clientName;
    appIdentitySet.clientName = client.clientName;
  }
  if (updates.contactPerson !== undefined) {
    invIdentitySet.clientContactPerson = client.contactPerson;
    appIdentitySet.contactPerson = client.contactPerson;
  }
  if (updates.gstin !== undefined) {
    invIdentitySet.clientGstin = client.gstin;
    appIdentitySet['identification.gstin'] = client.gstin;
  }
  if (updates.pan !== undefined) {
    invIdentitySet.clientPan = client.businessDetails?.pan || '';
    appIdentitySet['identification.pan'] = client.businessDetails?.pan || '';
  }
  if (updates.aadhaarNumber !== undefined) {
    invIdentitySet.clientAadhaar = client.aadhaarNumber || '';
    appIdentitySet['identification.aadhaar'] = client.aadhaarNumber || '';
  }
  if (Object.keys(invIdentitySet).length > 0) {
    await Invoice.updateMany(
      { client: client._id, status: { $nin: ['Cancelled', 'Refunded'] } },
      { $set: invIdentitySet }
    );
  }
  if (Object.keys(appIdentitySet).length > 0) {
    await Application.updateMany({ client: client._id }, { $set: appIdentitySet });
  }

  // Reconcile verified payments total & allow Employees and Admin to correct Total Agreed Fees
  const verifiedPays = await Payment.find({
    client: client._id,
    verificationStatus: 'verified',
    paymentStatus: { $ne: 'Refunded' },
  })
    .select('amountReceived')
    .lean();
  if (verifiedPays.length > 0) {
    client.totalAmountPaid = round2(verifiedPays.reduce((s, p) => s + Number(p.amountReceived || 0), 0));
  }

  if (updates.totalAgreedFees !== undefined && updates.totalAgreedFees !== '') {
    const newAgreed = Math.max(0, round2(updates.totalAgreedFees));
    client.totalAgreedFees = newAgreed;
    if (Math.abs(newAgreed - prevAgreed) > 0.01) {
      changedFields.push(`totalAgreedFees (${prevAgreed} -> ${newAgreed})`);
    }

    // Sync the client's primary active Invoice & linked Application so syncClientFinancials never reverts this fix
    const childTaxes = await Invoice.find({
      client: client._id,
      parentProformaInvoice: { $ne: null },
      invoiceType: 'Tax Invoice',
      status: { $nin: ['Cancelled', 'Refunded'] },
    })
      .select('parentProformaInvoice')
      .lean();
    const supersededIds = childTaxes.map((t) => t.parentProformaInvoice).filter(Boolean);

    const activeInvoices = await Invoice.find({
      client: client._id,
      status: { $nin: ['Cancelled', 'Refunded'] },
      supersededByTaxInvoice: { $ne: true },
      ...(supersededIds.length > 0 ? { _id: { $nin: supersededIds } } : {}),
    }).sort({ createdAt: -1 });

    if (activeInvoices.length > 0) {
      const primaryInv = activeInvoices[0];
      const otherTotal = round2(activeInvoices.slice(1).reduce((s, inv) => s + Number(inv.totalAmount || 0), 0));
      const newInvTotal = Math.max(0, round2(newAgreed - otherTotal));

      if (Math.abs(Number(primaryInv.totalAmount || 0) - newInvTotal) > 0.01) {
        const oldInvTotal = Number(primaryInv.totalAmount || 0);
        const isNoGst = primaryInv.gstType === 'NONE' || Number(primaryInv.totalGstAmount || 0) === 0;
        const gstPct = isNoGst ? 0 : Number(primaryInv.items?.[0]?.gstPercent ?? 18);
        const taxable = isNoGst || gstPct <= 0 ? newInvTotal : round2(newInvTotal / (1 + gstPct / 100));
        const gst = round2(newInvTotal - taxable);
        const cgst = !isNoGst && primaryInv.gstType === 'CGST_SGST' ? round2(gst / 2) : 0;
        const sgst = !isNoGst && primaryInv.gstType === 'CGST_SGST' ? round2(gst - cgst) : 0;
        const igst = !isNoGst && primaryInv.gstType === 'IGST' ? gst : 0;

        primaryInv.subtotal = taxable;
        primaryInv.totalGstAmount = gst;
        primaryInv.cgstAmount = cgst;
        primaryInv.sgstAmount = sgst;
        primaryInv.igstAmount = igst;
        primaryInv.totalAmount = newInvTotal;
        primaryInv.remainingAmount = Math.max(0, round2(newInvTotal - Number(primaryInv.paidAmount || 0)));
        primaryInv.status =
          primaryInv.paidAmount >= newInvTotal && newInvTotal > 0
            ? 'Paid'
            : primaryInv.paidAmount > 0
              ? 'Partially Paid'
              : 'Issued';

        if (Array.isArray(primaryInv.items) && primaryInv.items.length === 1) {
          const qty = Math.max(Number(primaryInv.items[0].quantity || 1), 1);
          primaryInv.items[0].unitPrice = round2(taxable / qty);
          primaryInv.items[0].taxableAmount = taxable;
          primaryInv.items[0].gstAmount = gst;
          primaryInv.items[0].lineTotal = newInvTotal;
        } else if (Array.isArray(primaryInv.items) && primaryInv.items.length > 1 && oldInvTotal > 0) {
          const ratio = newInvTotal / oldInvTotal;
          primaryInv.items.forEach((it) => {
            it.unitPrice = round2(it.unitPrice * ratio);
            it.taxableAmount = round2(it.taxableAmount * ratio);
            it.gstAmount = round2(it.gstAmount * ratio);
            it.lineTotal = round2(it.lineTotal * ratio);
          });
        }

        if (primaryInv.paidAmount > 0 && primaryInv.remainingAmount > 0) {
          primaryInv.paymentTerms = [
            { termLabel: 'Term 1', amount: round2(primaryInv.paidAmount), status: 'Paid' },
            { termLabel: 'Term 2', amount: round2(primaryInv.remainingAmount), dueDate: primaryInv.dueDate, status: 'Pending' },
          ];
        } else if (primaryInv.paidAmount >= newInvTotal && Array.isArray(primaryInv.paymentTerms) && primaryInv.paymentTerms.length > 0) {
          if (primaryInv.paymentTerms.length === 1) {
            primaryInv.paymentTerms[0].amount = newInvTotal;
          }
          primaryInv.paymentTerms.forEach((t) => {
            t.status = 'Paid';
          });
        }

        await primaryInv.save();

        if (primaryInv.application) {
          await Application.findByIdAndUpdate(primaryInv.application, {
            $set: {
              agreedAmount: newInvTotal,
              totalExclGst: taxable,
              totalGstAmount: gst,
              paymentStatus: primaryInv.status,
            },
          });
        }
      }
    }
  }

  client.outstandingAmount = Math.max(0, round2(Number(client.totalAgreedFees || 0) - Number(client.totalAmountPaid || 0)));

  if (changedFields.length > 0) {
    client.communicationHistory = client.communicationHistory || [];
    client.communicationHistory.push({
      channel: 'Note',
      summary: `Client details updated by ${user.fullName || 'User'}: ${changedFields.join(', ')}`,
      loggedBy: user._id,
      loggedAt: new Date(),
    });
  }

  await client.save();
  return Client.findById(client._id)
    .populate('assignedTo', 'fullName employeeId email mobile')
    .populate('closedBy', 'fullName employeeId email');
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

async function deleteClient(id, user) {
  if (user.role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Only Super Admin can delete client records', 403, 'FORBIDDEN');
  }
  if (!mongoose.isValidObjectId(id)) throw new AppError('Invalid client ID', 400, 'INVALID_ID');
  const client = await Client.findById(id).lean();
  if (!client) throw new AppError('Client not found', 404, 'NOT_FOUND');

  await withOptionalTransaction(async (session) => {
    const apps = await Application.find({ client: client._id }).select('_id').session(session).lean();
    const appIds = apps.map((a) => a._id);
    const pays = await Payment.find({ client: client._id }).select('_id').session(session).lean();
    const payIds = pays.map((p) => p._id);

    if (appIds.length > 0) {
      await ApplicationActivity.deleteMany({ application: { $in: appIds } }).session(session);
      await Application.deleteMany({ _id: { $in: appIds } }).session(session);
    }
    if (payIds.length > 0 || appIds.length > 0) {
      await ScoreLedger.deleteMany({
        $or: [
          ...(payIds.length ? [{ payment: { $in: payIds } }] : []),
          ...(appIds.length ? [{ application: { $in: appIds } }] : []),
        ],
      }).session(session);
    }
    await Commission.deleteMany({ client: client._id }).session(session);
    await VerificationProof.deleteMany({ client: client._id }).session(session);
    await PaymentRequest.deleteMany({ client: client._id }).session(session);
    await Payment.deleteMany({ client: client._id }).session(session);
    await Invoice.deleteMany({ client: client._id }).session(session);
    await Document.updateMany({ client: client._id }, { $set: { isDeleted: true } }).session(session);
    await Lead.updateMany({ convertedClient: client._id }, { $set: { convertedClient: null } }).session(session);
    await Client.deleteOne({ _id: client._id }).session(session);
  });

  return client;
}

module.exports = {
  convertLeadToClient,
  checkDuplicateClient,
  createClient,
  listClients,
  exportClientsExcel,
  getClientProfile,
  updateClient,
  deleteClient,
  addClientCommunication,
};
