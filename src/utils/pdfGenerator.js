const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { formatIST } = require('./dateUtils');

const NAVY = '#0F2547';
const TEAL = '#0A6E9E';
const GOLD = '#C99B3B';
const DARK_TEXT = '#1E293B';
const MUTED = '#475569';
const BORDER = '#CBD5E1';
const LIGHT_BG = '#F1F5F9';
const SOFT_BG = '#F8FAFC';

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function formatNum(num) {
  return Number(num || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function formatINR(num) {
  return `Rs ${formatNum(num)}`;
}

function formatDisplayDate(d) {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
    .format(dt)
    .replace(/ /g, '-');
}

/**
 * Draws crisp vector Indian Rupee symbol (`₹`) + ASCII Helvetica number so
 * ASCII-hex PDF tests stay intact while rendering genuine Rupee glyph everywhere.
 */
function drawRupeeGlyph(doc, x, y, size, color) {
  const s = size * 0.62;
  const gx = x;
  const gy = y + size * 0.16;
  doc.save();
  doc.strokeColor(color).lineWidth(Math.max(0.65, size * 0.085)).lineCap('round').lineJoin('round');
  doc.moveTo(gx, gy).lineTo(gx + s * 0.85, gy).stroke();
  doc.moveTo(gx, gy + s * 0.34).lineTo(gx + s * 0.85, gy + s * 0.34).stroke();
  doc
    .moveTo(gx + s * 0.15, gy)
    .quadraticCurveTo(gx + s * 0.72, gy + s * 0.02, gx + s * 0.56, gy + s * 0.42)
    .quadraticCurveTo(gx + s * 0.45, gy + s * 0.66, gx + s * 0.08, gy + s * 0.66)
    .lineTo(gx + s * 0.68, gy + s * 1.15)
    .stroke();
  doc.restore();
}

function drawRupeeText(doc, num, x, y, width, { font = 'Helvetica', size = 8.5, color = DARK_TEXT, align = 'right' } = {}) {
  const numStr = formatNum(num);
  doc.font(font).fontSize(size).fillColor(color);
  const numW = doc.widthOfString(numStr);
  const glyphW = size * 0.68;

  if (align === 'right') {
    const numX = x + width - numW;
    const glyphX = numX - glyphW;
    drawRupeeGlyph(doc, glyphX, y, size, color);
    doc.text(numStr, numX, y, { width: numW + 2, lineBreak: false });
  } else {
    drawRupeeGlyph(doc, x, y, size, color);
    doc.text(numStr, x + glyphW, y, { width: Math.max(20, width - glyphW), lineBreak: false });
  }
}

function drawUpiQrVector(doc, upiUri, x, y, boxSize = 72) {
  try {
    const qr = QRCode.create(upiUri, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const margin = 4;
    const cell = (boxSize - margin * 2) / count;

    doc.save();
    doc.rect(x, y, boxSize, boxSize).fillAndStroke('#FFFFFF', '#0F172A');
    doc.fillColor('#0F172A');
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.modules.get(r, c)) {
          doc.rect(x + margin + c * cell, y + margin + r * cell, Math.ceil(cell * 10) / 10, Math.ceil(cell * 10) / 10).fill();
        }
      }
    }
    doc.restore();
  } catch {
    doc.rect(x, y, boxSize, boxSize).strokeColor(BORDER).stroke();
  }
}

