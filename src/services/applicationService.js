const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const Application = require('../models/Application');
const ApplicationActivity = require('../models/ApplicationActivity');
const Client = require('../models/Client');
const Service = require('../models/Service');
const Setting = require('../models/Setting');
const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');
const { assertRecordAccess, getTeamUserIds } = require('../middleware/rbac');
const { nextDailySequenceId } = require('../utils/idGenerator');
const { createNotification } = require('./notificationService');
const financeService = require('./financeService');
const { formatIST } = require('../utils/dateUtils');
const { ROLES } = require('../config/roles');

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

async function createApplication(data, user) {
  const client = await Client.findById(data.clientId);
  if (!client) throw new AppError('Client not found', 404, 'CLIENT_NOT_FOUND');
  await assertRecordAccess(user, client.assignedTo);

  const settings = await Setting.findOne({ key: 'global' }).lean();
  const maxTerms = settings?.paymentSettings?.maxPaymentTermsAllowed ?? 6;
  const defaultGst = Number(data.gstPercent ?? settings?.paymentSettings?.defaultGstPercent ?? 18);
  const gstMode = data.gstMode === 'exclusive' ? 'exclusive' : 'inclusive';

  let serviceDoc = null;
  if (data.serviceId && mongoose.isValidObjectId(data.serviceId)) {
    serviceDoc = await Service.findById(data.serviceId).lean();
  }

  const rawTerms = Array.isArray(data.paymentTerms) ? data.paymentTerms : [];
  if (rawTerms.length > maxTerms) {
    throw new AppError(`Maximum ${maxTerms} payment terms allowed per Admin configuration`, 400, 'MAX_TERMS_EXCEEDED');
  }

  const normalizedTerms = [];
  let sumExclGst = 0;
  let sumGst = 0;
  let sumInclGst = 0;
  let totalServiceDeduction = 0;

  for (let i = 0; i < rawTerms.length; i += 1) {
    const t = rawTerms[i];
    let termSvc = serviceDoc;
    if (t.serviceId && mongoose.isValidObjectId(t.serviceId)) {
      termSvc = await Service.findById(t.serviceId).lean();
      if (!serviceDoc) serviceDoc = termSvc;
    }
    const rawAmt = Number(t.amount || 0);
    const tGstPct = Number(t.gstPercent ?? (termSvc?.gstPercent ?? defaultGst));

    let amtExcl = 0;
    let gstAmt = 0;
    let amtIncl = 0;
    if (gstMode === 'inclusive') {
      amtIncl = round2(rawAmt);
      amtExcl = tGstPct > 0 ? round2(amtIncl / (1 + tGstPct / 100)) : amtIncl;
      gstAmt = round2(amtIncl - amtExcl);
    } else {
      amtExcl = round2(rawAmt);
      gstAmt = round2((amtExcl * tGstPct) / 100);
      amtIncl = round2(amtExcl + gstAmt);
    }

    sumExclGst = round2(sumExclGst + amtExcl);
    sumGst = round2(sumGst + gstAmt);
    sumInclGst = round2(sumInclGst + amtIncl);
    if (termSvc && termSvc.serviceDeduction) {
      totalServiceDeduction = round2(totalServiceDeduction + Number(termSvc.serviceDeduction));
    }

    normalizedTerms.push({
      termLabel: t.termLabel || `Term ${i + 1}`,
      amount: amtIncl,
      amountExclGst: amtExcl,
      gstPercent: tGstPct,
      gstAmount: gstAmt,
      service: termSvc ? termSvc._id : null,
      serviceName: termSvc ? termSvc.name : t.serviceName || '',
      serviceColor: termSvc?.color || '#0F2547',
      dueDate: t.dueDate ? new Date(t.dueDate) : null,
      paymentStatus: t.paymentStatus || 'Pending',
      proofDocument: t.proofDocument || null,
      proofFilename: t.proofFilename || '',
    });
  }

  const fallbackPrice = serviceDoc
    ? (serviceDoc.sellingPrice ?? serviceDoc.basePrice ?? 0)
    : 0;

  let agreedAmount = Number(data.agreedAmount || 0);
  if (!agreedAmount && sumInclGst > 0) agreedAmount = sumInclGst;
  else if (!agreedAmount && fallbackPrice > 0) agreedAmount = round2(fallbackPrice * (1 + defaultGst / 100));

  const totalExclGst =
    sumExclGst > 0
      ? sumExclGst
      : defaultGst > 0
        ? round2(agreedAmount / (1 + defaultGst / 100))
        : agreedAmount;
  const totalGstAmount = sumGst > 0 ? sumGst : round2(agreedAmount - totalExclGst);

  const assignedTo =
    user.role === ROLES.SALES_EXECUTIVE ? user._id : data.assignedTo || client.assignedTo || user._id;
  const applicationId = await nextDailySequenceId('application', 'APP', 4);

  const primaryServiceName =
    serviceDoc?.name ||
    normalizedTerms.find((t) => t.serviceName)?.serviceName ||
    data.serviceName ||
    'Consulting Service';

  // Auto-calculate Term 2 with outstanding amount if Term 1 initial payment is received and < agreedAmount
  const initialPaidTermsSum = normalizedTerms
    .filter((t) => t.paymentStatus === 'Paid')
    .reduce((s, t) => s + Number(t.amount || 0), 0);
  if (
    agreedAmount > 0 &&
    initialPaidTermsSum > 0 &&
    initialPaidTermsSum < agreedAmount &&
    normalizedTerms.length === 1
  ) {
    const remIncl = round2(agreedAmount - initialPaidTermsSum);
    const remExcl = defaultGst > 0 ? round2(remIncl / (1 + defaultGst / 100)) : remIncl;
    const remGst = round2(remIncl - remExcl);
    normalizedTerms.push({
      termLabel: 'Term 2',
      amount: remIncl,
      amountExclGst: remExcl,
      gstPercent: defaultGst,
      gstAmount: remGst,
      service: serviceDoc ? serviceDoc._id : null,
      serviceName: primaryServiceName,
      serviceColor: serviceDoc?.color || '#0F2547',
      dueDate: null,
      paymentStatus: 'Pending',
      proofDocument: null,
      proofFilename: '',
    });
  }

  const normalizedSchemes = Array.isArray(data.schemes)
    ? data.schemes.map((s) => String(s).trim()).filter(Boolean)
    : data.schemeName
      ? String(data.schemeName).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
  const schemeNameStr = normalizedSchemes.length > 0 ? normalizedSchemes.join(', ') : data.schemeName || '';

  const ident = {
    aadhaar: String(data.identification?.aadhaar || client.aadhaarNumber || client.businessDetails?.aadhaar || '').replace(/\s+/g, '').trim(),
    pan: String(data.identification?.pan || client.businessDetails?.pan || '').toUpperCase().trim(),
    gstin: String(data.identification?.gstin || client.gstin || '').toUpperCase().trim(),
    cin: String(data.identification?.cin || client.businessDetails?.cin || '').toUpperCase().trim(),
    udyamNumber: String(data.identification?.udyamNumber || client.businessDetails?.udyamNumber || '').toUpperCase().trim(),
    startupIndiaNumber: String(data.identification?.startupIndiaNumber || '').toUpperCase().trim(),
    otherRegistrations: String(data.identification?.otherRegistrations || '').trim(),
  };

  // Persist newly captured KYC IDs / closedBy onto Client if missing
  let clientDirty = false;
  if (ident.aadhaar && !client.aadhaarNumber) {
    client.aadhaarNumber = ident.aadhaar;
    client.businessDetails = client.businessDetails || {};
    client.businessDetails.aadhaar = ident.aadhaar;
    clientDirty = true;
  }
  if (ident.pan && !client.businessDetails?.pan) {
    client.businessDetails = client.businessDetails || {};
    client.businessDetails.pan = ident.pan;
    clientDirty = true;
  }
  if (ident.gstin && !client.gstin) {
    client.gstin = ident.gstin;
    clientDirty = true;
  }
  const closeById =
    data.closeByEmployee && mongoose.isValidObjectId(data.closeByEmployee)
      ? data.closeByEmployee
      : client.closedBy || null;
  if (closeById && !client.closedBy) {
    client.closedBy = closeById;
    clientDirty = true;
  }
  if (clientDirty) await client.save();

  const app = await Application.create({
    applicationId,
    client: client._id,
    clientName: client.clientName,
    contactPerson: client.contactPerson || '',
    service: serviceDoc ? serviceDoc._id : null,
    serviceName: primaryServiceName,
    serviceColor: serviceDoc?.color || normalizedTerms[0]?.serviceColor || '#0F2547',
    schemeName: schemeNameStr,
    schemes: normalizedSchemes,
    applicationTitle: data.applicationTitle || `${primaryServiceName} - ${client.clientName}`,
    applicationDescription: data.applicationDescription || '',
    projectDetails: data.projectDetails || '',
    specialInstructions: data.specialInstructions || '',
    fundingRequired: Number(data.fundingRequired || 0),
    agreedAmount,
    gstMode,
    gstPercent: defaultGst,
    totalExclGst,
    totalGstAmount,
    paymentTerm:
      data.paymentTerm ||
      (normalizedTerms.length > 0 ? `${normalizedTerms.length} Terms` : 'Term 1'),
    paymentTerms: normalizedTerms,
    owners: Array.isArray(data.owners) ? data.owners : [],
    identification: ident,
    paymentStatus: data.paymentStatus || 'Pending',
    verificationStatus: 'Not Submitted',
    serviceDeduction: Number(
      data.serviceDeduction ?? (totalServiceDeduction || serviceDoc?.serviceDeduction || 0)
    ),
    sharedGiven: Number(data.sharedGiven || 0),
    closeByEmployee: closeById,
    assignedTo,
    teamMembers: Array.isArray(data.teamMembers) ? data.teamMembers : [],
    applicationDate: data.applicationDate ? new Date(data.applicationDate) : new Date(),
    currentStatus: data.currentStatus || 'New Application',
    internalRemarks: data.internalRemarksText
      ? [{ text: data.internalRemarksText, addedBy: user._id, addedAt: new Date() }]
      : [],
    nextActionDate: data.nextActionDate || null,
    nextActionNote: data.nextActionNote || '',
    portalReferenceNumber: data.portalReferenceNumber || '',
    createdBy: user._id,
  });

  await ApplicationActivity.create({
    application: app._id,
    actionType: 'created',
    fromStatus: '',
    toStatus: app.currentStatus,
    description: `Application ${app.applicationId} created for ${client.clientName} (${app.serviceName})`,
    performedBy: user._id,
  });

  // Automatically generate Proforma Invoice when agreedAmount > 0 and autoGenerateInvoice !== false
  let proformaInvoice = null;
  if (agreedAmount > 0 && data.autoGenerateInvoice !== false) {
    proformaInvoice = await financeService.createInvoice(
      {
        clientId: client._id,
        applicationId: app._id,
        assignedTo,
        closedBy: closeById,
        schemes: normalizedSchemes,
        schemeName: schemeNameStr,
        clientPan: ident.pan,
        clientAadhaar: ident.aadhaar,
        clientGstin: ident.gstin,
        invoiceType: 'Proforma Invoice',
        paymentTerms: normalizedTerms.map((t) => ({
          termLabel: t.termLabel,
          amount: t.amount,
          dueDate: t.dueDate,
          status: t.paymentStatus,
        })),
        items: [
          {
            serviceId: serviceDoc?._id || null,
            description: schemeNameStr ? `${primaryServiceName} (${schemeNameStr})` : primaryServiceName,
            quantity: 1,
            unitPrice: totalExclGst,
            gstPercent: defaultGst,
          },
        ],
        notes: `Proforma Invoice for Application ${app.applicationId}`,
      },
      user
    );
  }

  if (String(assignedTo) !== String(user._id)) {
    const assignee = await User.findById(assignedTo).select('email').lean();
    await createNotification({
      recipient: assignedTo,
      recipientEmail: assignee?.email || '',
      type: 'application_created',
      title: 'New Application Assigned',
      message: `Application ${app.applicationId} (${app.applicationTitle}) for ${client.clientName} was assigned to you.`,
      entityType: 'Application',
      entityId: app._id,
      actionUrl: `/applications/${app._id}`,
      actor: user._id,
    });
  }

  const createdApp = await Application.findById(app._id)
    .populate('client', 'clientId clientName contactPerson mobile email gstin aadhaarNumber businessDetails address closedBy')
    .populate('assignedTo', 'fullName employeeId role')
    .populate('closeByEmployee', 'fullName employeeId role')
    .populate('service', 'name category color sellingPrice basePrice gstPercent serviceDeduction')
    .lean();

  return { ...createdApp, proformaInvoice };
}

