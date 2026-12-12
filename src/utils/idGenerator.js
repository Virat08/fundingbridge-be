const Counter = require('../models/Counter');
const { toISTDateKey } = require('./dateUtils');

async function nextSequenceId(key, prefix, pad = 4, session = null) {
  const year = new Date().getFullYear();
  const counterKey = `${key}_${year}`;
  const doc = await Counter.findOneAndUpdate(
    { _id: counterKey },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session }
  );
  return `${prefix}-${year}-${String(doc.seq).padStart(pad, '0')}`;
}

/**
 * Generates date-stamped IDs like APP-20261208-0001 or PR-20261208-000001
 */
async function nextDailySequenceId(key, prefix, pad = 4, session = null) {
  const dateCompact = toISTDateKey(new Date()).replace(/-/g, '');
  const counterKey = `${key}_${dateCompact}`;
  const doc = await Counter.findOneAndUpdate(
    { _id: counterKey },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session }
  );
  return `${prefix}-${dateCompact}-${String(doc.seq).padStart(pad, '0')}`;
}

/**
 * Generates sequential Indian FY invoice numbers:
 *   Proforma Invoice -> FB/PI/2026-27/0001
 *   Tax Invoice      -> FB/TI/2026-27/0001
 *   Credit Note      -> FB/CN/2026-27/0001
 */
async function nextFiscalInvoiceNumber(invoiceType = 'Proforma Invoice', customPrefix = '', session = null) {
  const istKey = toISTDateKey(new Date());
  const [yr, mo] = istKey.split('-').map(Number);
  const fyStart = mo >= 4 ? yr : yr - 1;
  const fyLabel = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;

  const defaultPrefix =
    invoiceType === 'Tax Invoice'
      ? 'FB/TI'
      : invoiceType === 'Credit Note'
        ? 'FB/CN'
        : 'FB/PI';
  const prefix = (customPrefix || defaultPrefix).replace(/\/+$/, '');
  const counterKey = `inv_${prefix}_${fyLabel}`;
  const doc = await Counter.findOneAndUpdate(
    { _id: counterKey },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session }
  );
  return `${prefix}/${fyLabel}/${String(doc.seq).padStart(4, '0')}`;
}

module.exports = { nextSequenceId, nextDailySequenceId, nextFiscalInvoiceNumber };