function drawFundingBridgeLogo(doc, x, y) {
  doc.save();
  const bx = x + 30;
  doc.lineWidth(2.2).strokeColor(NAVY);
  doc.moveTo(bx + 20, y + 2).lineTo(bx + 20, y + 23).stroke();
  doc.lineWidth(1.0);
  doc.moveTo(bx + 20, y + 4).quadraticCurveTo(bx + 11, y + 12, bx + 2, y + 16).stroke();
  doc.moveTo(bx + 20, y + 4).quadraticCurveTo(bx + 29, y + 12, bx + 38, y + 11).stroke();

  doc.lineWidth(2.2).strokeColor(GOLD);
  doc.moveTo(bx + 54, y + 3).lineTo(bx + 54, y + 23).stroke();
  doc.lineWidth(1.0);
  doc.moveTo(bx + 54, y + 5).quadraticCurveTo(bx + 46, y + 12, bx + 38, y + 11).stroke();
  doc.moveTo(bx + 54, y + 5).quadraticCurveTo(bx + 63, y + 13, bx + 72, y + 17).stroke();

  doc.lineWidth(2.4).strokeColor(NAVY).moveTo(bx + 2, y + 19).quadraticCurveTo(bx + 24, y + 13, bx + 40, y + 16).stroke();
  doc.lineWidth(2.2).strokeColor(GOLD).moveTo(bx + 38, y + 16).quadraticCurveTo(bx + 56, y + 15, bx + 72, y + 20).stroke();

  doc.fillColor(NAVY);
  doc.rect(bx + 25, y + 25, 3.2, 3.5).fill();
  doc.rect(bx + 30.2, y + 22.8, 3.2, 5.7).fill();
  doc.rect(bx + 35.4, y + 20.5, 3.2, 8).fill();
  doc.rect(bx + 40.6, y + 18, 3.2, 10.5).fill();

  doc.lineWidth(1.6).strokeColor(GOLD).moveTo(bx + 22, y + 30).quadraticCurveTo(bx + 39, y + 35, bx + 49, y + 23).stroke();
  doc.fillColor(GOLD).polygon([bx + 46, y + 23], [bx + 51, y + 20.5], [bx + 51, y + 26]).fill();

  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(12).text('FUNDING ', x + 6, y + 34, { continued: true });
  doc.fillColor(GOLD).text('BRIDGE');
  doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(5.2).text('BUSINESS SOLUTIONS PRIVATE LIMITED', x, y + 48, {
    width: 145,
    align: 'center',
  });
  doc.fillColor(MUTED).font('Helvetica').fontSize(4.6).text('CONNECTING NEEDS. BUILDING FUTURES.', x, y + 55, {
    width: 145,
    align: 'center',
  });
  doc.restore();
}

