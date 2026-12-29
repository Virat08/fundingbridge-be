const express = require('express');
const { authenticate } = require('../middleware/auth');
const { authorize, requireRole } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { authLimiter } = require('../middleware/rateLimiter');
const { documentUpload, excelUpload } = require('../config/upload');
const { PERMISSIONS, ROLES } = require('../config/roles');
const schemas = require('../validators/schemas');

const authCtrl = require('../controllers/authController');
const dashCtrl = require('../controllers/dashboardController');
const leadCtrl = require('../controllers/leadController');
const followUpCtrl = require('../controllers/followUpController');
const clientCtrl = require('../controllers/clientController');
const serviceCtrl = require('../controllers/serviceController');
const appCtrl = require('../controllers/applicationController');
const docCtrl = require('../controllers/documentController');
const payCtrl = require('../controllers/paymentController');
const invCtrl = require('../controllers/invoiceController');
const empCtrl = require('../controllers/employeeController');
const attCtrl = require('../controllers/attendanceController');
const commCtrl = require('../controllers/commissionController');
const reportCtrl = require('../controllers/reportController');
const notifCtrl = require('../controllers/notificationController');
const searchCtrl = require('../controllers/searchController');
const settingCtrl = require('../controllers/settingController');
const auditCtrl = require('../controllers/auditLogController');
const hierarchyCtrl = require('../controllers/hierarchyController');
const vqCtrl = require('../controllers/verificationQueueController');
const prCtrl = require('../controllers/paymentRequestController');
const scorecardCtrl = require('../controllers/scorecardController');

const router = express.Router();

// Health check
router.get('/health', (_req, res) => {
  res.json({ success: true, service: 'FundingBridge Enterprise CRM API', timestamp: new Date().toISOString() });
});

// Auth
router.post('/auth/login', authLimiter, validate(schemas.loginSchema), authCtrl.login);
router.post('/auth/refresh', authCtrl.refresh);
router.post('/auth/forgot-password', authLimiter, validate(schemas.forgotPasswordSchema), authCtrl.forgotPassword);
router.post('/auth/reset-password', authLimiter, validate(schemas.resetPasswordSchema), authCtrl.resetPassword);
router.post('/auth/logout', authenticate, authCtrl.logout);
router.get('/auth/me', authenticate, authCtrl.me);
router.post('/auth/change-password', authenticate, validate(schemas.changePasswordSchema), authCtrl.changePassword);

// Payment Gateway Trusted Webhook & Locked Public Payment Portal (HMAC verified)
router.post('/payment-requests/webhook', prCtrl.webhook);
router.get('/public/payment-requests/:requestId', prCtrl.getPublicDetails);
router.post('/public/payment-requests/:requestId/razorpay-order', prCtrl.createPublicRazorpayOrder);
router.post('/public/payment-requests/:requestId/verify-razorpay', prCtrl.verifyPublicRazorpayPayment);

// Protected routes below
router.use(authenticate);

// Dashboard, Sales Exec Overview/Scorecard, Global Search & Notifications
router.get('/dashboard', dashCtrl.getDashboard);
router.get('/sales-exec/overview', authorize(PERMISSIONS.SCORECARD_READ), scorecardCtrl.overview);
router.get('/sales-exec/my-score', authorize(PERMISSIONS.SCORECARD_READ), scorecardCtrl.myScore);
router.get('/sales-exec/my-score/export', authorize(PERMISSIONS.SCORECARD_READ), scorecardCtrl.exportMyScore);
router.get('/search', searchCtrl.search);
router.get('/notifications', notifCtrl.list);
router.patch('/notifications/read-all', notifCtrl.markAllRead);
router.patch('/notifications/:id/read', notifCtrl.markRead);

