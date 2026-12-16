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
      margins: { top: 32, left: 36, right: 36, bottom: 12 },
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

    // 1. Top Header: Company Name & Address (Left, max width 295) + Official Logo (Right, x=352)
    const compName = (companyProfile.companyName || 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED').toUpperCase();
    const headerLeftW = 295;
    doc.font('Helvetica-Bold').fontSize(12);
    const compNameH = doc.heightOfString(compName, { width: headerLeftW, lineGap: 1.5 });
    doc.fillColor(NAVY).text(compName, left, 30, { width: headerLeftW, lineGap: 1.5 });

    const addrLine =
      companyProfile.address ||
      'Khasra No. 474, Major Asharam Tyagi Marg, Saddiq Nagar, Ghaziabad, Uttar Pradesh - 201001';
    const contactLine = `Phone: ${companyProfile.phone || '+91 85100 53500'}  |  Email: ${companyProfile.email || 'info@fundingbridge.co.in'}`;
    const addrFullText = `${addrLine}\n${contactLine}`;
    doc.font('Helvetica').fontSize(7.8);
    const addrH = doc.heightOfString(addrFullText, { width: headerLeftW, lineGap: 1.5 });
    const addrY = 30 + compNameH + 4;
    doc.fillColor(MUTED).text(addrFullText, left, addrY, { width: headerLeftW, lineGap: 1.5 });

    drawFundingBridgeLogo(doc, right - 205, 30);

    // Dynamic Divider line cleanly below both header columns
    let y = Math.max(addrY + addrH + 8, 86);
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1.5).strokeColor(NAVY).stroke();
    doc.moveTo(left, y + 2.5).lineTo(right, y + 2.5).lineWidth(0.8).strokeColor(GOLD).stroke();

    // 2. Centered Invoice Title & Number
    y += 9;
    const docTitle = (invoice.invoiceType || 'Proforma Invoice').toUpperCase();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(14).text(docTitle, left, y, {
      width: contentWidth,
      align: 'center',
    });
    y += 17;
    doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(9.5).text(`#${invoice.invoiceNumber}`, left, y, {
      width: contentWidth,
      align: 'center',
    });

    // 3. Status & Dates Band
    y += 15;
    doc.rect(left, y, contentWidth, 32).fillAndStroke(LIGHT_BG, BORDER);
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(8.2).text(
      `STATUS: ${(invoice.status || 'Issued').toUpperCase()}`,
      left + 12,
      y + 11,
      { width: 240 }
    );
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(8);
    doc.text('ISSUE DATE:', right - 175, y + 6, { width: 75 });
    doc.text('DUE DATE:', right - 175, y + 18, { width: 75 });
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8);
    doc.text(toISTDateKey(invoice.issueDate), right - 95, y + 6, { width: 83, align: 'right' });
    doc.text(toISTDateKey(invoice.dueDate), right - 95, y + 18, { width: 83, align: 'right' });

    // 4. Two-Column Section: BILLING TO & IDENTIFICATION (Left) + EMPLOYEE OWNERSHIP & SCHEMES (Right)
    y += 40;
    const colGap = 12;
    const leftColW = 285;
    const rightColX = left + leftColW + colGap;
    const rightColW = contentWidth - leftColW - colGap;

    const billingName = invoice.clientName || client?.clientName || '';
    const contactPerson = invoice.clientContactPerson || client?.contactPerson || '';
    const addrObj = client?.address || {};
    const billingAddrStr =
      invoice.clientBillingAddress ||
      [addrObj.line1, addrObj.line2, addrObj.city].filter(Boolean).join(', ');
    const stateStr = invoice.clientState || addrObj.state || '';
    const pinStr = invoice.clientPincode || addrObj.pincode || '';
    const statePinLine = [stateStr ? `State: ${stateStr}` : '', pinStr ? `PIN: ${pinStr}` : '']
      .filter(Boolean)
      .join('  |  ');

    const aadhaarVal = invoice.clientAadhaar || client?.aadhaarNumber || client?.businessDetails?.aadhaar || '';
    const panVal = invoice.clientPan || client?.businessDetails?.pan || '';
    const gstinVal = invoice.clientGstin || client?.gstin || '';

    const leftBodyLines = [
      billingName,
      contactPerson && contactPerson !== billingName ? `Attn: ${contactPerson}` : '',
      billingAddrStr,
      statePinLine,
      client?.mobile ? `Mobile: ${client.mobile}` : '',
      client?.email ? `Email: ${client.email}` : '',
    ].filter(Boolean);

    const idLines = [
      `Aadhaar No.: ${aadhaarVal || 'Not Provided'}`,
      `PAN Card: ${panVal || 'Not Provided'}`,
      `GSTIN: ${gstinVal || 'Not Provided'}`,
    ];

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
        : invoice.schemeName) || '—';

    const ownershipLines = [
      `Client Owner: ${ownerDisplay}`,
      `Closed By: ${closedByDisplay}`,
      `Schemes: ${schemesDisplay}`,
      `GST Type: ${invoice.gstType === 'IGST' ? 'Inter-State (IGST)' : invoice.gstType === 'NONE' ? 'Exempt / No GST' : 'Intra-State (CGST + SGST)'}`,
    ];

    doc.font('Helvetica').fontSize(8);
    const leftTextH = doc.heightOfString(leftBodyLines.join('\n'), { width: leftColW - 20, lineGap: 1.8 });
    doc.font('Helvetica').fontSize(7.8);
    const idTextH = doc.heightOfString(idLines.join('\n'), { width: leftColW - 20, lineGap: 1.8 });
    const rightTextH = doc.heightOfString(ownershipLines.join('\n'), { width: rightColW - 20, lineGap: 2.2 });

    const twoColBoxH = Math.max(22 + leftTextH + 16 + idTextH + 12, 22 + rightTextH + 14, 96);

    // Draw Left Box
    doc.rect(left, y, leftColW, twoColBoxH).strokeColor(BORDER).lineWidth(0.75).stroke();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(8.5).text('BILLING TO & IDENTIFICATION', left + 10, y + 8);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(8).text(leftBodyLines.join('\n'), left + 10, y + 21, {
      width: leftColW - 20,
      lineGap: 1.8,
    });
    const idTopY = y + 21 + leftTextH + 6;
    doc.fillColor(NAVY_MID).font('Helvetica-Bold').fontSize(7.5).text('CLIENT IDENTIFICATION', left + 10, idTopY);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(7.8).text(idLines.join('\n'), left + 10, idTopY + 10, {
      width: leftColW - 20,
      lineGap: 1.8,
    });

    // Draw Right Box
    doc.rect(rightColX, y, rightColW, twoColBoxH).strokeColor(BORDER).lineWidth(0.75).stroke();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(8.5).text('EMPLOYEE OWNERSHIP & DETAILS', rightColX + 10, y + 8);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(7.8).text(ownershipLines.join('\n'), rightColX + 10, y + 22, {
      width: rightColW - 20,
      lineGap: 2.2,
    });

    y += twoColBoxH + 12;

    // 5. Item Table Header (DESCRIPTION | QTY | RATE | GST | AMOUNT | PAYMENT TERMS)
    const drawTableHeader = (topY) => {
      doc.rect(left, topY, contentWidth, 22).fill(NAVY);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      const cols = {
        desc: { x: left + 8, w: 132 },
        qty: { x: left + 143, w: 26 },
        rate: { x: left + 172, w: 54 },
        gst: { x: left + 229, w: 58 },
        amt: { x: left + 288, w: 64 },
        part: { x: left + 368, w: contentWidth - 374 },
      };
      doc.text('DESCRIPTION', cols.desc.x, topY + 7, { width: cols.desc.w });
      doc.text('QTY', cols.qty.x, topY + 7, { width: cols.qty.w, align: 'right' });
      doc.text('RATE', cols.rate.x, topY + 7, { width: cols.rate.w, align: 'right' });
      doc.text('GST', cols.gst.x, topY + 7, { width: cols.gst.w, align: 'right' });
      doc.text('AMOUNT', cols.amt.x, topY + 7, { width: cols.amt.w, align: 'right' });
      doc.text('PAYMENT TERMS', cols.part.x, topY + 7, { width: cols.part.w });
      return cols;
    };

    let cols = drawTableHeader(y);
    y += 22;

    // Build structured part payment summary text
    let partPaymentText = '';
    if (Array.isArray(invoice.paymentTerms) && invoice.paymentTerms.length > 0) {
      const termLines = invoice.paymentTerms.map((t, idx) => {
        const due = t.dueDate ? ` (Due: ${toISTDateKey(t.dueDate)})` : '';
        const st = t.status ? ` [${t.status}]` : '';
        return `${t.termLabel || `Term ${idx + 1}`}: ${formatINR(t.amount)}${st}${due}`;
      });
      partPaymentText =
        invoice.paymentTerms.length > 1
          ? `${invoice.paymentTerms.length} Terms Payment:\n${termLines.join('\n')}`
          : termLines.join('\n');
    } else if (invoice.partPaymentTypeText) {
      partPaymentText = invoice.partPaymentTypeText;
    } else {
      partPaymentText = 'Full Payment';
    }

    doc.font('Helvetica').fontSize(8).fillColor(DARK_TEXT);
    const items = invoice.items || [];
    items.forEach((item, idx) => {
      const partTextForRow = idx === 0 ? partPaymentText : '';
      const descH = doc.heightOfString(item.description || '', { width: cols.desc.w, lineGap: 1.5 });
      const partH = partTextForRow ? doc.heightOfString(partTextForRow, { width: cols.part.w, lineGap: 1.5 }) : 0;
      const rowHeight = Math.max(30, descH + 14, partH + 14);

      if (y + rowHeight > pageHeight - 52) {
        doc.addPage();
        y = 32;
        cols = drawTableHeader(y);
        y += 22;
      }

      doc.rect(left, y, contentWidth, rowHeight).strokeColor(BORDER).lineWidth(0.6).stroke();
      doc.font('Helvetica').fontSize(8).fillColor(DARK_TEXT);
      doc.text(item.description || '', cols.desc.x, y + 7, { width: cols.desc.w, lineGap: 1.5 });
      doc.text(String(item.quantity || 1), cols.qty.x, y + 7, { width: cols.qty.w, align: 'right' });
      doc.text(Number(item.unitPrice || 0).toLocaleString('en-IN'), cols.rate.x, y + 7, {
        width: cols.rate.w,
        align: 'right',
      });
      doc.text(
        `${Number(item.gstAmount || 0).toLocaleString('en-IN')} (${item.gstPercent ?? 18}%)`,
        cols.gst.x,
        y + 7,
        { width: cols.gst.w, align: 'right' }
      );
      doc.font('Helvetica-Bold').text(formatINR(item.lineTotal), cols.amt.x, y + 7, {
        width: cols.amt.w,
        align: 'right',
      });
      doc.font('Helvetica').fontSize(7.6).text(partTextForRow, cols.part.x, y + 7, {
        width: cols.part.w,
        lineGap: 1.5,
      });
      y += rowHeight;
    });

    // 6. Middle Side-by-Side: PAYMENT DETAILS (Left) + TOTALS & BALANCE BOX (Right)
    y += 12;
    const bank = companyProfile.bankDetails || {};
    const bankLines = [
      `Account Name: ${bank.accountName || 'FUNDINGBRIDGE BUSINESS SOLUTIONS PRIVATE LIMITED'}`,
      `Bank Name: ${bank.bankName || 'IDFC FIRST'}`,
      `Account Number: ${bank.accountNumber || '88881110051'}`,
      `IFSC Code: ${bank.ifsc || 'IDFB0021424'}  |  SWIFT Code: ${bank.swiftCode || 'IDFBINBBMUM'}`,
      `Branch: ${bank.branch || 'GHAZIABAD - INDIRAPURAM 2 BRANCH'}`,
      `UPI ID / QR Code: ${bank.upiId ? bank.upiId : '(if available)'}`,
    ];
    doc.font('Helvetica').fontSize(7.8);
    const bankTextH = doc.heightOfString(bankLines.join('\n'), { width: leftColW - 20, lineGap: 2 });
    const bankBoxH = Math.max(bankTextH + 28, 96);

    const showPaid = Number(invoice.paidAmount || 0) > 0;
    const sumBoxH = Math.max(bankBoxH, showPaid ? 98 : 66);

    if (y + Math.max(bankBoxH, sumBoxH) > pageHeight - 50) {
      doc.addPage();
      y = 32;
    }

    // Left: Payment Details Box
    doc.rect(left, y, leftColW, sumBoxH).strokeColor(BORDER).lineWidth(0.75).stroke();
    doc.fillColor(NAVY_MID).font('Helvetica-Bold').fontSize(8.5).text('PAYMENT DETAILS', left + 10, y + 8);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(7.8).text(bankLines.join('\n'), left + 10, y + 22, {
      width: leftColW - 20,
      lineGap: 2,
    });

    // Right: Summary Box
    doc.rect(rightColX, y, rightColW, sumBoxH).fillAndStroke(LIGHT_BG, BORDER);
    let sy = y + 10;
    const labelW = 115;
    const valX = rightColX + 122;
    const valW = rightColW - 132;

    doc.font('Helvetica').fontSize(8).fillColor(MUTED);
    doc.text('Taxable Amount', rightColX + 10, sy, { width: labelW });
    doc.text(formatINR(invoice.subtotal), valX, sy, { width: valW, align: 'right' });
    sy += 14;

    if (invoice.gstType === 'IGST') {
      doc.text('IGST', rightColX + 10, sy, { width: labelW });
      doc.text(formatINR(invoice.igstAmount ?? invoice.totalGstAmount), valX, sy, { width: valW, align: 'right' });
      sy += 14;
    } else if (invoice.gstType !== 'NONE') {
      doc.text('Total GST (CGST+SGST)', rightColX + 10, sy, { width: labelW });
      doc.text(formatINR(invoice.totalGstAmount), valX, sy, { width: valW, align: 'right' });
      sy += 14;
    }

    doc.moveTo(rightColX + 10, sy).lineTo(rightColX + rightColW - 10, sy).strokeColor(BORDER).lineWidth(0.6).stroke();
    sy += 6;
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(9.5);
    doc.text('Grand Total', rightColX + 10, sy, { width: labelW });
    doc.text(formatINR(invoice.totalAmount), valX, sy, { width: valW, align: 'right' });

    if (showPaid) {
      sy += 16;
      doc.font('Helvetica').fontSize(8.2).fillColor('#15803D');
      doc.text('Paid Amount (Received)', rightColX + 10, sy, { width: labelW });
      doc.text(formatINR(invoice.paidAmount), valX, sy, { width: valW, align: 'right' });
      sy += 14;
      doc.font('Helvetica-Bold').fontSize(8.8).fillColor('#B91C1C');
      doc.text('Balance Due', rightColX + 10, sy, { width: labelW });
      doc.text(formatINR(invoice.remainingAmount), valX, sy, { width: valW, align: 'right' });
    }

    // 7. TERMS & CONDITIONS Box
    y += sumBoxH + 10;
    const defaultTerms =
      invoice.termsAndConditions ||
      invoiceTemplate.termsAndConditions ||
      '1. This Proforma Invoice is issued for payment confirmation purposes only and is not a tax invoice.\n2. The charges mentioned are applicable only to the services specified in this invoice.\n3. The client shall provide the required information and documents for timely execution of the services.\n4. Government fees, statutory charges, and third-party expenses, if any, are payable separately unless specifically mentioned.';

    doc.font('Helvetica').fontSize(7.6);
    const termsTextH = doc.heightOfString(defaultTerms, { width: contentWidth - 20, lineGap: 2 });
    const termsHeight = Math.max(54, termsTextH + 26);

    if (y + termsHeight > pageHeight - 44) {
      doc.addPage();
      y = 32;
    }

    doc.rect(left, y, contentWidth, termsHeight).strokeColor(BORDER).lineWidth(0.75).stroke();
    doc.fillColor(NAVY_MID).font('Helvetica-Bold').fontSize(8.5).text('TERMS & CONDITIONS', left + 10, y + 8);
    doc.fillColor(DARK_TEXT).font('Helvetica').fontSize(7.6).text(defaultTerms, left + 10, y + 20, {
      width: contentWidth - 20,
      lineGap: 2,
    });

    // 8. Footer Declaration (lineBreak: false prevents orphan Page 2 creation)
    const footerY = pageHeight - 30;
    doc.moveTo(left, footerY - 6).lineTo(right, footerY - 6).strokeColor(BORDER).lineWidth(0.5).stroke();
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.8).text(
      invoiceTemplate.footerNote || 'This is a computer generated invoice.',
      left,
      footerY,
      { width: contentWidth, align: 'center', lineBreak: false }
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
