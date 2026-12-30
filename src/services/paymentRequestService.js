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
const razorpayService = require('./razorpayService');
const { withOptionalTransaction } = require('../config/db');
const { ROLES } = require('../config/roles');

const PLACEHOLDER_HOST_REGEX = /your-frontend-domain\.com|example\.com|your-domain\.com|localhost\.localdomain/i;
const DEFAULT_PRODUCTION_PORTAL_URL = 'https://crm.fundingbridge.co.in';

function sanitizeOrigin(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed || PLACEHOLDER_HOST_REGEX.test(trimmed)) return '';
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

function getPrimaryClientUrl(requestOrigin = '') {
  const originCandidate = sanitizeOrigin(requestOrigin);
  const envCandidates = String(env.CLIENT_URL || '')
    .split(',')
    .map(sanitizeOrigin)
    .filter(Boolean);

  const isProd = env.NODE_ENV === 'production' || process.env.NODE_ENV === 'production';
  if (isProd) {
    const nonLocalOrigin = originCandidate && !/\/\/localhost|\/\/127\.0\.0\.1/i.test(originCandidate) ? originCandidate : '';
    const nonLocalEnv = envCandidates.find((u) => !/\/\/localhost|\/\/127\.0\.0\.1/i.test(u)) || '';
    return nonLocalOrigin || nonLocalEnv || originCandidate || envCandidates[0] || DEFAULT_PRODUCTION_PORTAL_URL;
  }

  return originCandidate || envCandidates[0] || 'http://localhost:5173';
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function resolveRazorpayMeUrl(rawUrl = DEFAULT_RAZORPAY_PAYMENT_LINK) {
  const trimmed = String(rawUrl || DEFAULT_RAZORPAY_PAYMENT_LINK).trim();
  if (!trimmed) return DEFAULT_RAZORPAY_PAYMENT_LINK;
  // Razorpay.me/@handle rejects query strings like ?amount=... with "Amount not valid".
  if (trimmed.includes('razorpay.me/@')) {
    return trimmed.split('?')[0];
  }
  return trimmed;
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
    `To proceed with ${description || 'your advisory engagement'}${requestId ? ` (Ref: ${requestId})` : ''}, kindly complete your fixed payment of Rs ${formattedAmt} (incl. GST) securely via our official payment link below:`,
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

async function createPaymentRequest(data, user, requestOrigin = '') {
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
  const officialPaymentLink = resolveRazorpayMeUrl(settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK);
  const companyName = settings?.companyProfile?.companyName || 'FundingBridge Business Solutions Private Limited';
  const gatewayMode = settings?.paymentSettings?.paymentGatewayMode || 'direct_razorpay_me';

  const requestId = await nextDailySequenceId('payment_request', 'PR', 6);
  const shouldGenerateLink = data.generateLink !== false;
  const orderId = shouldGenerateLink ? `ord_${crypto.randomBytes(6).toString('hex')}` : '';
  const sig = shouldGenerateLink ? signGatewayPayload(requestId, amount, orderId) : '';
  const lockedPortalUrl = shouldGenerateLink ? `${getPrimaryClientUrl(requestOrigin)}/pay/${requestId}?sig=${sig}` : '';

  let paymentLink = shouldGenerateLink
    ? gatewayMode === 'crm_locked_portal'
      ? lockedPortalUrl
      : officialPaymentLink
    : '';
  let gatewayPaymentLinkId = '';
  let gatewayOrderId = orderId;
  let historyNote = shouldGenerateLink
    ? gatewayMode === 'crm_locked_portal'
      ? `Locked CRM payment portal link generated (${orderId})`
      : `Official Razorpay.me payment link attached (${officialPaymentLink})`
    : 'Saved as Draft';

  const rzpCreds = razorpayService.resolveRazorpayCredentials(settings);
  if (shouldGenerateLink && rzpCreds.enabled && process.env.NODE_ENV !== 'test') {
    try {
      const rzpRes = await razorpayService.createRazorpayPaymentLink(
        {
          amount,
          description: data.description,
          referenceId: requestId,
          customer: {
            name: client.contactPerson || client.clientName,
            email: client.email,
            contact: client.mobile,
          },
          callbackUrl: `${lockedPortalUrl}&paid=1`,
          notes: { requestId, clientId: client.clientId, clientName: client.clientName },
          companyName,
          expireBy: data.expiresAt || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
        rzpCreds
      );
      paymentLink = rzpRes.short_url;
      gatewayPaymentLinkId = rzpRes.id || '';
      if (rzpRes.order_id) gatewayOrderId = rzpRes.order_id;
      historyNote = `Razorpay fixed-amount Payment Link generated (${rzpRes.id})`;
    } catch {
      paymentLink = gatewayMode === 'crm_locked_portal' ? lockedPortalUrl : officialPaymentLink;
    }
  }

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
    gatewayPaymentLinkId,
    gatewayOrderId,
    gatewaySignature: sig,
    linkStatus: shouldGenerateLink ? 'Created' : 'Draft',
    status: shouldGenerateLink ? 'Link Created' : 'Draft',
    expiresAt: data.expiresAt ? new Date(data.expiresAt) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    history: [
      {
        status: shouldGenerateLink ? 'Link Created' : 'Draft',
        note: historyNote,
        actor: user._id,
        at: new Date(),
      },
    ],
  });

  return pr;
}

async function generateGatewayLink(id, user, requestOrigin = '') {
  const pr = await PaymentRequest.findById(id);
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await assertRecordAccess(user, pr.employee);

  if (pr.status === 'Paid') throw new AppError('Request is already paid', 400, 'ALREADY_PAID');

  const [settings, clientDoc, empDoc] = await Promise.all([
    Setting.findOne({ key: 'global' }).lean(),
    Client.findById(pr.client).select('contactPerson clientName email mobile clientId').lean(),
    User.findById(pr.employee).select('fullName').lean(),
  ]);
  const companyName = settings?.companyProfile?.companyName || 'FundingBridge Business Solutions Private Limited';
  const officialPaymentLink = resolveRazorpayMeUrl(settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK);
  const gatewayMode = settings?.paymentSettings?.paymentGatewayMode || 'direct_razorpay_me';

  const orderId = `ord_${crypto.randomBytes(6).toString('hex')}`;
  const sig = signGatewayPayload(pr.requestId, pr.amount, orderId);
  const lockedPortalUrl = `${getPrimaryClientUrl(requestOrigin)}/pay/${pr.requestId}?sig=${sig}`;
  let resolvedLink = gatewayMode === 'crm_locked_portal' ? lockedPortalUrl : officialPaymentLink;

  const rzpCreds = razorpayService.resolveRazorpayCredentials(settings);
  if (rzpCreds.enabled && process.env.NODE_ENV !== 'test') {
    try {
      const rzpRes = await razorpayService.createRazorpayPaymentLink(
        {
          amount: pr.amount,
          description: pr.description,
          referenceId: pr.requestId,
          customer: {
            name: clientDoc?.contactPerson || pr.clientName,
            email: clientDoc?.email,
            contact: clientDoc?.mobile,
          },
          callbackUrl: `${lockedPortalUrl}&paid=1`,
          notes: { requestId: pr.requestId, clientId: clientDoc?.clientId || '', clientName: pr.clientName },
          companyName,
        },
        rzpCreds
      );
      resolvedLink = rzpRes.short_url;
      pr.gatewayPaymentLinkId = rzpRes.id || '';
    } catch {
      resolvedLink = gatewayMode === 'crm_locked_portal' ? lockedPortalUrl : officialPaymentLink;
    }
  }

  pr.gatewayProvider = 'razorpay';
  pr.gatewayOrderId = orderId;
  pr.gatewaySignature = sig;
  pr.paymentLink = resolvedLink;
  pr.greetingMessage = buildPaymentGreetingMessage({
    clientName: clientDoc?.clientName || pr.clientName,
    contactPerson: clientDoc?.contactPerson || '',
    amount: pr.amount,
    description: pr.description,
    requestId: pr.requestId,
    paymentLink: resolvedLink,
    employeeName: empDoc?.fullName || user.fullName,
    companyName,
    customTemplate: settings?.paymentSettings?.paymentGreetingTemplate || '',
  });
  pr.linkStatus = 'Created';
  pr.status = 'Link Created';
  pr.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  pr.history.push({ status: 'Link Created', note: `Fixed-amount payment link generated (${orderId})`, actor: user._id });
  await pr.save();
  return pr;
}

async function listPaymentRequests(queryParams, user, requestOrigin = '') {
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

  const primaryClientUrl = getPrimaryClientUrl(requestOrigin);
  const companyName = settings?.companyProfile?.companyName || 'FundingBridge Business Solutions Private Limited';
  const customTemplate = settings?.paymentSettings?.paymentGreetingTemplate || '';
  const officialPaymentLink = resolveRazorpayMeUrl(settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK);
  const gatewayMode = settings?.paymentSettings?.paymentGatewayMode || 'direct_razorpay_me';
  const isApiMode = gatewayMode === 'razorpay_api';

  return items.map((item) => {
    const sig = item.gatewaySignature || signGatewayPayload(item.requestId, item.amount, item.gatewayOrderId || '');
    const isPlaceholderUrl =
      Boolean(item.paymentLink) &&
      (PLACEHOLDER_HOST_REGEX.test(item.paymentLink) ||
        (env.NODE_ENV === 'production' && /\/\/localhost/i.test(item.paymentLink)));
    const hasRazorpayAmountQuery = Boolean(item.paymentLink && item.paymentLink.includes('razorpay.me/@') && item.paymentLink.includes('?'));
    const isThirdPartyRzpLink = !isApiMode && Boolean(item.paymentLink && item.paymentLink.includes('rzp.io/'));
    const isPortalUrl = Boolean(item.paymentLink && item.paymentLink.includes('/pay/'));
    const isLegacyOrder = Boolean(item.paymentLink && item.paymentLink.includes('order='));

    let resolvedLink = '';
    if (item.linkStatus !== 'Draft') {
      if (isApiMode) {
        resolvedLink =
          item.paymentLink && !isPlaceholderUrl && !hasRazorpayAmountQuery && !isLegacyOrder
            ? item.paymentLink
            : officialPaymentLink;
      } else if (gatewayMode === 'crm_locked_portal') {
        const hasValidPortal =
          item.paymentLink &&
          isPortalUrl &&
          !isPlaceholderUrl &&
          !isThirdPartyRzpLink &&
          !isLegacyOrder;
        resolvedLink = hasValidPortal ? item.paymentLink : `${primaryClientUrl}/pay/${item.requestId}?sig=${sig}`;
      } else {
        // Default: direct_razorpay_me — always use clean official https://razorpay.me/@fundingbridgebusinesssolution
        resolvedLink = officialPaymentLink;
      }
    }

    const linkChanged = resolvedLink && item.paymentLink !== resolvedLink;
    const needsGreetingRebuild =
      !item.greetingMessage ||
      isPlaceholderUrl ||
      hasRazorpayAmountQuery ||
      isThirdPartyRzpLink ||
      linkChanged;
    const resolvedGreeting =
      item.linkStatus !== 'Draft'
        ? (!needsGreetingRebuild && item.greetingMessage) ||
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

async function verifyPublicSignature(pr, sig) {
  const expectedStored = pr.gatewaySignature;
  const expectedComputed = signGatewayPayload(pr.requestId, pr.amount, pr.gatewayOrderId || '');
  if (!sig || (sig !== expectedStored && sig !== expectedComputed)) {
    throw new AppError('Invalid or tampered payment link signature', 401, 'INVALID_PAYMENT_SIGNATURE');
  }
}

async function getPublicPaymentRequest(requestId, sig) {
  await expireStaleRequests();
  const pr = await PaymentRequest.findOne({ requestId })
    .populate('client', 'clientName contactPerson email mobile')
    .lean();
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await verifyPublicSignature(pr, sig);

  const settings = await Setting.findOne({ key: 'global' }).lean();
  const cp = settings?.companyProfile || {};
  const bank = cp.bankDetails || {};
  const rzpCreds = razorpayService.resolveRazorpayCredentials(settings);
  const baseHandle = resolveRazorpayMeUrl(settings?.paymentSettings?.razorpayPaymentLink || DEFAULT_RAZORPAY_PAYMENT_LINK);
  const razorpayMeFallbackUrl = baseHandle.includes('pages.razorpay.com/')
    ? `${baseHandle}${baseHandle.includes('?') ? '&' : '?'}amount=${pr.amount}`
    : baseHandle;

  return {
    requestId: pr.requestId,
    clientName: pr.client?.clientName || pr.clientName,
    contactPerson: pr.client?.contactPerson || '',
    description: pr.description,
    baseAmount: pr.baseAmount,
    discountAmount: pr.discountAmount,
    gstPercent: pr.gstPercent,
    gstAmount: pr.gstAmount,
    amount: pr.amount,
    status: pr.status,
    paidAt: pr.paidAt,
    expiresAt: pr.expiresAt,
    amountLocked: true,
    razorpayApiEnabled: rzpCreds.enabled,
    razorpayKeyId: rzpCreds.enabled ? rzpCreds.keyId : '',
    razorpayMeFallbackUrl,
    companyProfile: {
      companyName: cp.companyName || 'FundingBridge Business Solutions Private Limited',
      address: cp.address || '',
      phone: cp.phone || '',
      email: cp.email || '',
    },
    bankDetails: {
      accountName: bank.accountName || 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED',
      bankName: bank.bankName || 'IDFC FIRST',
      accountNumber: bank.accountNumber || '88881110051',
      ifsc: bank.ifsc || 'IDFB0021424',
      branch: bank.branch || 'GHAZIABAD - INDIRAPURAM 2 BRANCH',
      upiId: bank.upiId || 'fundingbridge@idfcbank',
    },
  };
}

async function createPublicRazorpayOrder(requestId, sig) {
  const pr = await PaymentRequest.findOne({ requestId });
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await verifyPublicSignature(pr, sig);
  if (pr.status === 'Paid') throw new AppError('This payment request is already paid', 400, 'ALREADY_PAID');
  if (['Cancelled', 'Expired'].includes(pr.status)) {
    throw new AppError(`This payment request is ${pr.status.toLowerCase()}`, 400, 'LINK_INACTIVE');
  }

  const [settings, clientDoc] = await Promise.all([
    Setting.findOne({ key: 'global' }).lean(),
    Client.findById(pr.client).select('clientName contactPerson email mobile').lean(),
  ]);
  const rzpCreds = razorpayService.resolveRazorpayCredentials(settings);
  if (!rzpCreds.enabled) {
    throw new AppError('Online Razorpay Checkout requires Razorpay API keys in Settings', 400, 'RAZORPAY_NOT_CONFIGURED');
  }

  const order = await razorpayService.createRazorpayOrder(
    {
      amount: pr.amount,
      receipt: pr.requestId,
      notes: { requestId: pr.requestId, clientName: pr.clientName },
    },
    rzpCreds
  );
  pr.gatewayOrderId = order.id;
  pr.gatewaySignature = signGatewayPayload(pr.requestId, pr.amount, order.id);
  await pr.save();

  return {
    keyId: rzpCreds.keyId,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency || 'INR',
    prefill: {
      name: clientDoc?.contactPerson || pr.clientName,
      email: clientDoc?.email || '',
      contact: clientDoc?.mobile || '',
    },
    sig: pr.gatewaySignature,
  };
}

async function verifyPublicRazorpayPayment({ requestId, sig, razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const pr = await PaymentRequest.findOne({ requestId });
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await verifyPublicSignature(pr, sig);
  if (pr.status === 'Paid') return pr;

  const settings = await Setting.findOne({ key: 'global' }).lean();
  const rzpCreds = razorpayService.resolveRazorpayCredentials(settings);
  const valid = razorpayService.verifyRazorpayPaymentSignature(
    { orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature },
    rzpCreds.keySecret
  );
  if (!valid) {
    throw new AppError('Razorpay payment verification failed', 401, 'INVALID_RAZORPAY_SIGNATURE');
  }

  return settlePaymentRequest({
    requestId: pr.requestId,
    gatewayPaymentId: razorpay_payment_id,
    signature: signGatewayPayload(pr.requestId, pr.amount, pr.gatewayOrderId),
    notes: 'Verified via Razorpay Checkout signature',
  });
}

async function handleRazorpayWebhook(headers, body) {
  // Support Razorpay official webhook events (payment_link.paid / payment.captured) when x-razorpay-signature is present
  const rzpSig = headers['x-razorpay-signature'];
  if (rzpSig) {
    const settings = await Setting.findOne({ key: 'global' }).lean();
    const creds = razorpayService.resolveRazorpayCredentials(settings);
    if (!razorpayService.verifyRazorpayWebhookSignature(body, rzpSig, creds.webhookSecret || creds.keySecret)) {
      throw new AppError('Invalid Razorpay webhook signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
    }
    const plEntity = body?.payload?.payment_link?.entity;
    const payEntity = body?.payload?.payment?.entity;
    const referenceId = plEntity?.reference_id || payEntity?.notes?.requestId;
    const plId = plEntity?.id;
    const prDoc = referenceId
      ? await PaymentRequest.findOne({ requestId: referenceId })
      : plId
        ? await PaymentRequest.findOne({ gatewayPaymentLinkId: plId })
        : null;
    if (!prDoc) throw new AppError('Matching payment request not found', 404, 'NOT_FOUND');

    return settlePaymentRequest({
      requestId: prDoc.requestId,
      gatewayPaymentId: payEntity?.id || plId || 'RZP-WEBHOOK',
      signature: signGatewayPayload(prDoc.requestId, prDoc.amount, prDoc.gatewayOrderId),
      notes: `Settled automatically via Razorpay webhook (${body.event})`,
    });
  }

  const { requestId, gatewayPaymentId, signature } = body || {};
  return settlePaymentRequest({ requestId, gatewayPaymentId, signature });
}

async function deletePaymentRequest(id, user) {
  if (user.role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Only Super Admin can delete payment requests', 403, 'FORBIDDEN');
  }
  if (!mongoose.isValidObjectId(id)) throw new AppError('Invalid payment request ID', 400, 'INVALID_ID');
  const pr = await PaymentRequest.findById(id).lean();
  if (!pr) throw new AppError('Payment request not found', 404, 'NOT_FOUND');
  await PaymentRequest.deleteOne({ _id: pr._id });
  return pr;
}

module.exports = {
  createPaymentRequest,
  generateGatewayLink,
  listPaymentRequests,
  cancelPaymentRequest,
  deletePaymentRequest,
  settlePaymentRequest,
  getPublicPaymentRequest,
  createPublicRazorpayOrder,
  verifyPublicRazorpayPayment,
  handleRazorpayWebhook,
};