// Leads & Excel Import/Export
router.get('/leads', authorize(PERMISSIONS.LEADS_READ), leadCtrl.list);
router.get('/leads/statuses', authorize(PERMISSIONS.LEADS_READ), leadCtrl.getStatuses);
router.patch('/leads/statuses', requireRole(ROLES.SUPER_ADMIN), leadCtrl.updateStatuses);
router.get('/leads/check-duplicates', authorize(PERMISSIONS.LEADS_READ), leadCtrl.checkDuplicates);
router.get('/leads/excel/template', authorize(PERMISSIONS.LEADS_BULK_IMPORT), leadCtrl.downloadTemplate);
router.get('/leads/excel/history', authorize(PERMISSIONS.LEADS_BULK_IMPORT), leadCtrl.importHistory);
router.post(
  '/leads/excel/preview',
  authorize(PERMISSIONS.LEADS_BULK_IMPORT),
  excelUpload.single('file'),
  leadCtrl.previewExcel
);
router.post(
  '/leads/excel/import',
  authorize(PERMISSIONS.LEADS_BULK_IMPORT),
  excelUpload.single('file'),
  leadCtrl.importExcel
);
router.get('/leads/export/excel', authorize(PERMISSIONS.LEADS_EXPORT), leadCtrl.exportExcel);
router.post('/leads/bulk-assign', authorize(PERMISSIONS.LEADS_ASSIGN), leadCtrl.bulkAssign);

router.post('/leads', authorize(PERMISSIONS.LEADS_CREATE), validate(schemas.createLeadSchema), leadCtrl.create);
router.get('/leads/:id', authorize(PERMISSIONS.LEADS_READ), leadCtrl.getById);
router.patch('/leads/:id', authorize(PERMISSIONS.LEADS_UPDATE), leadCtrl.update);
router.post('/leads/:id/followup', authorize(PERMISSIONS.LEADS_UPDATE), leadCtrl.logFollowUp);
router.patch('/leads/:id/assign', authorize(PERMISSIONS.LEADS_ASSIGN), leadCtrl.assign);
router.post('/leads/:id/notes', authorize(PERMISSIONS.LEADS_UPDATE), leadCtrl.addNote);
router.post('/leads/:id/management-note', authorize(PERMISSIONS.LEADS_UPDATE), leadCtrl.addManagementNote);
router.delete('/leads/:id', authorize(PERMISSIONS.LEADS_DELETE), leadCtrl.remove);

// Follow-ups & Reminders
router.get('/follow-ups/dashboard', authorize(PERMISSIONS.FOLLOWUPS_READ), followUpCtrl.dashboard);
router.get('/follow-ups/calendar', authorize(PERMISSIONS.FOLLOWUPS_READ), followUpCtrl.calendar);
router.get('/follow-ups/report/export', authorize(PERMISSIONS.REPORTS_VIEW), followUpCtrl.exportReport);
router.get('/follow-ups', authorize(PERMISSIONS.FOLLOWUPS_READ), followUpCtrl.list);
router.get('/follow-ups/reminders', authorize(PERMISSIONS.FOLLOWUPS_READ), followUpCtrl.reminders);
router.post('/follow-ups', authorize(PERMISSIONS.FOLLOWUPS_MANAGE), validate(schemas.createFollowUpSchema), followUpCtrl.create);
router.patch('/follow-ups/:id', authorize(PERMISSIONS.FOLLOWUPS_MANAGE), followUpCtrl.update);

// Clients
router.get('/clients', authorize(PERMISSIONS.CLIENTS_READ), clientCtrl.list);
router.get('/clients/check-duplicates', authorize(PERMISSIONS.CLIENTS_READ), clientCtrl.checkDuplicates);
router.get('/clients/export/excel', authorize(PERMISSIONS.CLIENTS_EXPORT), clientCtrl.exportExcel);
router.post('/clients', authorize(PERMISSIONS.CLIENTS_CREATE), clientCtrl.create);
router.post('/clients/convert/:leadId', authorize(PERMISSIONS.CLIENTS_CONVERT), clientCtrl.convertFromLead);
router.get('/clients/:id', authorize(PERMISSIONS.CLIENTS_READ), clientCtrl.getProfile);
router.patch('/clients/:id', authorize(PERMISSIONS.CLIENTS_UPDATE), clientCtrl.update);
router.delete('/clients/:id', requireRole(ROLES.SUPER_ADMIN), clientCtrl.remove);
router.post('/clients/:id/communications', authorize(PERMISSIONS.CLIENTS_UPDATE), clientCtrl.addCommunication);

