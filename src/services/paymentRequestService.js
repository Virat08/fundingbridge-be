const crypto = require('crypto');
const mongoose = require('mongoose');
const PaymentRequest = require('../models/PaymentRequest');
const Client = require('../models/Client');
const Application = require('../models/Application');
const Service = require('../models/Service');
const Invoice = require('../models/Invoice');
const Payment = require('../models/Payment');
const Setting = require('../models/Setting');
const User = require('../models/User');
const env = require('../config/env');

const DEFAULT_RAZORPAY_PAYMENT_LINK = 'https://razorpay.me/@fundingbridgebusinesssolution';
const { AppError } = require('../middleware/errorHandler');
const { buildOwnershipScope, assertRecordAccess } = require('../middleware/rbac');
const { nextDailySequenceId, nextSequenceId } = require('../utils/idGenerator');
const { recalculateInvoiceAndClient } = require('./financeService');
const { calculateCommissionForPayment } = require('./commissionService');
const { postScoreLedgerForVerifiedPayment } = require('./scoreLedgerService');
const { createNotification } = require('./notificationService');
const { createClient } = require('./clientService');
const { withOptionalTransaction } = require('../config/db');
const { ROLES } = require('../config/roles');

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function signGatewayPayload(requestId, amount, orderId) {
  return crypto
    .createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(`${requestId}|${amount}|${orderId}`)
    .digest('hex')
    .slice(0, 24);
}

function buildPaymentGreetingMessage({
  clientName = '',
  contactPerson = '',
  amount = 0,
  description = '',
  requestId = '',
  paymentLink = DEFAULT_RAZORPAY_PAYMENT_LINK,
  employeeName = '',
  companyName = 'FundingBridge Business Solutions Private Limited',
  customTemplate = '',
}) {
  const addressee = contactPerson || clientName || 'Valued Client';
  const formattedAmt = Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const activeLink = paymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK;
  const sender = employeeName || 'FundingBridge Advisory Team';

  if (customTemplate && customTemplate.trim()) {
    return customTemplate
      .replace(/\{\{clientName\}\}/g, addressee)
      .replace(/\{\{company\}\}/g, clientName || addressee)
      .replace(/\{\{amount\}\}/g, `Rs ${formattedAmt}`)
      .replace(/\{\{description\}\}/g, description || 'Consultancy Services')
      .replace(/\{\{requestId\}\}/g, requestId || '')
      .replace(/\{\{paymentLink\}\}/g, activeLink)
      .replace(/\{\{employeeName\}\}/g, sender)
      .trim();
  }

  return [
    `Dear ${addressee},`,
    '',
    `Greetings from ${companyName}!`,
    '',
    'Thank you for choosing us as your trusted business funding and advisory partner.',
    '',
    `To proceed with ${description || 'your advisory engagement'}${requestId ? ` (Ref: ${requestId})` : ''}, kindly complete your payment of Rs ${formattedAmt} (incl. GST) securely via our official Razorpay payment link below:`,
    '',
    `Pay Now: ${activeLink}`,
    '',
    'Once completed, please share the transaction reference number or payment screenshot so our team can verify it promptly, issue your receipt, and prioritize your application.',
    '',
    'Warm regards,',
    sender,
    companyName,
    'https://fundingbridge.co.in/',
  ].join('\n');
}

async function expireStaleRequests() {
  await PaymentRequest.updateMany(
    {
      status: { $in: ['Created', 'Link Created'] },
      expiresAt: { $lt: new Date() },
    },
    { $set: { status: 'Expired', linkStatus: 'Expired' } }
  );
}

