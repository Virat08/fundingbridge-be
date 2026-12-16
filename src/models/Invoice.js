const mongoose = require('mongoose');

const invoiceItemSchema = new mongoose.Schema(
  {
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', default: null },
    description: { type: String, required: true, trim: true },
    sacCode: { type: String, trim: true, default: '998311' },
    quantity: { type: Number, required: true, min: 1, default: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    gstPercent: { type: Number, required: true, min: 0, max: 100, default: 18 },
    taxableAmount: { type: Number, required: true, min: 0 },
    gstAmount: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const invoiceSchema = new mongoose.Schema(
  {
    invoiceNumber: { type: String, required: true, unique: true, index: true },
    invoiceType: {
      type: String,
      enum: ['Proforma Invoice', 'Tax Invoice', 'Credit Note'],
      default: 'Proforma Invoice',
      index: true,
    },
    parentProformaInvoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    convertedToTaxInvoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    supersededByTaxInvoice: { type: Boolean, default: false, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    clientName: { type: String, required: true, trim: true },
    clientContactPerson: { type: String, trim: true, default: '' },
    clientBillingAddress: { type: String, trim: true, default: '' },
    clientState: { type: String, trim: true, default: '' },
    clientPincode: { type: String, trim: true, default: '' },
    clientGstin: { type: String, trim: true, uppercase: true, default: '' },
    clientPan: { type: String, trim: true, uppercase: true, default: '' },
    clientAadhaar: { type: String, trim: true, default: '' },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', default: null },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    clientOwnerName: { type: String, trim: true, default: '' },
    closedByName: { type: String, trim: true, default: '' },
    shareGivenPercent: { type: Number, default: 0, min: 0, max: 100 },
    sharedGiven: { type: Number, default: 0, min: 0 },
    schemeName: { type: String, trim: true, default: '' },
    schemes: [{ type: String, trim: true }],
    items: { type: [invoiceItemSchema], validate: (v) => v.length > 0 },
    partPaymentTypeText: { type: String, trim: true, default: '' },
    paymentTerms: [
      {
        termLabel: String,
        amount: Number,
        dueDate: Date,
        status: { type: String, default: 'Pending' },
      },
    ],
    subtotal: { type: Number, required: true, min: 0 },
    gstType: { type: String, enum: ['CGST_SGST', 'IGST', 'NONE'], default: 'CGST_SGST' },
    cgstAmount: { type: Number, default: 0, min: 0 },
    sgstAmount: { type: Number, default: 0, min: 0 },
    igstAmount: { type: Number, default: 0, min: 0 },
    totalGstAmount: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    remainingAmount: { type: Number, required: true, min: 0 },
    issueDate: { type: Date, default: Date.now, index: true },
    dueDate: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: ['Draft', 'Issued', 'Pending', 'Partially Paid', 'Paid', 'Overdue', 'Refunded', 'Cancelled'],
      default: 'Issued',
      index: true,
    },
    termsAndConditions: { type: String, default: '' },
    notes: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Invoice', invoiceSchema);
