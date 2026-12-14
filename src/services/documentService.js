const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const mongoose = require('mongoose');
const Document = require('../models/Document');
const Client = require('../models/Client');
const Lead = require('../models/Lead');
const Application = require('../models/Application');
const ApplicationActivity = require('../models/ApplicationActivity');
const LeadActivity = require('../models/LeadActivity');
const env = require('../config/env');
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess } = require('../middleware/rbac');
const { nextSequenceId } = require('../utils/idGenerator');
const {
  encryptBuffer,
  decryptBuffer,
  encryptFileToVault,
  decryptFileFromVault,
  sha256,
} = require('../utils/cryptoUtils');
const cloudinaryService = require('./cloudinaryService');
const { createNotification } = require('./notificationService');
const { ROLES } = require('../config/roles');

async function persistFileVersion({ file, category, user }) {
  const fileHash = sha256(file.buffer);
  const useCloudinary = cloudinaryService.isCloudinaryEnabled();

  if (useCloudinary) {
    const encryptAtRest = process.env.CLOUDINARY_ENCRYPT_AT_REST === 'true' || env.CLOUDINARY_ENCRYPT_AT_REST;
    const payloadBuffer = encryptAtRest ? encryptBuffer(file.buffer) : file.buffer;
    const uploaded = await cloudinaryService.uploadBuffer({
      buffer: payloadBuffer,
      originalFilename: file.originalname,
      mimeType: file.mimetype,
      category,
      isEncrypted: encryptAtRest,
    });

    return {
      storageProvider: 'cloudinary',
      storageKey: uploaded.publicId,
      cloudinaryPublicId: uploaded.publicId,
      cloudinaryResourceType: uploaded.resourceType,
      cloudinaryDeliveryType: uploaded.deliveryType,
      cloudinaryVersion: uploaded.version,
      cloudinaryFormat: uploaded.format,
      cloudinaryUrl: uploaded.secureUrl,
      originalFilename: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      sha256: fileHash,
      isEncrypted: encryptAtRest,
      uploadedBy: user._id,
      uploadedAt: new Date(),
    };
  }

  await fs.promises.mkdir(env.STORAGE_DIR, { recursive: true });
  const storageKey = `${uuidv4()}.enc`;
  const destPath = path.join(env.STORAGE_DIR, storageKey);
  await encryptFileToVault(file.buffer, destPath);

  return {
    storageProvider: 'local',
    storageKey,
    cloudinaryPublicId: '',
    cloudinaryResourceType: '',
    cloudinaryDeliveryType: '',
    cloudinaryVersion: null,
    cloudinaryFormat: '',
    cloudinaryUrl: '',
    originalFilename: file.originalname,
    mimeType: file.mimetype,
    sizeBytes: file.size,
    sha256: fileHash,
    isEncrypted: true,
    uploadedBy: user._id,
    uploadedAt: new Date(),
  };
}

async function loadVersionBuffer(version) {
  if (version.storageProvider === 'cloudinary' || version.cloudinaryPublicId) {
    const rawBuffer = await cloudinaryService.downloadBuffer({
      publicId: version.cloudinaryPublicId || version.storageKey,
      resourceType: version.cloudinaryResourceType || 'raw',
      deliveryType: version.cloudinaryDeliveryType || 'authenticated',
      format: version.cloudinaryFormat || '',
    });
    return version.isEncrypted ? decryptBuffer(rawBuffer) : rawBuffer;
  }

  const filePath = path.join(env.STORAGE_DIR, version.storageKey);
  if (!fs.existsSync(filePath)) {
    throw new AppError('Encrypted document blob missing from vault', 404, 'FILE_MISSING');
  }
  return version.isEncrypted ? await decryptFileFromVault(filePath) : await fs.promises.readFile(filePath);
}