async function buildApplicationFilter(queryParams, user) {
  let scope = {};
  if (user.role === ROLES.SALES_EXECUTIVE) {
    scope = { $or: [{ assignedTo: user._id }, { teamMembers: user._id }, { closeByEmployee: user._id }] };
  } else if (user.role === ROLES.SALES_MANAGER) {
    const teamIds = await getTeamUserIds(user);
    scope = { $or: [{ assignedTo: { $in: teamIds } }, { teamMembers: { $in: teamIds } }] };
  }

  const filter = { ...scope };
  if (queryParams.status) filter.currentStatus = { $in: String(queryParams.status).split(',') };
  if (queryParams.paymentStatus) filter.paymentStatus = queryParams.paymentStatus;
  if (queryParams.verificationStatus) filter.verificationStatus = queryParams.verificationStatus;
  if (queryParams.serviceId && mongoose.isValidObjectId(queryParams.serviceId)) {
    filter.service = new mongoose.Types.ObjectId(queryParams.serviceId);
  }
  if (queryParams.clientId && mongoose.isValidObjectId(queryParams.clientId)) {
    filter.client = new mongoose.Types.ObjectId(queryParams.clientId);
  }
  if (queryParams.assignedTo && mongoose.isValidObjectId(queryParams.assignedTo)) {
    filter.assignedTo = new mongoose.Types.ObjectId(queryParams.assignedTo);
  }
  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { applicationId: rx },
        { applicationTitle: rx },
        { clientName: rx },
        { contactPerson: rx },
        { serviceName: rx },
        { schemeName: rx },
      ],
    });
  }
  return filter;
}