async function createPaymentRequest(data, user) {
  let client = null;
  if (data.clientId && mongoose.isValidObjectId(data.clientId)) {
    client = await Client.findById(data.clientId);
    if (!client) throw new AppError('Client not found', 404, 'CLIENT_NOT_FOUND');
    await assertRecordAccess(user, client.assignedTo);
  } else if (data.newClient) {
    client = await createClient(data.newClient, user);
  } else {
    throw new AppError('Client or New Client details are required', 400, 'CLIENT_REQUIRED');
  }

  let app = null;
  if (data.applicationId && mongoose.isValidObjectId(data.applicationId)) {
    app = await Application.findById(data.applicationId);
    if (!app) throw new AppError('Application not found', 404, 'APP_NOT_FOUND');
    await assertRecordAccess(user, app.assignedTo, app.teamMembers);
  }

  let svc = null;
  if (data.serviceId && mongoose.isValidObjectId(data.serviceId)) {
    svc = await Service.findById(data.serviceId).lean();
  } else if (app?.service) {
    svc = await Service.findById(app.service).lean();
  }

  const baseAmount = round2(data.baseAmount ?? (svc ? svc.basePrice : data.amount));
  const discountAmount = round2(data.discountAmount || 0);

  // Enforce Admin discount permission limits for Sales Executives / Managers
  if (svc && discountAmount > 0 && ![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role)) {
    const maxAllowedDiscount = round2((baseAmount * (svc.maxDiscountPercent ?? 10)) / 100);
    if (discountAmount > maxAllowedDiscount + 0.01) {
      throw new AppError(
        `Discount INR ${discountAmount} exceeds Admin-permitted max (${svc.maxDiscountPercent ?? 10}% = INR ${maxAllowedDiscount}) for ${svc.name}`,
        403,
        'DISCOUNT_LIMIT_EXCEEDED'
      );
    }
  }

  const gstPercent = Number(data.gstPercent ?? (svc ? svc.gstPercent : 18));
  const taxable = Math.max(0, round2(baseAmount - discountAmount));
  const gstAmount = round2((taxable * gstPercent) / 100);
  const amount = data.amount ? round2(data.amount) : round2(taxable + gstAmount);

  if (amount < 1) throw new AppError('Payable amount must be at least INR 1', 400, 'INVALID_AMOUNT');

  const [settings, assignedEmp] = await Promise.all([
    Setting.findOne({ key: 'global' }).lean(),
    User.findById(client.assignedTo || user._id).select('fullName').lean(),
  ]);
  const officialPaymentLink = settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK;
  const companyName = settings?.companyProfile?.companyName || 'FundingBridge Business Solutions Private Limited';

  const requestId = await nextDailySequenceId('payment_request', 'PR', 6);
  const shouldGenerateLink = data.generateLink !== false;
  const orderId = shouldGenerateLink ? `ord_${crypto.randomBytes(6).toString('hex')}` : '';
  const sig = shouldGenerateLink ? signGatewayPayload(requestId, amount, orderId) : '';
  const paymentLink = shouldGenerateLink ? officialPaymentLink : '';
  const greetingMessage = shouldGenerateLink
    ? buildPaymentGreetingMessage({
        clientName: client.clientName,
        contactPerson: client.contactPerson,
        amount,
        description: data.description,
        requestId,
        paymentLink,
        employeeName: assignedEmp?.fullName || user.fullName,
        companyName,
        customTemplate: settings?.paymentSettings?.paymentGreetingTemplate || '',
      })
    : '';

  const pr = await PaymentRequest.create({
    requestId,
    description: data.description,
    client: client._id,
    clientName: client.clientName,
    application: app ? app._id : null,
    service: svc ? svc._id : null,
    schemes: Array.isArray(data.schemes) ? data.schemes.map((s) => String(s).trim()).filter(Boolean) : [],
    schemeName: Array.isArray(data.schemes) && data.schemes.length > 0 ? data.schemes.join(', ') : data.schemeName || '',
    employee: client.assignedTo || user._id,
    baseAmount,
    discountAmount,
    gstPercent,
    gstAmount,
    amount,
    paymentLink,
    greetingMessage,
    gatewayProvider: 'razorpay',
    gatewayOrderId: orderId,
    gatewaySignature: sig,
    linkStatus: shouldGenerateLink ? 'Created' : 'Draft',
    status: shouldGenerateLink ? 'Link Created' : 'Draft',
    expiresAt: data.expiresAt ? new Date(data.expiresAt) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    history: [
      {
        status: shouldGenerateLink ? 'Link Created' : 'Draft',
        note: shouldGenerateLink ? `Razorpay payment link generated (${orderId})` : 'Saved as Draft',
        actor: user._id,
        at: new Date(),
      },
    ],
  });

  return pr;
}

async function generateGatewayLink(id, user) {
  const pr = await PaymentRequest.findById(id);
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, pr.employee);

  if (pr.status === 'Paid') throw new AppError('Request is already paid', 400, 'ALREADY_PAID');

  const [settings, clientDoc, empDoc] = await Promise.all([
    Setting.findOne({ key: 'global' }).lean(),
    Client.findById(pr.client).select('contactPerson clientName').lean(),
    User.findById(pr.employee).select('fullName').lean(),
  ]);
  const officialPaymentLink = settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK;
  const companyName = settings?.companyProfile?.companyName || 'FundingBridge Business Solutions Private Limited';

  const orderId = `ord_${crypto.randomBytes(6).toString('hex')}`;
  const sig = signGatewayPayload(pr.requestId, pr.amount, orderId);
  pr.gatewayProvider = 'razorpay';
  pr.gatewayOrderId = orderId;
  pr.gatewaySignature = sig;
  pr.paymentLink = officialPaymentLink;
  pr.greetingMessage = buildPaymentGreetingMessage({
    clientName: clientDoc?.clientName || pr.clientName,
    contactPerson: clientDoc?.contactPerson || '',
    amount: pr.amount,
    description: pr.description,
    requestId: pr.requestId,
    paymentLink: officialPaymentLink,
    employeeName: empDoc?.fullName || user.fullName,
    companyName,
    customTemplate: settings?.paymentSettings?.paymentGreetingTemplate || '',
  });
  pr.linkStatus = 'Created';
  pr.status = 'Link Created';
  pr.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  pr.history.push({ status: 'Link Created', note: `Razorpay payment link generated (${orderId})`, actor: user._id });
  await pr.save();
  return pr;
}

