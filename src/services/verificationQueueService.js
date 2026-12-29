const mongoose = require('mongoose');
const VerificationProof = require('../models/VerificationProof');
const Application = require('../models/Application');
const ApplicationActivity = require('../models/ApplicationActivity');
const Invoice = require('../models/Invoice');
const Payment = require('../models/Payment');
const Client = require('../models/Client');
const Service = require('../models/Service');
const ScoreLedger = require('../models/ScoreLedger');
const Commission = require('../models/Commission');
const { AppError } = require('../middleware/errorHandler');
const { assertRecordAccess, getTeamUserIds } = require('../middleware/rbac');
const { nextDailySequenceId, nextSequenceId } = require('../utils/idGenerator');
const { uploadDocument } = require('./documentService');
const { recalculateInvoiceAndClient } = require('./financeService');
const { calculateCommissionForPayment } = require('./commissionService');
const { postScoreLedgerForVerifiedPayment } = require('./scoreLedgerService');
const { createNotification } = require('./notificationService');
const { withOptionalTransaction } = require('../config/db');
const { ROLES } = require('../config/roles');

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

async function submitPaymentProof({ file, body, user, ipAddress = '' }) {
  if (!mongoose.isValidObjectId(body.applicationId)) {
    throw new AppError('Valid application ID is required', 400, 'INVALID_ID');
  }
  const app = await Application.findById(body.applicationId);
  if (!app) throw new AppError('Application not found', 404, 'APP_NOT_FOUND');
  await assertRecordAccess(user, app.assignedTo, app.teamMembers);

  const amount = round2(body.amount);
  if (amount <= 0) throw new AppError('Payment amount must be positive', 400, 'INVALID_AMOUNT');

  const rawWithGst = body.withGst;
  const isWithoutGst =
    rawWithGst === false ||
    rawWithGst === 'false' ||
    rawWithGst === '0' ||
    Number(body.gstPercent) === 0 ||
    (rawWithGst === undefined && app.gstMode === 'none');
  const withGst = !isWithoutGst;
  const gstPercent = withGst ? Math.max(Number(body.gstPercent ?? app.gstPercent ?? 18), 0) : 0;
  const gstAmount = withGst && gstPercent > 0 ? round2(amount - amount / (1 + gstPercent / 100)) : 0;

  let proofDoc = null;
  if (file) {
    proofDoc = await uploadDocument({
      file,
      body: {
        title: `Payment Proof - ${app.applicationId}`,
        category: 'Other Supporting Documents',
        clientId: app.client,
        applicationId: app._id,
        notes: body.employeeNotes || '',
      },
      user,
      ipAddress,
    });
  }

  const proofCode = await nextDailySequenceId('verification_proof', 'VP', 4);
  const proof = await VerificationProof.create({
    proofCode,
    application: app._id,
    applicationNumber: app.applicationId,
    client: app.client,
    companyName: app.clientName,
    employee: app.assignedTo || user._id,
    invoice: body.invoiceId && mongoose.isValidObjectId(body.invoiceId) ? body.invoiceId : null,
    amount,
    withGst,
    gstPercent,
    gstAmount,
    paymentMode: body.paymentMode || 'Bank Transfer',
    transactionReference: body.transactionReference || '',
    proofDocument: proofDoc ? proofDoc._id : null,
    proofFilename: file ? file.originalname : body.proofFilename || 'Transaction Reference',
    status: 'Pending Verification',
    employeeNotes: body.employeeNotes || '',
  });

  app.verificationStatus = 'Pending Verification';
  await app.save();

  await ApplicationActivity.create({
    application: app._id,
    actionType: 'updated',
    description: `Payment proof ${proof.proofCode} (INR ${amount}) submitted for verification`,
    performedBy: user._id,
  });

  return VerificationProof.findById(proof._id)
    .populate('application', 'applicationId applicationTitle serviceName')
    .populate('employee', 'fullName employeeId')
    .populate('proofDocument', 'documentCode title');
}

async function listVerificationQueue(queryParams, user) {
  const filter = {};
  if (user.role === ROLES.SALES_EXECUTIVE) {
    filter.employee = user._id;
  } else if (user.role === ROLES.SALES_MANAGER) {
    const teamIds = await getTeamUserIds(user);
    filter.employee = { $in: teamIds };
  }

  if (queryParams.status) filter.status = queryParams.status;
  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { proofCode: rx },
      { applicationNumber: rx },
      { companyName: rx },
      { transactionReference: rx },
    ];
  }

  return VerificationProof.find(filter)
    .populate('application', 'applicationId applicationTitle serviceName serviceColor agreedAmount paymentTerm')
    .populate('client', 'clientId clientName contactPerson mobile')
    .populate('employee', 'fullName employeeId')
    .populate('proofDocument', 'documentCode title')
    .populate('reviewedBy', 'fullName employeeId')
    .sort({ createdAt: -1 })
    .lean();
}