async function uploadDocument({ file, body, user, ipAddress = '' }) {
  if (!file || !file.buffer) {
    throw new AppError('Document file is required', 400, 'FILE_REQUIRED');
  }

  let ownerEmployee = user._id;
  let clientDoc = null;
  let leadDoc = null;
  let appDoc = null;

  if (body.clientId && mongoose.isValidObjectId(body.clientId)) {
    clientDoc = await Client.findById(body.clientId);
    if (!clientDoc) throw new AppError('Client not found', 404, 'CLIENT_NOT_FOUND');
    await assertRecordAccess(user, clientDoc.assignedTo);
    ownerEmployee = clientDoc.assignedTo;
  }
  if (body.leadId && mongoose.isValidObjectId(body.leadId)) {
    leadDoc = await Lead.findById(body.leadId);
    if (!leadDoc) throw new AppError('Lead not found', 404, 'LEAD_NOT_FOUND');
    await assertRecordAccess(user, leadDoc.assignedTo);
    ownerEmployee = leadDoc.assignedTo || user._id;
  }
  if (body.applicationId && mongoose.isValidObjectId(body.applicationId)) {
    appDoc = await Application.findById(body.applicationId);
    if (!appDoc) throw new AppError('Application not found', 404, 'APP_NOT_FOUND');
    await assertRecordAccess(user, appDoc.assignedTo, appDoc.teamMembers);
    ownerEmployee = appDoc.assignedTo;
    if (!clientDoc && appDoc.client) {
      clientDoc = await Client.findById(appDoc.client);
    }
  }

  // If existing documentId passed, append new version
  if (body.documentId && mongoose.isValidObjectId(body.documentId)) {
    const existingDoc = await Document.findOne({ _id: body.documentId, isDeleted: false });
    if (!existingDoc) throw new AppError('Document not found', 404, 'NOT_FOUND');
    await assertRecordAccess(user, existingDoc.ownerEmployee);

    const versionEntry = await persistFileVersion({
      file,
      category: existingDoc.category,
      user,
    });
    const nextVer = (existingDoc.currentVersion || 1) + 1;
    existingDoc.currentVersion = nextVer;
    existingDoc.versions.push({
      versionNumber: nextVer,
      ...versionEntry,
    });
    existingDoc.accessLogs.push({
      action: 'version_upload',
      user: user._id,
      ipAddress,
      accessedAt: new Date(),
    });
    await existingDoc.save();
    return existingDoc;
  }

  const category = body.category || 'Other Supporting Documents';
  const versionEntry = await persistFileVersion({
    file,
    category,
    user,
  });

  const documentCode = await nextSequenceId('document', 'FB-DOC');
  const doc = await Document.create({
    documentCode,
    title: body.title || file.originalname,
    category,
    client: clientDoc ? clientDoc._id : null,
    lead: leadDoc ? leadDoc._id : null,
    application: appDoc ? appDoc._id : null,
    ownerEmployee,
    currentVersion: 1,
    versions: [
      {
        versionNumber: 1,
        ...versionEntry,
      },
    ],
    notes: body.notes || '',
    accessLogs: [{ action: 'upload', user: user._id, ipAddress, accessedAt: new Date() }],
    uploadedBy: user._id,
  });

  if (leadDoc) {
    const now = new Date();
    leadDoc.documents.push(doc._id);
    leadDoc.lastActivityAt = now;
    leadDoc.activityCount = (leadDoc.activityCount || 0) + 1;
    await leadDoc.save();
    await LeadActivity.create({
      lead: leadDoc._id,
      leadCode: leadDoc.leadId,
      clientName: leadDoc.clientName || leadDoc.businessName,
      actionType: 'document_uploaded',
      activityType: 'Document Received',
      description: `Document "${doc.title}" (${doc.category}) uploaded`,
      employeeName: user.fullName,
      employeeCode: user.employeeId || '',
      performedBy: user._id,
    });

    if (leadDoc.assignedTo && String(leadDoc.assignedTo) !== String(user._id)) {
      await createNotification({
        recipient: leadDoc.assignedTo,
        type: 'document_received',
        title: 'Lead Document Uploaded',
        message: `Document "${doc.title}" uploaded for lead ${leadDoc.leadId} (${leadDoc.clientName || leadDoc.businessName}).`,
        entityType: 'Lead',
        entityId: leadDoc._id,
        actionUrl: `/leads/${leadDoc._id}`,
        actor: user._id,
      });
    }
  }
  if (appDoc) {
    appDoc.documents.push(doc._id);
    await appDoc.save();
    await ApplicationActivity.create({
      application: appDoc._id,
      actionType: 'document_uploaded',
      description: `Document "${doc.title}" (${doc.category}) uploaded`,
      performedBy: user._id,
    });
  }

  return doc;
}

