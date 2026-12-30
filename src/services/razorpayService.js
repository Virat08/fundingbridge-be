const crypto = require('crypto');
const env = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

function resolveRazorpayCredentials(settings = null) {
  const ps = settings?.paymentSettings || {};
  const mode = ps.paymentGatewayMode || 'direct_razorpay_me';
  // Prefer Settings credentials over .env so stale/third-party .env keys cannot hijack checkout;
  // and ONLY activate Direct Razorpay API when Super Admin explicitly selects 'razorpay_api' mode.
  const keyId = ps.razorpayKeyId || env.RAZORPAY_KEY_ID || '';
  const keySecret = ps.razorpayKeySecret || env.RAZORPAY_KEY_SECRET || '';
  const webhookSecret = ps.razorpayWebhookSecret || env.RAZORPAY_WEBHOOK_SECRET || '';
  const hasCreds = Boolean(keyId && keySecret);
  return {
    mode,
    keyId: String(keyId).trim(),
    keySecret: String(keySecret).trim(),
    webhookSecret: String(webhookSecret).trim(),
    hasCreds,
    enabled: mode === 'razorpay_api' && hasCreds,
  };
}

function authHeader(keyId, keySecret) {
  const token = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  return `Basic ${token}`;
}

/**
 * Creates a strictly fixed-amount Razorpay Standard Payment Link (accept_partial: false).
 * Returns { id, short_url, order_id, status } where the client CANNOT alter the amount.
 */
async function createRazorpayPaymentLink(
  { amount, description, referenceId, customer = {}, callbackUrl = '', notes = {}, expireBy = null, companyName = 'FundingBridge Business Solutions Private Limited' },
  creds
) {
  if (!creds?.enabled) {
    throw new AppError('Razorpay API credentials are not configured', 400, 'RAZORPAY_NOT_CONFIGURED');
  }
  const amountPaise = Math.round(Number(amount || 0) * 100);
  if (amountPaise < 100) {
    throw new AppError('Razorpay payment link minimum is INR 1.00', 400, 'INVALID_AMOUNT');
  }

  const digits = String(customer.contact || '').replace(/\D/g, '').slice(-10);
  const payload = {
    amount: amountPaise,
    currency: 'INR',
    accept_partial: false,
    reference_id: referenceId,
    description: String(description || `FundingBridge Payment (${referenceId})`).slice(0, 200),
    customer: {
      name: String(customer.name || 'Client').slice(0, 100),
      ...(customer.email ? { email: String(customer.email).trim() } : {}),
      ...(digits.length === 10 ? { contact: `+91${digits}` } : {}),
    },
    notify: {
      sms: digits.length === 10,
      email: Boolean(customer.email),
    },
    reminder_enable: true,
    notes,
    options: {
      checkout: {
        name: companyName,
      },
    },
    ...(expireBy ? { expire_by: Math.floor(new Date(expireBy).getTime() / 1000) } : {}),
    ...(callbackUrl ? { callback_url: callbackUrl, callback_method: 'get' } : {}),
  };

  const resp = await fetch('https://api.razorpay.com/v1/payment_links', {
    method: 'POST',
    headers: {
      Authorization: authHeader(creds.keyId, creds.keySecret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.short_url) {
    const msg = data?.error?.description || data?.error?.reason || 'Razorpay payment link API failed';
    throw new AppError(msg, 502, 'RAZORPAY_API_ERROR');
  }
  return data;
}

/**
 * Creates a locked-amount Razorpay Order for Standard Checkout modal on /pay/:requestId.
 */
async function createRazorpayOrder({ amount, receipt, notes = {} }, creds) {
  if (!creds?.enabled) {
    throw new AppError('Razorpay API credentials are not configured', 400, 'RAZORPAY_NOT_CONFIGURED');
  }
  const amountPaise = Math.round(Number(amount || 0) * 100);
  const resp = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: authHeader(creds.keyId, creds.keySecret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: String(receipt || '').slice(0, 40),
      notes,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.id) {
    const msg = data?.error?.description || 'Failed to create Razorpay order';
    throw new AppError(msg, 502, 'RAZORPAY_ORDER_ERROR');
  }
  return data;
}

function verifyRazorpayPaymentSignature({ orderId, paymentId, signature }, keySecret) {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
  } catch {
    return false;
  }
}

function verifyRazorpayWebhookSignature(payloadBody, signature, webhookSecret) {
  if (!signature || !webhookSecret) return false;
  const serialized = typeof payloadBody === 'string' ? payloadBody : JSON.stringify(payloadBody || {});
  const expected = crypto.createHmac('sha256', webhookSecret).update(serialized).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
  } catch {
    return false;
  }
}

module.exports = {
  resolveRazorpayCredentials,
  createRazorpayPaymentLink,
  createRazorpayOrder,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
};