function generateInvoicePdfBuffer(invoice, client, companyProfile = {}, invoiceTemplate = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 28, left: 36, right: 36, bottom: 10 },
      compress: process.env.NODE_ENV !== 'test',
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width; // 595.28
    const pageHeight = doc.page.height; // 841.89
    const left = 36;
    const right = pageWidth - 36;
    const contentWidth = right - left; // 523.28

    const isTaxInvoice = invoice.invoiceType === 'Tax Invoice';
    const isCreditNote = invoice.invoiceType === 'Credit Note';

    // 1. Top Header: Bold Company Name + Address (Left) + Official Logo (Right)
    const compName = (companyProfile.companyName || 'FUNDING BRIDGE BUSINESS SOLUTIONS PVT. LTD.').toUpperCase();
    const headerLeftW = 335;
    doc.font('Helvetica-Bold').fontSize(11.8);
    const compNameH = doc.heightOfString(compName, { width: headerLeftW, lineGap: 1.5 });
    doc.fillColor(NAVY).text(compName, left, 26, { width: headerLeftW, lineGap: 1.5 });

    const addrLine =
      companyProfile.address ||
      'Khasra No. 474, Major Asharam Tyagi Marg, Saddiq Nagar, Ghaziabad, Uttar Pradesh - 201001';
    const contactStr =
      companyProfile.phone || companyProfile.email
        ? `\nPhone: ${companyProfile.phone || '+91 85100 53500'}  |  Email: ${companyProfile.email || 'info@fundingbridge.co.in'}`
        : '';
    const taxHeaderIds = isTaxInvoice && companyProfile.gstin ? `\nGSTIN: ${companyProfile.gstin}` : '';
    const addrFullText = `${addrLine}${contactStr}${taxHeaderIds}`;

    doc.font('Helvetica').fontSize(7.8);
    const addrH = doc.heightOfString(addrFullText, { width: headerLeftW, lineGap: 1.4 });
    const addrY = 26 + compNameH + 4;
    doc.fillColor(MUTED).text(addrFullText, left, addrY, { width: headerLeftW, lineGap: 1.4 });

    drawFundingBridgeLogo(doc, right - 148, 22);

    let y = Math.max(addrY + addrH + 8, 86);
    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.8).strokeColor(BORDER).stroke();

    // 2. Centered Title & Number
    y += 9;
    const docTitle = (invoice.invoiceType || 'PROFORMA INVOICE').toUpperCase();
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(15).text(docTitle, left, y, {
      width: contentWidth,
      align: 'center',
    });
    y += 18;
    const numPrefix = isTaxInvoice ? 'Invoice No.:' : isCreditNote ? 'Credit Note No.:' : 'PI No.:';
    doc.fillColor(MUTED).font('Helvetica').fontSize(8.2).text(`${numPrefix} ${invoice.invoiceNumber}`, left, y, {
      width: contentWidth,
      align: 'center',
    });

    // 3. Grey Meta Band (ISSUE DATE | VALID UNTIL / DUE DATE)
    y += 14;
    doc.rect(left, y, contentWidth, 24).fillAndStroke(LIGHT_BG, BORDER);
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text('ISSUE DATE', left + 10, y + 8, { lineBreak: false });
    doc.fillColor(DARK_TEXT).font('Helvetica-Bold').fontSize(8.2).text(formatDisplayDate(invoice.issueDate), left + 110, y + 7.5, { lineBreak: false });

    const dueLabel = isTaxInvoice ? 'DUE DATE' : 'VALID UNTIL';
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(dueLabel, left + 275, y + 8, { lineBreak: false });
    doc.fillColor(DARK_TEXT).font('Helvetica-Bold').fontSize(8.2).text(
      formatDisplayDate(invoice.dueDate),
      right - 135,
      y + 7.5,
      { width: 125, align: 'right', lineBreak: false }
    );

    // 4. BILLING TO + IDENTIFICATION & EMPLOYEE OWNERSHIP
    y += 32;
    const colGap = 14;
    const leftColW = 310;
    const rightColX = left + leftColW + colGap;
    const rightColW = contentWidth - leftColW - colGap;

    const billingName = (invoice.clientName || client?.clientName || '').toUpperCase();
    const contactPerson = invoice.clientContactPerson || client?.contactPerson || '';
    const addrObj = client?.address || {};
    const billingAddrStr =
      invoice.clientBillingAddress ||
      [addrObj.line1, addrObj.line2, addrObj.city].filter(Boolean).join(', ');
    const stateStr = invoice.clientState || addrObj.state || '';
    const pinStr = invoice.clientPincode || addrObj.pincode || '';
    const addrFullLine = [billingAddrStr, stateStr, pinStr ? `PIN: ${pinStr}` : ''].filter(Boolean).join(', ');

    const aadhaarVal = invoice.clientAadhaar || client?.aadhaarNumber || client?.businessDetails?.aadhaar || '';
    const panVal = invoice.clientPan || client?.businessDetails?.pan || '';
    const gstinVal = invoice.clientGstin || client?.gstin || '';

    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(8.5).text('BILLING TO', left, y);
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(8.5).text('OWNERSHIP & STATUS', rightColX, y);
    y += 12;

    doc.fillColor(DARK_TEXT).font('Helvetica-Bold').fontSize(8.8).text(billingName, left, y, { width: leftColW });
    let leftY = y + doc.heightOfString(billingName, { width: leftColW }) + 2;

    const billSubLines = [
      contactPerson ? `Represented by: ${contactPerson}` : '',
      addrFullLine,
      client?.mobile ? `Mobile: ${client.mobile}` : '',
      [
        aadhaarVal ? `Aadhaar: ${aadhaarVal}` : '',
        panVal ? `PAN: ${panVal}` : '',
        gstinVal ? `GSTIN: ${gstinVal}` : '',
      ]
        .filter(Boolean)
        .join('  |  ') || 'GSTIN / PAN / Aadhaar: Not Provided',
    ].filter(Boolean);

    doc.font('Helvetica').fontSize(7.8).fillColor(DARK_TEXT);
    const billSubStr = billSubLines.join('\n');
    const billSubH = doc.heightOfString(billSubStr, { width: leftColW, lineGap: 1.5 });
    doc.text(billSubStr, left, leftY, { width: leftColW, lineGap: 1.5 });
    leftY += billSubH;

    const ownerDisplay =
      invoice.clientOwnerName ||
      (invoice.assignedTo?.fullName
        ? `${invoice.assignedTo.fullName}${invoice.assignedTo.employeeId ? ` (${invoice.assignedTo.employeeId})` : ''}`
        : client?.assignedTo?.fullName || '—');
    const closedByDisplay =
      invoice.closedByName ||
      (invoice.closedBy?.fullName
        ? `${invoice.closedBy.fullName}${invoice.closedBy.employeeId ? ` (${invoice.closedBy.employeeId})` : ''}`
        : ownerDisplay);
    const schemesDisplay =
      (Array.isArray(invoice.schemes) && invoice.schemes.length > 0
        ? invoice.schemes.join(', ')
        : invoice.schemeName) || '';

    const rightLines = [
      `Status: ${(invoice.status || 'Issued').toUpperCase()}`,
      `Client Owner: ${ownerDisplay}`,
      `Closed By: ${closedByDisplay}`,
      schemesDisplay ? `Schemes: ${schemesDisplay}` : '',
    ].filter(Boolean);

    doc.font('Helvetica').fontSize(7.8).fillColor(DARK_TEXT);
    const rightStr = rightLines.join('\n');
    const rightH = doc.heightOfString(rightStr, { width: rightColW, lineGap: 1.8 });
    doc.text(rightStr, rightColX, y, { width: rightColW, lineGap: 1.8 });

    y = Math.max(leftY, y + rightH) + 10;

    // 5. CONSULTANCY & PROFESSIONAL SERVICE CHARGES Table
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(8.5).text('CONSULTANCY & PROFESSIONAL SERVICE CHARGES', left, y);
    y += 12;

    const cols = {
      desc: { x: left + 8, w: 235 },
      qty: { x: left + 248, w: 32 },
      rate: { x: left + 286, w: 68 },
      gst: { x: left + 360, w: 72 },
      amt: { x: left + 436, w: 79 },
    };

    doc.rect(left, y, contentWidth, 22).fill(TEAL);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.8);
    doc.text('DESCRIPTION', cols.desc.x, y + 7, { width: cols.desc.w });
    doc.text('QTY', cols.qty.x, y + 7, { width: cols.qty.w, align: 'right' });
    doc.text('RATE', cols.rate.x, y + 7, { width: cols.rate.w, align: 'right' });
    doc.text('GST', cols.gst.x, y + 7, { width: cols.gst.w, align: 'right' });
    doc.text('AMOUNT', cols.amt.x, y + 7, { width: cols.amt.w, align: 'right' });
    y += 22;

    const items = invoice.items || [];
    items.forEach((item) => {
      const descText = item.description || 'Consultancy Service';
      doc.font('Helvetica').fontSize(8);
      const descH = doc.heightOfString(descText, { width: cols.desc.w, lineGap: 1.4 });
      const rowH = Math.max(26, descH + 12);

      if (y + rowH > pageHeight - 180) {
        doc.addPage();
        y = 28;
      }

      doc.rect(left, y, contentWidth, rowH).strokeColor(BORDER).lineWidth(0.55).stroke();
      doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8).text(descText, cols.desc.x, y + 6, {
        width: cols.desc.w,
        lineGap: 1.4,
      });
      doc.text(String(item.quantity || 1), cols.qty.x, y + 7, { width: cols.qty.w, align: 'right' });
      drawRupeeText(doc, item.unitPrice || 0, cols.rate.x, y + 7, cols.rate.w, { font: 'Helvetica-Bold', size: 8 });
      const gstLbl = `(${item.gstPercent ?? 18}%)`;
      const gstLblW = doc.font('Helvetica').fontSize(7.5).widthOfString(gstLbl);
      drawRupeeText(doc, item.gstAmount || 0, cols.gst.x, y + 6, cols.gst.w - gstLblW - 3, { font: 'Helvetica', size: 8 });
      doc.font('Helvetica').fontSize(7.2).fillColor(MUTED).text(gstLbl, cols.gst.x + cols.gst.w - gstLblW, y + 6.5, { lineBreak: false });
      drawRupeeText(doc, item.lineTotal || 0, cols.amt.x, y + 7, cols.amt.w, { font: 'Helvetica-Bold', size: 8 });
      y += rowH;
    });

    const totalExcl = round2(invoice.subtotal);
    const totalGst = round2(invoice.totalGstAmount);
    const totalIncl = round2(invoice.totalAmount);
    const paidIncl = round2(invoice.paidAmount || 0);
    const remainingIncl = Math.max(0, round2(invoice.remainingAmount ?? totalIncl - paidIncl));
    const avgGstPct = items.length > 0 ? Number(items[0].gstPercent ?? 18) : 18;

    const termsArr = Array.isArray(invoice.paymentTerms) ? invoice.paymentTerms : [];
    const term1Amt = termsArr.length >= 2 ? round2(termsArr[0].amount || 0) : 0;
    const tokenIncl = paidIncl > 0 && paidIncl < totalIncl
      ? paidIncl
      : !isTaxInvoice && term1Amt > 0 && term1Amt < totalIncl
        ? term1Amt
        : 0;

    const breakdownRows = [];
    breakdownRows.push({ label: 'Total Consultancy Fee', val: totalExcl, bold: false, shaded: false });

    if (isTaxInvoice && invoice.gstType === 'CGST_SGST' && totalGst > 0) {
      const halfPct = round2(avgGstPct / 2);
      breakdownRows.push({ label: `CGST @ ${halfPct}%`, val: round2(invoice.cgstAmount || totalGst / 2), bold: false, shaded: false });
      breakdownRows.push({ label: `SGST @ ${halfPct}%`, val: round2(invoice.sgstAmount || totalGst - round2(totalGst / 2)), bold: false, shaded: false });
    } else if (invoice.gstType === 'IGST' && totalGst > 0) {
      breakdownRows.push({ label: `IGST @ ${avgGstPct}%`, val: round2(invoice.igstAmount || totalGst), bold: false, shaded: false });
    } else {
      breakdownRows.push({ label: `GST @ ${avgGstPct}%`, val: totalGst, bold: false, shaded: false });
    }

    breakdownRows.push({
      label: isTaxInvoice ? 'Total Invoice Charges' : 'Total Consultancy Charges',
      val: totalIncl,
      bold: true,
      shaded: true,
    });

    if (tokenIncl > 0 && tokenIncl < totalIncl) {
      const tokenExcl = avgGstPct > 0 ? round2(tokenIncl / (1 + avgGstPct / 100)) : tokenIncl;
      const tokenGst = round2(tokenIncl - tokenExcl);
      const balIncl = Math.max(0, round2(totalIncl - tokenIncl));
      const balExcl = Math.max(0, round2(totalExcl - tokenExcl));
      const balGst = Math.max(0, round2(balIncl - balExcl));

      breakdownRows.push({
        label: paidIncl > 0 ? 'Token / Initial Payment (Excl. GST)' : 'Token Amount Payable Now',
        val: tokenExcl,
        bold: false,
        shaded: false,
      });
      breakdownRows.push({ label: `GST on Token Amount @ ${avgGstPct}%`, val: tokenGst, bold: false, shaded: false });
      breakdownRows.push({
        label: paidIncl > 0 ? 'TOTAL INITIAL PAYMENT RECEIVED (TERM 1)' : 'TOTAL TOKEN AMOUNT PAYABLE NOW',
        val: tokenIncl,
        bold: true,
        shaded: true,
        color: paidIncl > 0 ? '#15803D' : DARK_TEXT,
      });
      breakdownRows.push({ label: 'Balance Consultancy Fee', val: balExcl, bold: false, shaded: false });
      breakdownRows.push({ label: `GST on Balance @ ${avgGstPct}%`, val: balGst, bold: false, shaded: false });
      breakdownRows.push({
        label: 'Balance Payable (Term 2)',
        val: balIncl,
        bold: true,
        shaded: true,
        color: '#B91C1C',
      });
    } else if (paidIncl > 0) {
      breakdownRows.push({ label: 'Amount Paid (Received)', val: paidIncl, bold: false, shaded: false, color: '#15803D' });
      breakdownRows.push({ label: 'Balance Payable', val: remainingIncl, bold: true, shaded: true, color: remainingIncl > 0 ? '#B91C1C' : '#15803D' });
    }

    const rowH = 16;
    breakdownRows.forEach((r) => {
      if (r.shaded) {
        doc.rect(left, y, contentWidth, rowH).fillAndStroke(LIGHT_BG, BORDER);
      } else {
        doc.rect(left, y, contentWidth, rowH).strokeColor(BORDER).lineWidth(0.5).stroke();
      }
      const f = r.bold ? 'Helvetica-Bold' : 'Helvetica';
      const clr = r.color || DARK_TEXT;
      doc.font(f).fontSize(7.8).fillColor(clr).text(r.label, left + 8, y + 4.5, { width: 340, lineBreak: false });
      drawRupeeText(doc, r.val, right - 135, y + 4.5, 127, { font: f, size: 8, color: clr });
      y += rowH;
    });

    if (termsArr.length >= 2) {
      y += 5;
      const summaryTerms = termsArr
        .map((t, idx) => `${t.termLabel || `Term ${idx + 1}`}: ${formatINR(t.amount)} [${t.status || 'Pending'}]`)
        .join('  |  ');
      doc.font('Helvetica').fontSize(7.2).fillColor(MUTED).text(
        `Payment Schedule: ${summaryTerms}`,
        left,
        y,
        { width: contentWidth }
      );
      y += doc.heightOfString(`Payment Schedule: ${summaryTerms}`, { width: contentWidth }) + 4;
    } else {
      y += 8;
    }

    // 6. SCOPE OF SERVICES
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(8.5).text('SCOPE OF SERVICES', left, y);
    y += 11;
    const scopeLines = [
      '1. Project report and financial report preparation.',
      '2. Funding proposal preparation and supporting documentation.',
      '3. Application preparation and submission for suitable funding routes.',
      '4. Coordination and follow-up with relevant financial institutions.',
      '5. Assistance with funding process and disbursement documentation/details.',
    ];
    doc.font('Helvetica').fontSize(7.5).fillColor(DARK_TEXT);
    const scopeStr = scopeLines.join('\n');
    const scopeH = doc.heightOfString(scopeStr, { width: contentWidth, lineGap: 1.3 });
    doc.text(scopeStr, left, y, { width: contentWidth, lineGap: 1.3 });
    y += scopeH + 8;

    // 7. PAYMENT DETAILS Table (Left) + SCAN TO PAY UPI QR Code (Right)
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(8.5).text('PAYMENT DETAILS', left, y);
    y += 11;

    const bank = companyProfile.bankDetails || {};
    const upiId = bank.upiId || 'fundingbridge@idfcbank';
    const accountName = bank.accountName || 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED';
    const bankRows = [
      ['UPI ID', upiId],
      ['Account Name', accountName],
      ['Bank Name', bank.bankName || 'IDFC FIRST'],
      ['Account Number', bank.accountNumber || '88881110051'],
      ['IFSC Code', bank.ifsc || 'IDFB0021424'],
      ['SWIFT Code', bank.swiftCode || 'IDFBINBBMUM'],
      ['Branch', bank.branch || 'GHAZIABAD - INDIRAPURAM 2 BRANCH'],
    ];

    const bankTableW = 375;
    const keyColW = 115;
    const bankRowH = 14.5;
    const bankStartY = y;

    bankRows.forEach(([k, v]) => {
      doc.rect(left, y, keyColW, bankRowH).fillAndStroke(SOFT_BG, BORDER);
      doc.rect(left + keyColW, y, bankTableW - keyColW, bankRowH).strokeColor(BORDER).lineWidth(0.5).stroke();
      doc.font('Helvetica-Bold').fontSize(7.3).fillColor(DARK_TEXT).text(k, left + 7, y + 3.8, { width: keyColW - 12, lineBreak: false });
      doc.font('Helvetica').fontSize(7.3).fillColor(DARK_TEXT).text(v, left + keyColW + 7, y + 3.8, { width: bankTableW - keyColW - 12, lineBreak: false });
      y += bankRowH;
    });

    const qrAmt = tokenIncl > 0 ? tokenIncl : remainingIncl > 0 ? remainingIncl : totalIncl;
    const upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(accountName)}&am=${qrAmt}&cu=INR&tn=${encodeURIComponent(invoice.invoiceNumber)}`;
    const qrBoxX = right - 96;
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(7.5).text('SCAN TO PAY', qrBoxX, bankStartY, {
      width: 78,
      align: 'center',
      lineBreak: false,
    });
    drawUpiQrVector(doc, upiUri, qrBoxX + 3, bankStartY + 12, 72);

    y = Math.max(y, bankStartY + 90) + 8;

    // 8. TERMS & CONDITIONS
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(8.5).text('TERMS & CONDITIONS', left, y);
    y += 11;

    const dynamicTerms =
      invoice.termsAndConditions ||
      (isTaxInvoice
        ? `1. This is an official GST Tax Invoice issued against consultancy services (${formatINR(totalExcl)} + GST ${formatINR(totalGst)} = ${formatINR(totalIncl)}).\n` +
          `2. Payments verified to date: ${formatINR(paidIncl)}. Balance payable: ${formatINR(remainingIncl)}.\n` +
          `3. Funding approval and disbursement are subject to lender appraisal, scheme rules, and required documentation.\n` +
          `4. Subject to Ghaziabad / Noida, Uttar Pradesh jurisdiction.`
        : `1. This proforma invoice is issued for payment request purposes only and is not a tax invoice.\n` +
          `2. The total consultancy fee is ${formatINR(totalExcl)} plus GST @ ${avgGstPct}% (${formatINR(totalGst)}), aggregating to ${formatINR(totalIncl)}.\n` +
          (tokenIncl > 0
            ? `3. Token advance of ${formatINR(tokenIncl)} (incl. GST) applies as Term 1; balance payable in Term 2 is ${formatINR(Math.max(0, totalIncl - tokenIncl))}, including GST.\n`
            : `3. Full payment of ${formatINR(totalIncl)} is payable as per agreed payment schedule.\n`) +
          `4. Funding approval and disbursement are subject to lender appraisal, scheme rules and required documents; no approval is guaranteed.\n` +
          `5. Government fees, statutory charges and third-party expenses, if any, are extra unless agreed in writing.`);

    doc.font('Helvetica').fontSize(7.2).fillColor(DARK_TEXT);
    const termsH = doc.heightOfString(dynamicTerms, { width: contentWidth, lineGap: 1.4 });
    if (y + termsH + 34 > pageHeight - 16) {
      doc.addPage();
      y = 28;
    }
    doc.text(dynamicTerms, left, y, { width: contentWidth, lineGap: 1.4 });
    y += termsH + 10;

    // 9. Footer Signatory Line
    const sigY = Math.max(y + 4, pageHeight - 44);
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.3).text(`For ${compName}`, left, sigY, { lineBreak: false });
    doc.moveTo(left, sigY + 20).lineTo(left + 115, sigY + 20).strokeColor(BORDER).lineWidth(0.5).stroke();
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(7.3).text('Authorized Signatory', left, sigY + 23, { lineBreak: false });

    const autoFooter =
      invoiceTemplate.footerNote ||
      (isTaxInvoice
        ? 'This is a computer-generated tax invoice.'
        : 'This is a computer-generated proforma invoice.');
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.3).text(autoFooter, right - 240, sigY + 23, {
      width: 240,
      align: 'right',
      lineBreak: false,
    });

    doc.end();
  });
}

function generateReportPdfBuffer(title, columns, rows, generatedByName = '') {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 35 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.rect(0, 0, doc.page.width, 65).fill(NAVY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text(
      `FundingBridge Business Solutions — ${title}`,
      35,
      18
    );
    doc.fillColor(GOLD).font('Helvetica').fontSize(9).text(
      `Generated: ${formatIST(new Date())}  |  Prepared By: ${generatedByName || 'System'}  |  Total Records: ${rows.length}`,
      35,
      40
    );

    let y = 82;
    const colWidth = Math.floor((doc.page.width - 70) / Math.max(columns.length, 1));

    const drawHeader = () => {
      doc.rect(35, y, doc.page.width - 70, 22).fill(NAVY);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5);
      columns.forEach((col, i) => {
        doc.text(col.label, 38 + i * colWidth, y + 6, { width: colWidth - 6, ellipsis: true });
      });
      y += 22;
    };

    drawHeader();

    doc.font('Helvetica').fontSize(8).fillColor(DARK_TEXT);
    for (const row of rows) {
      if (y > doc.page.height - 55) {
        doc.addPage();
        y = 35;
        drawHeader();
      }
      doc.rect(35, y, doc.page.width - 70, 20).strokeColor(BORDER).stroke();
      columns.forEach((col, i) => {
        const val = row[col.key] !== undefined && row[col.key] !== null ? String(row[col.key]) : '';
        doc.text(val, 38 + i * colWidth, y + 5, { width: colWidth - 6, ellipsis: true });
      });
      y += 20;
    }

    doc.end();
  });
}

module.exports = { generateInvoicePdfBuffer, generateReportPdfBuffer };
