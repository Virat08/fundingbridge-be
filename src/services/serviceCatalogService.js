const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Service = require('../models/Service');
const { AppError } = require('../middleware/errorHandler');

function parseCsvLines(csvText) {
  const lines = String(csvText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => line.length > 0);

  return lines.map((line) => {
    const cells = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current);
    return cells;
  });
}

function makeServiceCode(name, index) {
  const clean = String(name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 6) || 'SVC';
  const hash = crypto.createHash('sha1').update(String(name)).digest('hex').slice(0, 4).toUpperCase();
  return `FB-${clean}-${hash}-${String(index + 1).padStart(3, '0')}`;
}

function inferCategory(name = '') {
  const lower = name.toLowerCase();
  if (lower.includes('incorporation') || lower.includes('pvt ltd') || lower.includes('llp') || lower.includes('opc')) {
    return 'Business Registration';
  }
  if (lower.includes('gst') || lower.includes('msme') || lower.includes('udhyam') || lower.includes('startup') || lower.includes('darpan') || lower.includes('pan') || lower.includes('iec') || lower.includes('gem')) {
    return 'Government Registrations';
  }
  if (lower.includes('grant') || lower.includes('seed') || lower.includes('cgtmse') || lower.includes('sidbi') || lower.includes('mudra') || lower.includes('loan') || lower.includes('pmegp') || lower.includes('pmfme') || lower.includes('funding') || lower.includes('nidhi') || lower.includes('rkvy') || lower.includes('aim') || lower.includes('standup')) {
    return 'Funding and Government Schemes';
  }
  if (lower.includes('website')) return 'Digital Services';
  if (lower.includes('iso') || lower.includes('fssai') || lower.includes('zed') || lower.includes('gmp') || lower.includes('haccp') || lower.includes('trademark') || lower.includes('dsc') || lower.includes('din') || lower.includes('audit') || lower.includes('compliance')) {
    return 'Certifications & Compliance';
  }
  return 'Consultancy & Advisory';
}

async function importServicesFromCsv(csvInput, user = null) {
  const csvText = Buffer.isBuffer(csvInput) ? csvInput.toString('utf8') : String(csvInput);
  const rows = parseCsvLines(csvText);
  if (rows.length < 2) {
    throw new AppError('CSV file has no service data rows', 400, 'EMPTY_CSV');
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const idxName = headers.findIndex((h) => h === 'name' || h === 'service name');
  const idxDed = headers.findIndex((h) => h.includes('deduction'));
  const idxColor = headers.findIndex((h) => h.includes('color') || h.includes('colour'));
  const idxStatus = headers.findIndex((h) => h === 'status');
  const idxPrice = headers.findIndex((h) => h.includes('selling price') || h.includes('price'));
  const idxGst = headers.findIndex((h) => h.includes('gst'));

  if (idxName === -1) {
    throw new AppError('CSV must contain a "Name" column', 400, 'INVALID_CSV_HEADERS');
  }

  const existingServices = await Service.find().select('name code').lean();
  const existingNameSet = new Set(existingServices.map((s) => s.name));
  const seenInFile = new Set();

  const dataRows = rows.slice(1);
  let importedCount = 0;
  let duplicateCount = 0;
  let skippedCount = 0;
  const errors = [];

  for (let i = 0; i < dataRows.length; i += 1) {
    const cols = dataRows[i];
    const rowNumber = i + 2;
    const rawName = cols[idxName] !== undefined ? cols[idxName] : '';
    if (!rawName || !rawName.trim()) {
      skippedCount += 1;
      continue;
    }

    // Preserve exact name from CSV; only check exact duplicate
    if (existingNameSet.has(rawName) || seenInFile.has(rawName)) {
      duplicateCount += 1;
      skippedCount += 1;
      continue;
    }
    seenInFile.add(rawName);

    const rawDed = idxDed >= 0 && cols[idxDed] !== undefined ? cols[idxDed].trim() : '';
    let serviceDeduction = null;
    if (rawDed !== '') {
      const parsedDed = Number(rawDed);
      if (Number.isNaN(parsedDed) || parsedDed < 0) {
        errors.push({ rowNumber, name: rawName, reason: `Invalid deduction "${rawDed}"` });
        skippedCount += 1;
        continue;
      }
      serviceDeduction = parsedDed; // preserves 0 as 0!
    }

    const rawColor = idxColor >= 0 && cols[idxColor] ? cols[idxColor].trim() : '#0F2547';
    const color = /^#[0-9A-Fa-f]{6}$/.test(rawColor) ? rawColor : '#0F2547';

    const rawStatus = idxStatus >= 0 && cols[idxStatus] ? cols[idxStatus].trim().toLowerCase() : 'active';
    const isActive = rawStatus !== 'inactive';

    // Never invent missing selling price
    const rawPrice = idxPrice >= 0 && cols[idxPrice] !== undefined ? cols[idxPrice].trim() : '';
    const sellingPrice = rawPrice !== '' && !Number.isNaN(Number(rawPrice)) ? Number(rawPrice) : null;
    const rawGst = idxGst >= 0 && cols[idxGst] !== undefined ? cols[idxGst].trim() : '';
    const gstPercent = rawGst !== '' && !Number.isNaN(Number(rawGst)) ? Number(rawGst) : 18;

    try {
      await Service.create({
        code: makeServiceCode(rawName, existingServices.length + i),
        name: rawName,
        category: inferCategory(rawName),
        sellingPrice,
        basePrice: sellingPrice,
        gstPercent,
        serviceDeduction,
        color,
        isActive,
        importedFromCsv: true,
        createdBy: user?._id || null,
      });
      existingNameSet.add(rawName);
      importedCount += 1;
    } catch (err) {
      errors.push({ rowNumber, name: rawName, reason: err.message });
      skippedCount += 1;
    }
  }

  return {
    totalInCsv: dataRows.length,
    importedCount,
    skippedCount,
    duplicateCount,
    errorCount: errors.length,
    errors,
  };
}

async function seedDefaultCsvServicesIfEmpty() {
  const count = await Service.countDocuments();
  if (count > 0) return null;
  const csvPath = path.resolve(__dirname, '../../data/services_export_2026-12-09.csv');
  if (!fs.existsSync(csvPath)) return null;
  const buf = await fs.promises.readFile(csvPath);
  return importServicesFromCsv(buf);
}

function exportServicesCsvString(services) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = 'Name,Selling Price,Deduction,GST %,Color,Status';
  const lines = services.map((s) =>
    [
      esc(s.name),
      esc(s.sellingPrice ?? ''),
      esc(s.serviceDeduction ?? ''),
      esc(s.gstPercent ?? 18),
      esc(s.color || '#0F2547'),
      esc(s.isActive ? 'Active' : 'Inactive'),
    ].join(',')
  );
  return [header, ...lines].join('\n');
}

module.exports = {
  importServicesFromCsv,
  seedDefaultCsvServicesIfEmpty,
  exportServicesCsvString,
};