async function reviewVerificationProof(id, { status, adminRemarks = '' }, user) {
  // Strict enforcement: Sales Executives & Sales Managers CANNOT approve their own proofs
  if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    throw new AppError('Only authorized Admin or Super Admin can review payment proofs', 403, 'APPROVAL_FORBIDDEN');
  }
  if (!VerificationProof.VERIFICATION_STATUSES.includes(status) || status === 'Pending Verification') {
    throw new AppError('Invalid review decision status', 400, 'INVALID_STATUS');
  }

  const proof = await VerificationProof.findById(id);
  if (!proof) throw new AppError('Verification proof not found', 404, 'NOT_FOUND');

  // Even an Admin shouldn't self-approve if they happen to be the submitter unless Super Admin
  if (String(proof.employee) === String(user._id) && user.role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Employees cannot approve their own submitted payment proofs', 403, 'SELF_APPROVAL_FORBIDDEN');
  }

  if (proof.status === 'Approved') {
    if (status === 'Approved') return proof; // idempotent
    throw new AppError('Approved payment proof cannot be modified', 400, 'PROOF_FINALIZED');
  }
  if (['Rejected', 'Cancelled'].includes(proof.status)) {
    throw new AppError('Rejected / cancelled payment proof cannot be reviewed again', 400, 'PROOF_FINALIZED');
  }

  const updated = await withOptionalTransaction(async (session) => {
    const pDoc = await VerificationProof.findById(id).session(session);
    const app = await Application.findById(pDoc.application).session(session);
    const client = await Client.findById(pDoc.client).session(session);
    const svc = app?.service ? await Service.findById(app.service).session(session).lean() : null;

    pDoc.status = status;
    pDoc.adminRemarks = adminRemarks;
    pDoc.reviewedBy = user._id;
    pDoc.reviewedAt = new Date();

    if (status === 'Approved') {
      // Ensure an Invoice exists or link to active non-superseded invoice (prefer Tax Invoice over superseded Proforma)
      let invoice = pDoc.invoice ? await Invoice.findById(pDoc.invoice).session(session) : null;
      if (invoice && invoice.supersededByTaxInvoice && invoice.convertedToTaxInvoice) {
        const taxInv = await Invoice.findById(invoice.convertedToTaxInvoice).session(session);
        if (taxInv && taxInv.status !== 'Cancelled') {
          invoice = taxInv;
          pDoc.invoice = taxInv._id;
        }
      }
      if (!invoice && app) {
        invoice = await Invoice.findOne({
          application: app._id,
          status: { $ne: 'Cancelled' },
          supersededByTaxInvoice: { $ne: true },
        })
          .sort({ createdAt: -1 })
          .session(session);
        if (!invoice) {
          invoice = await Invoice.findOne({ application: app._id, status: { $ne: 'Cancelled' } })
            .sort({ createdAt: -1 })
            .session(session);
        }
        if (invoice) pDoc.invoice = invoice._id;
      }
      if (!invoice && client) {
        const gstPercent = svc?.gstPercent ?? 18;
        const total = round2(app?.agreedAmount || pDoc.amount);
        const subtotal = round2(total / (1 + gstPercent / 100));
        const gstAmount = round2(total - subtotal);
        const invoiceNumber = await nextSequenceId('invoice', 'FB-INV', 4, session);
        const [newInv] = await Invoice.create(
          [
            {
              invoiceNumber,
              client: client._id,
              clientName: client.clientName,
              clientGstin: client.gstin || '',
              application: app?._id || null,
              assignedTo: pDoc.employee,
              items: [
                {
                  service: svc?._id || null,
                  description: app?.serviceName || 'Advisory Service',
                  quantity: 1,
                  unitPrice: subtotal,
                  gstPercent,
                  taxableAmount: subtotal,
                  gstAmount,
                  lineTotal: total,
                },
              ],
              subtotal,
              gstType: 'CGST_SGST',
              cgstAmount: round2(gstAmount / 2),
              sgstAmount: round2(gstAmount - round2(gstAmount / 2)),
              igstAmount: 0,
              totalGstAmount: gstAmount,
              totalAmount: total,
              paidAmount: 0,
              remainingAmount: total,
              dueDate: new Date(),
              status: 'Pending',
              createdBy: user._id,
            },
          ],
          { session }
        );
        invoice = newInv;
        pDoc.invoice = invoice._id;
      }

      // Record verified Payment
      const paymentId = await nextSequenceId('payment', 'FB-PAY', 4, session);
      const newRem = invoice ? Math.max(0, round2(invoice.remainingAmount - pDoc.amount)) : 0;
      const proofWithGst = pDoc.withGst !== false;
      const payGstPct = proofWithGst ? Number(pDoc.gstPercent ?? (svc?.gstPercent ?? 18)) : 0;
      const payGstAmt = proofWithGst
        ? pDoc.gstAmount > 0
          ? pDoc.gstAmount
          : payGstPct > 0
            ? round2(pDoc.amount - pDoc.amount / (1 + payGstPct / 100))
            : 0
        : 0;

      const [payment] = await Payment.create(
        [
          {
            paymentId,
            client: pDoc.client,
            clientName: pDoc.companyName,
            invoice: invoice._id,
            invoiceNumber: invoice.invoiceNumber,
            service: svc?._id || null,
            serviceName: app?.serviceName || '',
            totalAgreedAmount: invoice.totalAmount,
            withGst: proofWithGst,
            gstPercent: payGstPct,
            gstAmount: payGstAmt,
            amountReceived: pDoc.amount,
            remainingAmount: newRem,
            paymentDate: new Date(),
            paymentMode: pDoc.paymentMode,
            transactionReference: pDoc.transactionReference,
            assignedTo: pDoc.employee,
            paymentStatus: newRem === 0 ? 'Paid' : 'Partially Paid',
            verificationStatus: 'verified',
            verifiedBy: user._id,
            verifiedAt: new Date(),
            verificationNotes: adminRemarks || `Approved via Verification Queue (${pDoc.proofCode})`,
            createdBy: pDoc.employee,
          },
        ],
        { session }
      );
      pDoc.payment = payment._id;

      await recalculateInvoiceAndClient(invoice._id, session);
      await calculateCommissionForPayment(payment, session);
      await postScoreLedgerForVerifiedPayment({
        sourceKey: `payment:${String(payment._id)}`,
        employeeId: pDoc.employee,
        application: app,
        payment,
        verificationProof: pDoc,
        grossCredit: pDoc.amount,
        gstPercent: payGstPct,
        serviceDeduction: app?.serviceDeduction ?? svc?.serviceDeduction ?? 0,
        sharedGiven: app?.sharedGiven ?? 0,
        roleTag: app?.paymentTerm || 'Assigned',
        bookingDate: app?.applicationDate || new Date(),
        session,
      });

      if (app) {
        app.verificationStatus = 'Approved';
        app.paymentStatus = newRem === 0 ? 'Paid' : 'Partially Paid';
        await app.save({ session });
      }
    } else if (app) {
      app.verificationStatus = status;
      await app.save({ session });
    }

    await pDoc.save({ session });

    if (app) {
      await ApplicationActivity.create(
        [
          {
            application: app._id,
            actionType: 'updated',
            description: `Verification proof ${pDoc.proofCode} marked as "${status}" by ${user.fullName}${adminRemarks ? ` — ${adminRemarks}` : ''}`,
            performedBy: user._id,
          },
        ],
        { session }
      );
    }

    return pDoc;
  });

  await createNotification({
    recipient: updated.employee,
    type: 'payment_received',
    title: `Payment Proof ${updated.status}`,
    message: `Proof ${updated.proofCode} (${updated.applicationNumber}) was marked ${updated.status}${adminRemarks ? `: ${adminRemarks}` : ''}.`,
    entityType: 'VerificationProof',
    entityId: updated._id,
    actionUrl: '/verification-queue',
    actor: user._id,
  });

  return VerificationProof.findById(updated._id)
    .populate('application', 'applicationId applicationTitle serviceName')
    .populate('employee', 'fullName employeeId')
    .populate('reviewedBy', 'fullName employeeId');
}