async function listPaymentRequests(queryParams, user) {
  await expireStaleRequests();
  const scope = await buildOwnershipScope(user, 'employee');
  const filter = { ...scope };
  if (queryParams.status) filter.status = queryParams.status;
  if (queryParams.search) {
    const rx = new RegExp(queryParams.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ requestId: rx }, { description: rx }, { clientName: rx }];
  }

  const [items, settings] = await Promise.all([
    PaymentRequest.find(filter)
      .populate('client', 'clientId clientName contactPerson mobile email')
      .populate('application', 'applicationId applicationTitle')
      .populate('employee', 'fullName employeeId')
      .sort({ createdAt: -1 })
      .lean(),
    Setting.findOne({ key: 'global' }).lean(),
  ]);

  const officialPaymentLink = settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK;
  const companyName = settings?.companyProfile?.companyName || 'FundingBridge Business Solutions Private Limited';
  const customTemplate = settings?.paymentSettings?.paymentGreetingTemplate || '';

  return items.map((item) => {
    const isLegacyInternal = !item.paymentLink || item.paymentLink.includes('/pay/PR-');
    const resolvedLink = item.linkStatus !== 'Draft' ? officialPaymentLink : '';
    const resolvedGreeting =
      item.linkStatus !== 'Draft'
        ? (!isLegacyInternal && item.greetingMessage) ||
          buildPaymentGreetingMessage({
            clientName: item.client?.clientName || item.clientName,
            contactPerson: item.client?.contactPerson || '',
            amount: item.amount,
            description: item.description,
            requestId: item.requestId,
            paymentLink: resolvedLink,
            employeeName: item.employee?.fullName || '',
            companyName,
            customTemplate,
          })
        : '';
    return {
      ...item,
      paymentLink: resolvedLink,
      greetingMessage: resolvedGreeting,
      gatewayProvider: resolvedLink ? 'razorpay' : item.gatewayProvider,
    };
  });
}

async function cancelPaymentRequest(id, user) {
  const pr = await PaymentRequest.findById(id);
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, pr.employee);
  if (pr.status === 'Paid') throw new AppError('Cannot cancel a paid request', 400, 'ALREADY_PAID');

  pr.status = 'Cancelled';
  pr.linkStatus = 'Cancelled';
  pr.history.push({ status: 'Cancelled', note: 'Cancelled by user', actor: user._id });
  await pr.save();
  return pr;
}

/**
 * Trusted settlement: ONLY via verified gateway webhook signature OR Admin/Super Admin reconciliation.
 * Sales Executives CANNOT call this endpoint.
 */