async function listDocuments(queryParams, user) {
  const scope = await buildOwnershipScope(user, 'ownerEmployee');
  const filter = { ...scope, isDeleted: false };

  if (queryParams.category) filter.category = queryParams.category;
  if (queryParams.clientId && mongoose.isValidObjectId(queryParams.clientId)) {
    filter.client = new mongoose.Types.ObjectId(queryParams.clientId);
  }
  if (queryParams.applicationId && mongoose.isValidObjectId(queryParams.applicationId)) {
    filter.application = new mongoose.Types.ObjectId(queryParams.applicationId);
  }
  if (queryParams.leadId && mongoose.isValidObjectId(queryParams.leadId)) {
    filter.lead = new mongoose.Types.ObjectId(queryParams.leadId);
  }
  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ documentCode: rx }, { title: rx }, { category: rx }];
  }

  const items = await Document.find(filter)
    .select('-versions.storageKey -versions.cloudinaryPublicId -versions.cloudinaryUrl') // Never leak internal storage keys/URLs
    .populate('client', 'clientId clientName')
    .populate('application', 'applicationId applicationTitle')
    .populate('uploadedBy', 'fullName employeeId')
    .populate('ownerEmployee', 'fullName employeeId')
    .sort({ createdAt: -1 })
    .lean();

  return items;
}

