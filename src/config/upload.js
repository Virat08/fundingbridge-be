const path = require('path');
const multer = require('multer');
const env = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

const ALLOWED_DOC_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
]);

const ALLOWED_DOC_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.csv']);

const ALLOWED_EXCEL_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/octet-stream',
  'text/csv',
  'application/csv',
]);
const ALLOWED_EXCEL_EXTS = new Set(['.xlsx', '.xls', '.csv']);

const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_DOC_EXTS.has(ext) || !ALLOWED_DOC_MIMES.has(file.mimetype)) {
      return cb(new AppError(`Unsupported file type (${ext} / ${file.mimetype}). Allowed: PDF, JPG, PNG, WEBP, DOC/DOCX, XLS/XLSX, CSV`, 400, 'INVALID_FILE_TYPE'));
    }
    cb(null, true);
  },
});

const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXCEL_EXTS.has(ext) || (!ALLOWED_EXCEL_MIMES.has(file.mimetype) && !file.mimetype.includes('spreadsheet'))) {
      return cb(new AppError('Only .xlsx, .xls, or .csv files are allowed', 400, 'INVALID_EXCEL_FILE'));
    }
    cb(null, true);
  },
});

module.exports = { documentUpload, excelUpload };