// Services & Pricing
router.get('/services', authorize(PERMISSIONS.SERVICES_READ), serviceCtrl.list);
router.get('/services/export/csv', authorize(PERMISSIONS.SERVICES_MANAGE), serviceCtrl.exportCsv);
router.post('/services/import/csv', authorize(PERMISSIONS.SERVICES_MANAGE), excelUpload.single('file'), serviceCtrl.importCsv);
router.post('/services', authorize(PERMISSIONS.SERVICES_MANAGE), validate(schemas.createServiceSchema), serviceCtrl.create);
router.patch('/services/:id', authorize(PERMISSIONS.SERVICES_MANAGE), serviceCtrl.update);

// Applications
router.get('/applications', authorize(PERMISSIONS.APPLICATIONS_READ), appCtrl.list);
router.get('/applications/export/excel', authorize(PERMISSIONS.APPLICATIONS_EXPORT), appCtrl.exportExcel);
router.post('/applications', authorize(PERMISSIONS.APPLICATIONS_CREATE), validate(schemas.createApplicationSchema), appCtrl.create);
router.get('/applications/:id', authorize(PERMISSIONS.APPLICATIONS_READ), appCtrl.getById);
router.patch('/applications/:id', authorize(PERMISSIONS.APPLICATIONS_UPDATE), appCtrl.update);
router.patch('/applications/:id/status', authorize(PERMISSIONS.APPLICATIONS_UPDATE), appCtrl.updateStatus);
router.post('/applications/:id/remarks', authorize(PERMISSIONS.APPLICATIONS_UPDATE), appCtrl.addRemark);
router.delete('/applications/:id', requireRole(ROLES.SUPER_ADMIN), appCtrl.remove);

// Verification Queue (Sales Exec submits; ONLY Admin/Super Admin approves)
router.get('/verification-queue', authorize(PERMISSIONS.VERIFICATION_SUBMIT), vqCtrl.list);
router.post('/verification-queue', authorize(PERMISSIONS.VERIFICATION_SUBMIT), documentUpload.single('file'), vqCtrl.submit);
router.patch('/verification-queue/:id/review', authorize(PERMISSIONS.VERIFICATION_APPROVE), vqCtrl.review);
router.delete('/verification-queue/:id', requireRole(ROLES.SUPER_ADMIN), vqCtrl.remove);

// Payment Requests (Gateway link generation & Admin reconciliation)
router.get('/payment-requests', authorize(PERMISSIONS.PAYMENT_REQUESTS_READ), prCtrl.list);
router.post('/payment-requests', authorize(PERMISSIONS.PAYMENT_REQUESTS_CREATE), validate(schemas.createPaymentRequestSchema), prCtrl.create);
router.post('/payment-requests/:id/generate-link', authorize(PERMISSIONS.PAYMENT_REQUESTS_CREATE), prCtrl.generateLink);
router.patch('/payment-requests/:id/cancel', authorize(PERMISSIONS.PAYMENT_REQUESTS_CREATE), prCtrl.cancel);
router.post('/payment-requests/:id/reconcile', authorize(PERMISSIONS.PAYMENT_REQUESTS_RECONCILE), prCtrl.reconcile);
router.delete('/payment-requests/:id', requireRole(ROLES.SUPER_ADMIN), prCtrl.remove);

// Documents (Encrypted Private Vault)
router.get('/documents', authorize(PERMISSIONS.DOCUMENTS_READ), docCtrl.list);
router.get('/documents/summary', authorize(PERMISSIONS.DOCUMENTS_READ), docCtrl.summary);
router.post('/documents', authorize(PERMISSIONS.DOCUMENTS_UPLOAD), documentUpload.single('file'), docCtrl.upload);
router.patch('/documents/:id', authorize(PERMISSIONS.DOCUMENTS_UPLOAD), docCtrl.updateMeta);
router.get('/documents/:id/download', authorize(PERMISSIONS.DOCUMENTS_READ), docCtrl.download);
router.get('/documents/:id/access-logs', authorize(PERMISSIONS.DOCUMENTS_READ), docCtrl.accessLogs);
router.delete('/documents/:id', authorize(PERMISSIONS.DOCUMENTS_DELETE), docCtrl.remove);