async function getDocumentContent(id, { versionNumber = null, mode = 'download', user, ipAddress = '' }) {
  if (!mongoose.isValidObjectId(id)) throw new AppError('Invalid document ID', 400, 'INVALID_ID');
  const doc = await Document.findOne({ _id: id, isDeleted: false });
  if (!doc) throw new AppError('Document not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, doc.ownerEmployee);

  const targetVersionNum = versionNumber ? parseInt(versionNumber, 10) : doc.currentVersion;
  const version = doc.versions.find((v) => v.versionNumber === targetVersionNum) || doc.versions[doc.versions.length - 1];
  if (!version) throw new AppError('Document file version missing', 404, 'VERSION_NOT_FOUND');

  const buffer = await loadVersionBuffer(version);

  doc.accessLogs.push({
    action: mode === 'preview' ? 'preview' : 'download',
    user: user._id,
    ipAddress,
    accessedAt: new Date(),
  });
  await doc.save();

  return {
    buffer,
    filename: version.originalFilename,
    mimeType: version.mimeType,
    document: doc,
  };
}

async function getDocumentAccessLogs(id, user) {
  const doc = await Document.findOne({ _id: id, isDeleted: false })
    .populate('accessLogs.user', 'fullName employeeId role')
    .lean();
  if (!doc) throw new AppError('Document not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, doc.ownerEmployee);
  return doc.accessLogs || [];
}

async function deleteDocument(id, user, ipAddress = '') {
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('Only Admin or Super Admin can delete documents', 403, 'FORBIDDEN');
  }
  const doc = await Document.findOne({ _id: id, isDeleted: false });
  if (!doc) throw new AppError('Document not found', 404, 'NOT_FOUND');
  doc.isDeleted = true;
  doc.accessLogs.push({ action: 'delete', user: user._id, ipAddress, accessedAt: new Date() });
  await doc.save();
  return { deleted: true };
}

async function updateDocumentMeta(id, { status, remarks }, user) {
  const doc = await Document.findOne({ _id: id, isDeleted: false });
  if (!doc) throw new AppError('Document not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, doc.ownerEmployee);
  if (status) doc.status = status;
  if (remarks !== undefined) doc.remarks = remarks;
  await doc.save();
  return doc;
}

/**
 * Returns client/application checklist rows with category counters matching the Documents view:
 * Agreement | Pitch Deck | DPR | Applications | Others
 */
async function getClientDocumentSummary(queryParams, user) {
  const clientScope = await buildOwnershipScope(user, 'assignedTo');
  const filter = { ...clientScope };
  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ clientName: rx }, { contactPerson: rx }, { mobile: rx }];
  }

  const clients = await Client.find(filter)
    .populate('servicesPurchased.service', 'name color')
    .sort({ createdAt: -1 })
    .lean();

  const clientIds = clients.map((c) => c._id);
  const [docs, apps] = await Promise.all([
    Document.find({ client: { $in: clientIds }, isDeleted: false })
      .select('client application category status title documentCode remarks currentVersion createdAt')
      .lean(),
    Application.find({ client: { $in: clientIds } })
      .select('client applicationId serviceName serviceColor paymentStatus agreedAmount')
      .lean(),
  ]);

  const docsByClient = new Map();
  for (const d of docs) {
    const k = String(d.client);
    if (!docsByClient.has(k)) docsByClient.set(k, []);
    docsByClient.get(k).push(d);
  }

  const appsByClient = new Map();
  for (const a of apps) {
    const k = String(a.client);
    if (!appsByClient.has(k)) appsByClient.set(k, []);
    appsByClient.get(k).push(a);
  }

  let rows = clients.map((c) => {
    const cDocs = docsByClient.get(String(c._id)) || [];
    const cApps = appsByClient.get(String(c._id)) || [];
    const counts = {
      agreement: 0,
      pitchDeck: 0,
      dpr: 0,
      applications: 0,
      others: 0,
    };

    for (const d of cDocs) {
      if (d.category === 'Agreement') counts.agreement += 1;
      else if (d.category === 'Pitch Deck') counts.pitchDeck += 1;
      else if (d.category === 'Detailed Project Report' || d.category === 'Project Reports') counts.dpr += 1;
      else if (d.category === 'Application Documents') counts.applications += 1;
      else counts.others += 1;
    }

    const paymentStatus =
      c.totalAmountPaid >= c.totalAgreedFees && c.totalAgreedFees > 0
        ? 'Full Paid'
        : c.totalAmountPaid > 0
          ? 'Partially Paid'
          : 'Pending';

    const services =
      cApps.length > 0
        ? cApps.map((a) => ({ name: a.serviceName, color: a.serviceColor || '#0F2547' }))
        : (c.servicesPurchased || []).map((s) => ({
            name: s.serviceName || s.service?.name || 'Service',
            color: s.service?.color || '#0F2547',
          }));

    return {
      _id: c._id,
      clientId: c.clientId,
      company: c.clientName,
      contactPerson: c.contactPerson,
      phone: c.mobile,
      paymentStatus,
      services,
      amount: c.totalAgreedFees || cApps.reduce((s, a) => s + (a.agreedAmount || 0), 0),
      counts,
      totalDocs: cDocs.length,
      documents: cDocs,
    };
  });

  if (queryParams.verifiedOnly === 'true') {
    rows = rows.filter((r) => r.paymentStatus === 'Full Paid' || r.paymentStatus === 'Partially Paid');
  }

  return rows;
}

module.exports = {
  uploadDocument,
  listDocuments,
  getDocumentContent,
  getDocumentAccessLogs,
  deleteDocument,
  updateDocumentMeta,
  getClientDocumentSummary,
};