async function listApplications(queryParams, user) {
  const filter = await buildApplicationFilter(queryParams, user);

  const page = Math.max(parseInt(queryParams.page || '1', 10), 1);
  const limit = Math.min(Math.max(parseInt(queryParams.limit || '25', 10), 1), 200);
  const sortField = ['applicationDate', 'createdAt', 'applicationId', 'clientName', 'agreedAmount', 'currentStatus'].includes(
    queryParams.sortBy
  )
    ? queryParams.sortBy
    : 'createdAt';
  const sortOrder = queryParams.sortOrder === 'asc' ? 1 : -1;

  const [items, total] = await Promise.all([
    Application.find(filter)
      .populate('client', 'clientId clientName contactPerson mobile email aadhaarNumber gstin businessDetails')
      .populate('assignedTo', 'fullName employeeId')
      .populate('closeByEmployee', 'fullName employeeId')
      .populate('service', 'name category color serviceDeduction')
      .sort({ [sortField]: sortOrder })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Application.countDocuments(filter),
  ]);

  return { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } };
}

async function exportApplicationsExcel(queryParams, user) {
  const filter = await buildApplicationFilter(queryParams, user);
  const items = await Application.find(filter)
    .populate('client', 'clientId clientName contactPerson mobile')
    .populate('assignedTo', 'fullName employeeId')
    .sort({ createdAt: -1 })
    .lean();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Applications');
  ws.columns = [
    { header: 'Application #', key: 'applicationId', width: 20 },
    { header: 'Company', key: 'clientName', width: 26 },
    { header: 'Contact Person', key: 'contactPerson', width: 20 },
    { header: 'Service', key: 'serviceName', width: 24 },
    { header: 'Date of Application', key: 'dateIST', width: 18 },
    { header: 'Payment Term', key: 'paymentTerm', width: 14 },
    { header: 'Payment Status', key: 'paymentStatus', width: 16 },
    { header: 'Verification Status', key: 'verificationStatus', width: 20 },
    { header: 'Stage', key: 'currentStatus', width: 22 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2547' } };

  for (const a of items) {
    ws.addRow({
      applicationId: a.applicationId,
      clientName: a.clientName,
      contactPerson: a.contactPerson || a.client?.contactPerson || '',
      serviceName: a.serviceName,
      dateIST: formatIST(a.applicationDate),
      paymentTerm: a.paymentTerm || 'Term 1',
      paymentStatus: a.paymentStatus,
      verificationStatus: a.verificationStatus,
      currentStatus: a.currentStatus,
    });
  }
  return wb.xlsx.writeBuffer();
}

async function getApplicationById(id, user) {
  if (!mongoose.isValidObjectId(id)) throw new AppError('Invalid application ID', 400, 'INVALID_ID');
  const app = await Application.findById(id)
    .populate('client', 'clientId clientName contactPerson mobile email gstin aadhaarNumber businessDetails address closedBy')
    .populate('assignedTo', 'fullName employeeId email role')
    .populate('closeByEmployee', 'fullName employeeId email role')
    .populate('teamMembers', 'fullName employeeId role')
    .populate('service', 'name category color basePrice gstPercent serviceDeduction eligibilityInfo')
    .populate('documents')
    .populate('internalRemarks.addedBy', 'fullName employeeId')
    .populate('clientRemarks.addedBy', 'fullName employeeId');

  if (!app) throw new AppError('Application not found', 404, 'NOT_FOUND');
  await assertRecordAccess(
    user,
    app.assignedTo?._id || app.assignedTo,
    [...(app.teamMembers?.map((m) => m._id || m) || []), app.closeByEmployee]
  );

  const activities = await ApplicationActivity.find({ application: app._id })
    .populate('performedBy', 'fullName employeeId role')
    .sort({ createdAt: -1 })
    .lean();

  return { application: app, activities };
}

async function updateApplicationStatus(id, { status, remark, verifiedOutcomeAmount, portalReferenceNumber }, user) {
  const app = await Application.findById(id);
  if (!app) throw new AppError('Application not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, app.assignedTo, app.teamMembers);

  if (!Application.APPLICATION_STATUSES.includes(status)) {
    throw new AppError(`Invalid application status: ${status}`, 400, 'INVALID_STATUS');
  }

  const fromStatus = app.currentStatus;
  app.currentStatus = status;
  if (verifiedOutcomeAmount !== undefined) {
    app.verifiedOutcomeAmount = Number(verifiedOutcomeAmount);
  }
  if (portalReferenceNumber !== undefined) {
    app.portalReferenceNumber = portalReferenceNumber;
  }
  if (['Completed', 'Funding Disbursed'].includes(status) && !app.completionDate) {
    app.completionDate = new Date();
  }
  if (remark) {
    app.internalRemarks.push({ text: `[Status -> ${status}] ${remark}`, addedBy: user._id, addedAt: new Date() });
  }
  await app.save();

  await ApplicationActivity.create({
    application: app._id,
    actionType: 'status_changed',
    fromStatus,
    toStatus: status,
    description: `Status updated from "${fromStatus}" to "${status}"${remark ? ` — ${remark}` : ''}`,
    performedBy: user._id,
  });

  if (String(app.assignedTo) !== String(user._id)) {
    await createNotification({
      recipient: app.assignedTo,
      type: 'application_status',
      title: 'Application Status Updated',
      message: `${app.applicationId} (${app.clientName}) moved from ${fromStatus} to ${status}.`,
      entityType: 'Application',
      entityId: app._id,
      actionUrl: `/applications/${app._id}`,
      actor: user._id,
    });
  }

  return getApplicationById(app._id, user);
}

async function updateApplication(id, updates, user) {
  const app = await Application.findById(id);
  if (!app) throw new AppError('Application not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, app.assignedTo, app.teamMembers);

  if (updates.assignedTo && user.role === ROLES.SALES_EXECUTIVE) {
    throw new AppError('Sales Executives cannot reassign applications', 403, 'FORBIDDEN');
  }

  const fields = [
    'schemeName',
    'schemes',
    'applicationTitle',
    'applicationDescription',
    'fundingRequired',
    'paymentTerm',
    'nextActionDate',
    'nextActionNote',
    'portalReferenceNumber',
    'teamMembers',
    'closeByEmployee',
  ];
  if (user.role !== ROLES.SALES_EXECUTIVE) {
    fields.push('assignedTo', 'agreedAmount', 'serviceDeduction', 'sharedGiven');
  }
  if (Array.isArray(updates.schemes)) {
    app.schemes = updates.schemes.map((s) => String(s).trim()).filter(Boolean);
    app.schemeName = app.schemes.join(', ');
  }

  for (const f of fields) {
    if (updates[f] !== undefined) app[f] = updates[f];
  }
  await app.save();

  await ApplicationActivity.create({
    application: app._id,
    actionType: updates.nextActionDate ? 'next_action_set' : 'updated',
    description: updates.nextActionDate
      ? `Next action scheduled for ${new Date(updates.nextActionDate).toISOString().slice(0, 10)}: ${updates.nextActionNote || ''}`
      : 'Application details updated',
    performedBy: user._id,
  });

  return getApplicationById(app._id, user);
}

async function addApplicationRemark(id, { type = 'internal', text }, user) {
  const app = await Application.findById(id);
  if (!app) throw new AppError('Application not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, app.assignedTo, app.teamMembers);

  const entry = { text, addedBy: user._id, addedAt: new Date() };
  if (type === 'client') {
    app.clientRemarks.push(entry);
  } else {
    app.internalRemarks.push(entry);
  }
  await app.save();

  await ApplicationActivity.create({
    application: app._id,
    actionType: type === 'client' ? 'client_remark' : 'internal_remark',
    description: `${type === 'client' ? 'Client' : 'Internal'} remark added: ${text.slice(0, 140)}`,
    performedBy: user._id,
  });

  return getApplicationById(app._id, user);
}

module.exports = {
  createApplication,
  listApplications,
  exportApplicationsExcel,
  getApplicationById,
  updateApplicationStatus,
  updateApplication,
  addApplicationRemark,
};
