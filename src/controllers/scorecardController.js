const ExcelJS = require('exceljs');
const asyncHandler = require('../utils/asyncHandler');
const scoreLedgerService = require('../services/scoreLedgerService');
const { formatIST } = require('../utils/dateUtils');

exports.overview = asyncHandler(async (req, res) => {
  const data = await scoreLedgerService.getSalesExecOverview(req.user._id, req.query);
  res.json({ success: true, data });
});

exports.myScore = asyncHandler(async (req, res) => {
  const data = await scoreLedgerService.getMyScorecard(req.user._id, req.query);
  res.json({ success: true, data });
});

exports.exportMyScore = asyncHandler(async (req, res) => {
  const data = await scoreLedgerService.getMyScorecard(req.user._id, req.query);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('My Scorecard');
  ws.columns = [
    { header: 'Entry Code', key: 'entryCode', width: 18 },
    { header: 'Date (IST)', key: 'dateIST', width: 20 },
    { header: 'Application #', key: 'applicationNumber', width: 20 },
    { header: 'Service', key: 'serviceName', width: 26 },
    { header: 'Credits (+)', key: 'grossCredit', width: 15 },
    { header: 'GST (-)', key: 'gstDeduction', width: 14 },
    { header: 'Service Ded (-)', key: 'serviceDeduction', width: 16 },
    { header: 'Shared Given (-)', key: 'sharedGiven', width: 16 },
    { header: 'Net Impact', key: 'netScoreImpact', width: 15 },
    { header: 'Running Balance', key: 'runningBalance', width: 16 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2547' } };

  for (const e of data.entries) {
    ws.addRow({
      ...e,
      dateIST: formatIST(e.entryDate),
    });
  }

  const buffer = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="my-scorecard-${req.user.employeeId}.xlsx"`);
  res.send(Buffer.from(buffer));
});
