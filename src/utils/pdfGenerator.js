const PDFDocument = require('pdfkit');
const { formatIST, toISTDateKey } = require('./dateUtils');

const NAVY = '#0F2547';
const NAVY_MID = '#16325C';
const GOLD = '#C99B3B';
const DARK_TEXT = '#1E293B';
const MUTED = '#475569';
const BORDER = '#CBD5E1';
const LIGHT_BG = '#F8FAFC';

function formatINR(num) {
  return `Rs ${Number(num || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function drawFundingBridgeLogo(doc, x, y) {
  // Official FundingBridge suspension bridge + 4 ascending bars + gold growth arrow + wordmark
  doc.save();
  // Left Navy Suspension Tower & Cables
  doc.lineWidth(2.4).strokeColor(NAVY);
  doc.moveTo(x + 22, y + 4).lineTo(x + 22, y + 26).stroke();
  doc.lineWidth(1.1);
  doc.moveTo(x + 22, y + 6).quadraticCurveTo(x + 12, y + 14, x + 2, y + 18).stroke();
  doc.moveTo(x + 22, y + 6).quadraticCurveTo(x + 31, y + 14, x + 40, y + 13).stroke();
  // Right Gold Suspension Tower & Cables
  doc.lineWidth(2.4).strokeColor(GOLD);
  doc.moveTo(x + 56, y + 5).lineTo(x + 56, y + 26).stroke();
  doc.lineWidth(1.1);
  doc.moveTo(x + 56, y + 7).quadraticCurveTo(x + 48, y + 14, x + 40, y + 13).stroke();
  doc.moveTo(x + 56, y + 7).quadraticCurveTo(x + 65, y + 15, x + 74, y + 19).stroke();
  // Dual-tone Bridge Deck Arch
  doc.lineWidth(2.6).strokeColor(NAVY).moveTo(x + 2, y + 22).quadraticCurveTo(x + 26, y + 16, x + 42, y + 19).stroke();
  doc.lineWidth(2.4).strokeColor(GOLD).moveTo(x + 40, y + 19).quadraticCurveTo(x + 58, y + 18, x + 74, y + 23).stroke();
  // 4 Ascending Navy Growth Bars under span
  doc.fillColor(NAVY);
  doc.rect(x + 27, y + 29, 3.5, 4).fill();
  doc.rect(x + 32.5, y + 26.5, 3.5, 6.5).fill();
  doc.rect(x + 38, y + 24, 3.5, 9).fill();
  doc.rect(x + 43.5, y + 21.5, 3.5, 11.5).fill();
  // Curved Gold Upward Growth Arrow cradling bars
  doc.lineWidth(1.8).strokeColor(GOLD).moveTo(x + 24, y + 34).quadraticCurveTo(x + 41, y + 39, x + 51, y + 27).stroke();
  doc.fillColor(GOLD).polygon([x + 48, y + 27], [x + 53, y + 24], [x + 53, y + 30]).fill();

  // Official Wordmark
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(10.5).text('FUNDING ', x + 80, y + 6, { continued: true });
  doc.fillColor(GOLD).text('BRIDGE');
  doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(5.5).text('BUSINESS SOLUTIONS PRIVATE LIMITED', x + 80, y + 19);
  doc.fillColor(MUTED).font('Helvetica').fontSize(5).text('CONNECTING NEEDS. BUILDING FUTURES.', x + 80, y + 27);
  doc.restore();
}

function generateInvoicePdfBuffer(invoice, client, companyProfile = {}, invoiceTemplate = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      compress: process.env.NODE_ENV !== 'test',
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width; // 595.28
    const left = 40;
    const right = pageWidth - 40;
    const contentWidth = right - left;

    // 1. Top Header: Company Name & Address (Left) + Official Logo (Right)
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(14).text(
      (companyProfile.companyName || 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED').toUpperCase(),
      left,
      36,
      { width: 340 }
    );
    const addrLine =
      companyProfile.address ||
      'Khasra No. 474, Major Asharam Tyagi Marg, Saddiq Nagar, Ghaziabad, Uttar Pradesh - 201001';
    doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(
      `${addrLine}\nPhone: ${companyProfile.phone || '+91 85100 53500'}  |  Email: ${companyProfile.email || 'info@fundingbridge.co.in'}`,
      left,
      56,
      { width: 340 }
    );

    drawFundingBridgeLogo(doc, right - 210, 34);

    // Divider line
    let y = 96;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1.5).strokeColor(NAVY).stroke();
    doc.moveTo(left, y + 2.5).lineTo(right, y + 2.5).lineWidth(0.8).strokeColor(GOLD).stroke();

    // 2. Centered Invoice Title & Number
    y += 14;
    const docTitle = (invoice.invoiceType || 'Proforma Invoice').toUpperCase();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(15).text(docTitle, left, y, {
      width: contentWidth,
      align: 'center',
    });
    y += 20;
    doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(10).text(`#${invoice.invoiceNumber}`, left, y, {
      width: contentWidth,
      align: 'center',
    });

    // 3. Issue Date & Due Date Band
    y += 20;
    doc.rect(left, y, contentWidth, 38).strokeColor(BORDER).lineWidth(0.8).stroke();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(8.5);
    doc.text('ISSUE DATE', right - 185, y + 8, { width: 80 });
    doc.text('DUE DATE', right - 185, y + 22, { width: 80 });
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8.5);
    doc.text(toISTDateKey(invoice.issueDate), right - 95, y + 8, { width: 85, align: 'right' });
    doc.text(toISTDateKey(invoice.dueDate), right - 95, y + 22, { width: 85, align: 'right' });
    doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(8).text(
      `STATUS: ${(invoice.status || 'Issued').toUpperCase()}`,
      left + 12,
      y + 15
    );

    // 4. BILLING TO Block
    y += 52;
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(9.5).text('BILLING TO', left, y);
    y += 14;
    const billingName = invoice.clientName || client?.clientName || '';
    const contactPerson = invoice.clientContactPerson || client?.contactPerson || '';
    const addrObj = client?.address || {};
    const billingLines = [
      billingName,
      contactPerson && contactPerson !== billingName ? `Attn: ${contactPerson}` : '',
      invoice.clientBillingAddress || [addrObj.line1, addrObj.line2, addrObj.city].filter(Boolean).join(', '),
      invoice.clientState || addrObj.state ? `State: ${invoice.clientState || addrObj.state}` : '',
      invoice.clientPincode || addrObj.pincode ? `PIN Code: ${invoice.clientPincode || addrObj.pincode}` : '',
      invoice.clientGstin || client?.gstin ? `GSTIN: ${invoice.clientGstin || client?.gstin}` : '',
      client?.mobile ? `Mobile: ${client.mobile}` : '',
    ].filter(Boolean);

    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8.5).text(billingLines.join('\n'), left, y, {
      width: 280,
      lineGap: 2,
    });
    y = Math.max(y + billingLines.length * 12 + 12, y + 58);

    // 5. Item Table Header (DESCRIPTION | QTY | RATE | GST | AMOUNT | PART PAYMENT TYPE :-)
    doc.rect(left, y, contentWidth, 24).fill(NAVY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
    const cols = {
      desc: { x: left + 8, w: 120 },
      qty: { x: left + 132, w: 30 },
      rate: { x: left + 166, w: 58 },
      gst: { x: left + 228, w: 52 },
      amt: { x: left + 284, w: 66 },
      part: { x: left + 356, w: 152 },
    };
    doc.text('DESCRIPTION', cols.desc.x, y + 8, { width: cols.desc.w });
    doc.text('QTY', cols.qty.x, y + 8, { width: cols.qty.w, align: 'right' });
    doc.text('RATE', cols.rate.x, y + 8, { width: cols.rate.w, align: 'right' });
    doc.text('GST', cols.gst.x, y + 8, { width: cols.gst.w, align: 'right' });
    doc.text('AMOUNT', cols.amt.x, y + 8, { width: cols.amt.w, align: 'right' });
    doc.text('PART PAYMENT TYPE :-', cols.part.x, y + 8, { width: cols.part.w });

    y += 24;

    // Build part payment summary text matching reference invoice
    let partPaymentText = invoice.partPaymentTypeText || '';
    if (!partPaymentText && Array.isArray(invoice.paymentTerms) && invoice.paymentTerms.length > 0) {
      const termLines = invoice.paymentTerms.map((t, idx) => {
        const due = t.dueDate ? ` (Due: ${toISTDateKey(t.dueDate)})` : '';
        return `${t.termLabel || `Term ${idx + 1}`}: ${formatINR(t.amount)}${due}`;
      });
      partPaymentText = `${invoice.paymentTerms.length} terms payment — ${termLines.join('. ')}`;
    }
    if (!partPaymentText) partPaymentText = 'Full Payment';

    doc.font('Helvetica').fontSize(8.5).fillColor(DARK_TEXT);
    const items = invoice.items || [];
    items.forEach((item, idx) => {
      const partTextForRow = idx === 0 ? partPaymentText : '';
      const rowHeight = Math.max(
        34,
        doc.heightOfString(item.description || '', { width: cols.desc.w }) + 14,
        partTextForRow ? doc.heightOfString(partTextForRow, { width: cols.part.w }) + 14 : 34
      );
      doc.rect(left, y, contentWidth, rowHeight).strokeColor(BORDER).lineWidth(0.6).stroke();
      doc.text(item.description || '', cols.desc.x, y + 8, { width: cols.desc.w });
      doc.text(String(item.quantity || 1), cols.qty.x, y + 8, { width: cols.qty.w, align: 'right' });
      doc.text(Number(item.unitPrice || 0).toLocaleString('en-IN'), cols.rate.x, y + 8, {
        width: cols.rate.w,
        align: 'right',
      });
      doc.text(
        `${Number(item.gstAmount || 0).toLocaleString('en-IN')} (${item.gstPercent ?? 18}%)`,
        cols.gst.x,
        y + 8,
        { width: cols.gst.w, align: 'right' }
      );
      doc.font('Helvetica-Bold').text(formatINR(item.lineTotal), cols.amt.x, y + 8, {
        width: cols.amt.w,
        align: 'right',
      });
      doc.font('Helvetica').text(partTextForRow, cols.part.x, y + 8, { width: cols.part.w });
      y += rowHeight;
    });

    // 6. Subtotal & Balance Box (Right-aligned like reference PDF)
    y += 12;
    const subBoxW = 225;
    const subBoxX = right - subBoxW;
    const showPaid = Number(invoice.paidAmount || 0) > 0;
    const subBoxH = showPaid ? 56 : 28;
    doc.rect(subBoxX, y, subBoxW, subBoxH).fillAndStroke(LIGHT_BG, BORDER);
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(9.5);
    doc.text('Subtotal', subBoxX + 12, y + 8);
    doc.text(formatINR(invoice.totalAmount), subBoxX + 100, y + 8, { width: subBoxW - 112, align: 'right' });
    if (showPaid) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#15803D');
      doc.text('Paid Amount', subBoxX + 12, y + 24);
      doc.text(formatINR(invoice.paidAmount), subBoxX + 100, y + 24, { width: subBoxW - 112, align: 'right' });
      doc.font('Helvetica-Bold').fillColor('#B91C1C');
      doc.text('Balance Due', subBoxX + 12, y + 38);
      doc.text(formatINR(invoice.remainingAmount), subBoxX + 100, y + 38, { width: subBoxW - 112, align: 'right' });
    }

    // 7. TERMS & CONDITIONS Box
    y += subBoxH + 16;
    const defaultTerms =
      invoice.termsAndConditions ||
      invoiceTemplate.termsAndConditions ||
      '1. This Proforma Invoice is issued for payment confirmation purposes only and is not a tax invoice.\n2. The charges mentioned are applicable only to the services specified in this invoice.\n3. The client shall provide the required information and documents for timely execution of the services.\n4. Government fees, statutory charges, and third-party expenses, if any, are payable separately unless specifically mentioned.';

    const termsHeight = Math.max(76, doc.heightOfString(defaultTerms, { width: contentWidth - 24, lineGap: 3 }) + 34);
    doc.rect(left, y, contentWidth, termsHeight).strokeColor(BORDER).lineWidth(0.8).stroke();
    doc.fillColor(NAVY_MID).font('Helvetica-Bold').fontSize(9).text('TERMS & CONDITIONS', left + 12, y + 10);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8).text(defaultTerms, left + 12, y + 25, {
      width: contentWidth - 24,
      lineGap: 3,
    });

    // 8. PAYMENT DETAILS Box (EXACT FundingBridge Bank Details)
    y += termsHeight + 14;
    const bank = companyProfile.bankDetails || {};
    const bankLines = [
      `Account Name: ${bank.accountName || 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED'}`,
      `Bank Name: ${bank.bankName || 'IDFC FIRST'}`,
      `Account Number: ${bank.accountNumber || '88881110051'}`,
      `IFSC Code: ${bank.ifsc || 'IDFB0021424'}`,
      `SWIFT Code: ${bank.swiftCode || 'IDFBINBBMUM'}`,
      `Branch: ${bank.branch || 'GHAZIABAD - INDIRAPURAM 2 BRANCH'}`,
      `UPI ID / QR Code: ${bank.upiId ? bank.upiId : '(if available)'}`,
    ];
    const bankBoxH = bankLines.length * 13 + 32;
    doc.rect(left, y, 310, bankBoxH).strokeColor(BORDER).lineWidth(0.8).stroke();
    doc.fillColor(NAVY_MID).font('Helvetica-Bold').fontSize(9).text('PAYMENT DETAILS', left + 12, y + 10);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8.2).text(bankLines.join('\n'), left + 12, y + 25, {
      width: 286,
      lineGap: 2.5,
    });

    // 9. Footer Declaration
    const footerY = doc.page.height - 48;
    doc.moveTo(left, footerY - 8).lineTo(right, footerY - 8).strokeColor(BORDER).lineWidth(0.5).stroke();
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(
      invoiceTemplate.footerNote || 'This is a computer generated invoice.',
      left,
      footerY,
      { width: contentWidth, align: 'center' }
    );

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