// Invoices & Payments
router.get('/invoices', authorize(PERMISSIONS.INVOICES_READ), invCtrl.list);
router.post('/invoices', authorize(PERMISSIONS.INVOICES_MANAGE), validate(schemas.createInvoiceSchema), invCtrl.create);
router.get('/invoices/:id/pdf', authorize(PERMISSIONS.INVOICES_READ), invCtrl.downloadPdf);
router.post('/invoices/:id/convert-to-tax', authorize(PERMISSIONS.INVOICES_MANAGE), invCtrl.convertToTax);
router.post('/invoices/:id/email', authorize(PERMISSIONS.INVOICES_READ), invCtrl.emailInvoice);
router.delete('/invoices/:id', requireRole(ROLES.SUPER_ADMIN), invCtrl.remove);

router.get('/payments', authorize(PERMISSIONS.PAYMENTS_READ), payCtrl.list);
router.get('/payments/:id', authorize(PERMISSIONS.PAYMENTS_READ), payCtrl.getById);
router.post('/payments', authorize(PERMISSIONS.PAYMENTS_CREATE), validate(schemas.recordPaymentSchema), payCtrl.create);
router.patch('/payments/:id/verify', authorize(PERMISSIONS.PAYMENTS_VERIFY), payCtrl.verify);
router.delete('/payments/:id', requireRole(ROLES.SUPER_ADMIN), payCtrl.remove);

// Employees & Hierarchy
router.get('/employees', empCtrl.list);
router.get('/employees/options', empCtrl.listOptions);
router.post('/employees', authorize(PERMISSIONS.EMPLOYEES_CREATE), validate(schemas.createEmployeeSchema), empCtrl.create);
router.get('/employees/:id', empCtrl.getProfile);
router.patch('/employees/:id', authorize(PERMISSIONS.EMPLOYEES_MANAGE), empCtrl.update);
router.post('/employees/:id/reset-password', authorize(PERMISSIONS.EMPLOYEES_MANAGE), empCtrl.resetPassword);

router.get('/hierarchy', requireRole(ROLES.SUPER_ADMIN, ROLES.ADMIN), hierarchyCtrl.getOverview);
router.patch('/hierarchy/reassign', requireRole(ROLES.SUPER_ADMIN), hierarchyCtrl.reassignUser);
router.patch('/hierarchy/user-permissions/:id', requireRole(ROLES.SUPER_ADMIN), hierarchyCtrl.updateUserPermissions);

// Attendance
router.get('/attendance', authorize(PERMISSIONS.ATTENDANCE_SELF), attCtrl.list);
router.post('/attendance/check-in', authorize(PERMISSIONS.ATTENDANCE_SELF), attCtrl.checkIn);
router.post('/attendance/check-out', authorize(PERMISSIONS.ATTENDANCE_SELF), attCtrl.checkOut);
router.post('/attendance/:id/correction', authorize(PERMISSIONS.ATTENDANCE_SELF), attCtrl.requestCorrection);
router.patch('/attendance/:id/correction-review', authorize(PERMISSIONS.ATTENDANCE_MANAGE), attCtrl.reviewCorrection);
router.post('/attendance/admin-mark', authorize(PERMISSIONS.ATTENDANCE_MANAGE), attCtrl.adminMark);

// Commissions
router.get('/commissions', authorize(PERMISSIONS.COMMISSIONS_READ), commCtrl.list);
router.get('/commissions/statement/:employeeId?', authorize(PERMISSIONS.COMMISSIONS_READ), commCtrl.statement);
router.patch('/commissions/:id/status', authorize(PERMISSIONS.COMMISSIONS_MANAGE), commCtrl.updateStatus);

// Reports
router.get('/reports/:type/export', authorize(PERMISSIONS.REPORTS_EXPORT), reportCtrl.exportReport);
router.get('/reports/:type', reportCtrl.getReport);

// Settings & Roles & Audit Logs (Super Admin)
router.get('/settings/public-config', settingCtrl.getPublicConfig);
router.get('/settings', requireRole(ROLES.SUPER_ADMIN, ROLES.ADMIN), settingCtrl.getSettings);
router.patch('/settings', requireRole(ROLES.SUPER_ADMIN), settingCtrl.updateSettings);
router.patch('/settings/roles/:roleId', requireRole(ROLES.SUPER_ADMIN), settingCtrl.updateRolePermissions);
router.get('/audit-logs', requireRole(ROLES.SUPER_ADMIN), auditCtrl.list);

module.exports = router;