async function deleteVerificationProof(id, user) {
  if (user.role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Only Super Admin can delete verification queue records', 403, 'FORBIDDEN');
  }
  if (!mongoose.isValidObjectId(id)) throw new AppError('Invalid verification proof ID', 400, 'INVALID_ID');

  const proof = await VerificationProof.findById(id).lean();
  if (!proof) throw new AppError('Verification proof not found', 404, 'NOT_FOUND');

  await withOptionalTransaction(async (session) => {
    if (proof.payment) {
      const payment = await Payment.findById(proof.payment).session(session).lean();
      await ScoreLedger.deleteMany({ $or: [{ verificationProof: proof._id }, { payment: proof.payment }] }).session(session);
      await Commission.deleteMany({ payment: proof.payment }).session(session);
      await Payment.deleteOne({ _id: proof.payment }).session(session);
      if (payment?.invoice) {
        await recalculateInvoiceAndClient(payment.invoice, session);
      }
    } else {
      await ScoreLedger.deleteMany({ verificationProof: proof._id }).session(session);
    }

    await VerificationProof.deleteOne({ _id: proof._id }).session(session);

    if (proof.application) {
      const remaining = await VerificationProof.find({ application: proof.application })
        .sort({ createdAt: -1 })
        .session(session)
        .lean();
      const nextStatus = remaining[0]?.status || 'Not Submitted';
      await Application.updateOne({ _id: proof.application }, { $set: { verificationStatus: nextStatus } }).session(session);
    }
  });

  return proof;
}

module.exports = {
  submitPaymentProof,
  listVerificationQueue,
  reviewVerificationProof,
  deleteVerificationProof,
};
