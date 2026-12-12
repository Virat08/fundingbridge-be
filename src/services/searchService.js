const Lead = require('../models/Lead');
const Client = require('../models/Client');
const Application = require('../models/Application');
const User = require('../models/User');
const Payment = require('../models/Payment');
const Invoice = require('../models/Invoice');
const Service = require('../models/Service');
const { buildOwnershipScope, getTeamUserIds, hasCompanyWideScope } = require('../middleware/rbac');
const { ROLES } = require('../config/roles');

async function globalSearch(q, user) {
  const term = String(q || '').trim();
  if (!term) {
    return { leads: [], clients: [], applications: [], invoices: [], services: [], employees: [], payments: [] };
  }

  const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const [leadScope, clientScope, paymentScope, invoiceScope] = await Promise.all([
    buildOwnershipScope(user, 'assignedTo'),
    buildOwnershipScope(user, 'assignedTo'),
    buildOwnershipScope(user, 'assignedTo'),
    buildOwnershipScope(user, 'assignedTo'),
  ]);

  let appScope = {};
  if (user.role === ROLES.SALES_EXECUTIVE) {
    appScope = { $or: [{ assignedTo: user._id }, { teamMembers: user._id }] };
  } else if (!hasCompanyWideScope(user)) {
    const teamIds = await getTeamUserIds(user);
    appScope = { $or: [{ assignedTo: { $in: teamIds } }, { teamMembers: { $in: teamIds } }] };
  }

  const employeePromise = hasCompanyWideScope(user)
    ? User.find({ $or: [{ fullName: rx }, { employeeId: rx }, { email: rx }, { mobile: rx }] })
        .select('employeeId fullName email role designation status')
        .limit(6)
        .lean()
    : [ROLES.ADMIN, ROLES.SALES_MANAGER].includes(user.role)
      ? User.find({
          reportingManager: user._id,
          $or: [{ fullName: rx }, { employeeId: rx }, { email: rx }, { mobile: rx }],
        })
          .select('employeeId fullName email role designation status')
          .limit(6)
          .lean()
      : Promise.resolve([]);

  const [leads, clients, applications, invoices, services, employees, payments] = await Promise.all([
    Lead.find({
      ...leadScope,
      isDeleted: false,
      $or: [{ leadId: rx }, { businessName: rx }, { contactPerson: rx }, { mobile: rx }, { email: rx }],
    })
      .select('leadId businessName contactPerson mobile status')
      .limit(6)
      .lean(),
    Client.find({
      ...clientScope,
      $or: [{ clientId: rx }, { clientName: rx }, { contactPerson: rx }, { mobile: rx }, { gstin: rx }],
    })
      .select('clientId clientName contactPerson mobile outstandingAmount')
      .limit(6)
      .lean(),
    Application.find({
      ...appScope,
      $or: [{ applicationId: rx }, { applicationTitle: rx }, { clientName: rx }, { serviceName: rx }],
    })
      .select('applicationId applicationTitle clientName currentStatus')
      .limit(6)
      .lean(),
    Invoice.find({
      ...invoiceScope,
      $or: [{ invoiceNumber: rx }, { clientName: rx }, { invoiceType: rx }],
    })
      .select('invoiceNumber invoiceType clientName totalAmount status')
      .limit(6)
      .lean(),
    Service.find({
      ...(user.role === ROLES.SALES_EXECUTIVE ? { isActive: true } : {}),
      $or: [{ name: rx }, { code: rx }, { category: rx }],
    })
      .select('code name category color sellingPrice serviceDeduction isActive')
      .limit(6)
      .lean(),
    employeePromise,
    Payment.find({
      ...paymentScope,
      $or: [{ paymentId: rx }, { invoiceNumber: rx }, { clientName: rx }, { transactionReference: rx }],
    })
      .select('paymentId invoiceNumber clientName amountReceived paymentStatus verificationStatus')
      .limit(6)
      .lean(),
  ]);

  return { leads, clients, applications, invoices, services, employees, payments };
}

module.exports = { globalSearch };