async function settlePaymentRequest({ requestId, gatewayPaymentId, signature, adminUser = null, notes = '' }) {
  const pr = await PaymentRequest.findOne(
    mongoose.isValidObjectId(requestId) ? { _id: requestId } : { requestId }
  );
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');

  if (!adminUser) {
    const expected = signGatewayPayload(pr.requestId, pr.amount, pr.gatewayOrderId);
    if (!signature || signature !== expected) {
      throw new AppError('Invalid payment gateway webhook signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
    }
  } else if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(adminUser.role)) {
    throw new AppError('Only Admin or Super Admin can reconcile payment requests', 403, 'FORBIDDEN');
  }

  if (pr.status === 'Paid') return pr;

  const settled = await withOptionalTransaction(async (session) => {
    const prDoc = await PaymentRequest.findById(pr._id).session(session);
    const client = await Client.findById(prDoc.client).session(session);
    const app = prDoc.application ? await Application.findById(prDoc.application).session(session) : null;
    const svc = prDoc.service ? await Service.findById(prDoc.service).session(session).lean() : null;

    let invoice = prDoc.invoice ? await Invoice.findById(prDoc.invoice).session(session) : null;
    if (!invoice && client) {
      const invoiceNumber = await nextSequenceId('invoice', 'FB-INV', 4, session);
      const taxable = round2(prDoc.amount - prDoc.gstAmount);
      const [inv] = await Invoice.create(
        [
          {
            invoiceNumber,
            client: client._id,
            clientName: client.clientName,
            clientGstin: client.gstin || '',
            application: app?._id || null,
            assignedTo: prDoc.employee,
            items: [
              {
                service: svc?._id || null,
                description: prDoc.description,
                quantity: 1,
                unitPrice: taxable,
                gstPercent: prDoc.gstPercent,
                taxableAmount: taxable,
                gstAmount: prDoc.gstAmount,
                lineTotal: prDoc.amount,
              },
            ],
            subtotal: taxable,
            gstType: 'CGST_SGST',
            cgstAmount: round2(prDoc.gstAmount / 2),
            sgstAmount: round2(prDoc.gstAmount - round2(prDoc.gstAmount / 2)),
            igstAmount: 0,
            totalGstAmount: prDoc.gstAmount,
            totalAmount: prDoc.amount,
            paidAmount: 0,
            remainingAmount: prDoc.amount,
            dueDate: new Date(),
            status: 'Pending',
            createdBy: adminUser?._id || prDoc.employee,
          },
        ],
        { session }
      );
      invoice = inv;
      prDoc.invoice = invoice._id;
    }

    const paymentId = await nextSequenceId('payment', 'FB-PAY', 4, session);
    const newRem = Math.max(0, round2(invoice.remainingAmount - prDoc.amount));
    const [payment] = await Payment.create(
      [
        {
          paymentId,
          client: prDoc.client,
          clientName: prDoc.clientName,
          invoice: invoice._id,
          invoiceNumber: invoice.invoiceNumber,
          service: svc?._id || null,
          serviceName: svc?.name || prDoc.description,
          totalAgreedAmount: invoice.totalAmount,
          gstAmount: invoice.totalGstAmount,
          amountReceived: prDoc.amount,
          remainingAmount: newRem,
          paymentDate: new Date(),
          paymentMode: 'Razorpay',
          transactionReference: gatewayPaymentId || `GW-${prDoc.gatewayOrderId}`,
          assignedTo: prDoc.employee,
          paymentStatus: newRem === 0 ? 'Paid' : 'Partially Paid',
          verificationStatus: 'verified',
          verifiedBy: adminUser?._id || null,
          verifiedAt: new Date(),
          verificationNotes: adminUser ? `Reconciled by ${adminUser.fullName}` : 'Verified Gateway Webhook',
          createdBy: prDoc.employee,
        },
      ],
      { session }
    );

    await recalculateInvoiceAndClient(invoice._id, session);
    await calculateCommissionForPayment(payment, session);
    await postScoreLedgerForVerifiedPayment({
      sourceKey: `payment:${String(payment._id)}`,
      employeeId: prDoc.employee,
      application: app,
      payment,
      grossCredit: prDoc.amount,
      gstPercent: prDoc.gstPercent,
      serviceDeduction: app?.serviceDeduction ?? svc?.serviceDeduction ?? 0,
      sharedGiven: app?.sharedGiven ?? 0,
      roleTag: app?.paymentTerm || 'Payment Link',
      bookingDate: app?.applicationDate || prDoc.createdAt,
      session,
    });

    if (app) {
      app.paymentStatus = newRem === 0 ? 'Paid' : 'Partially Paid';
      app.verificationStatus = 'Approved';
      await app.save({ session });
    }

    prDoc.status = 'Paid';
    prDoc.linkStatus = 'Paid';
    prDoc.paidAt = new Date();
    prDoc.gatewayPaymentId = gatewayPaymentId || `pay_${crypto.randomBytes(6).toString('hex')}`;
    prDoc.verifiedByAdmin = adminUser?._id || null;
    prDoc.reconciliationNotes = notes;
    prDoc.history.push({
      status: 'Paid',
      note: adminUser ? `Reconciled by ${adminUser.fullName}` : `Gateway webhook settled (${prDoc.gatewayPaymentId})`,
      actor: adminUser?._id || null,
    });
    await prDoc.save({ session });

    return prDoc;
  });

  await createNotification({
    recipient: settled.employee,
    type: 'payment_received',
    title: 'Payment Request Paid',
    message: `Payment Request ${settled.requestId} (${settled.clientName}, INR ${settled.amount}) has been verified as Paid.`,
    entityType: 'PaymentRequest',
    entityId: settled._id,
    actionUrl: '/payment-requests',
    actor: adminUser?._id || null,
  });

  return settled;
}

module.exports = {
  createPaymentRequest,
  generateGatewayLink,
  listPaymentRequests,
  cancelPaymentRequest,
  settlePaymentRequest,
};
