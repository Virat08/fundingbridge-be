const { z } = require('zod');

const loginSchema = z.object({
  email: z.string().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

const forgotPasswordSchema = z.object({
  email: z.string().email('Valid email is required'),
});

const resetPasswordSchema = z.object({
  token: z.string().min(10, 'Valid reset token required'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const createLeadSchema = z
  .object({
    clientName: z.string().optional(),
    businessName: z.string().optional(),
    contactPerson: z.string().optional(),
    mobile: z.string().optional(),
    contactNo: z.string().optional(),
    alternateMobile: z.string().optional(),
    email: z.string().email().optional().or(z.literal('')),
    businessType: z.string().optional(),
    companyName: z.string().optional(),
    address: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    requiredFundingAmount: z.coerce.number().min(0).optional(),
    interestedService: z.string().optional().nullable(),
    interestedServiceName: z.string().optional(),
    leadSource: z.string().optional(),
    assignedTo: z.string().optional().nullable(),
    allottedToName: z.string().optional(),
    status: z.string().optional(),
    remarks: z.string().optional(),
    remarks2: z.string().optional(),
    remarks3: z.string().optional(),
    priority: z.enum(['Low', 'Medium', 'High', 'Urgent']).optional(),
    leadCreationDate: z.string().optional(),
    date: z.string().optional(),
    nextFollowUpDate: z.string().optional().nullable(),
    initialNote: z.string().optional(),
    allowDuplicate: z.boolean().optional(),
  })
  .refine((d) => Boolean((d.clientName || d.businessName || d.contactPerson || '').trim()), {
    message: 'Client Name is required',
  })
  .refine((d) => Boolean((d.mobile || d.contactNo || '').replace(/\D/g, '').length >= 7), {
    message: 'Valid Contact No. is required',
  });

const createFollowUpSchema = z.object({
  leadId: z.string().optional().nullable(),
  clientId: z.string().optional().nullable(),
  applicationId: z.string().optional().nullable(),
  assignedTo: z.string().optional().nullable(),
  type: z.enum(['Callback', 'Meeting', 'Document Follow-up', 'Proposal Follow-up', 'Payment Reminder', 'General']).optional(),
  title: z.string().min(2, 'Follow-up title is required'),
  notes: z.string().optional(),
  scheduledAt: z.string().min(1, 'Scheduled date/time is required'),
  reminderAt: z.string().optional(),
});

const createEmployeeSchema = z.object({
  employeeId: z.string().optional(),
  fullName: z.string().min(2, 'Full name is required'),
  email: z.string().email('Valid email is required'),
  mobile: z.string().min(10, 'Valid mobile number is required'),
  password: z.string().min(8, 'Initial password must be at least 8 characters'),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'SALES_MANAGER', 'SALES_EXECUTIVE']),
  designation: z.string().optional(),
  department: z.string().optional(),
  joiningDate: z.string().optional(),
  salary: z.coerce.number().min(0).optional(),
  reportingManager: z.string().optional().nullable(),
  commissionStructure: z.any().optional(),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
});

const createServiceSchema = z.object({
  code: z.string().min(2),
  name: z.string().min(1),
  category: z.enum([
    'Business Registration',
    'Government Registrations',
    'Funding and Government Schemes',
    'Digital Services',
    'Consultancy & Advisory',
    'Certifications & Compliance',
  ]).optional(),
  description: z.string().optional(),
  sellingPrice: z.coerce.number().min(0).nullable().optional(),
  basePrice: z.coerce.number().min(0).nullable().optional(),
  gstPercent: z.coerce.number().min(0).max(100).default(18),
  serviceDeduction: z.coerce.number().min(0).nullable().optional(),
  maxDiscountPercent: z.coerce.number().min(0).max(100).optional(),
  color: z.string().optional(),
  eligibilityInfo: z.string().optional(),
  estimatedTimelineDays: z.coerce.number().min(1).optional(),
  paymentMilestones: z.array(z.any()).optional(),
  commissionRule: z.any().optional(),
  isActive: z.boolean().optional(),
});

const createApplicationSchema = z.object({
  clientId: z.string().min(1, 'Client ID is required'),
  serviceId: z.string().optional().nullable(),
  serviceName: z.string().optional(),
  services: z.array(z.any()).optional(),
  schemeName: z.string().optional(),
  schemes: z.array(z.string()).optional(),
  applicationTitle: z.string().optional(),
  applicationDescription: z.string().optional(),
  projectDetails: z.string().optional(),
  specialInstructions: z.string().optional(),
  fundingRequired: z.coerce.number().min(0).optional(),
  agreedAmount: z.coerce.number().min(0).optional(),
  gstMode: z.enum(['inclusive', 'exclusive', 'none']).optional(),
  gstPercent: z.coerce.number().min(0).max(100).optional(),
  paymentTerm: z.string().optional(),
  paymentTerms: z.array(z.any()).optional(),
  initialPaymentAmount: z.coerce.number().min(0).optional(),
  shareGivenPercent: z.coerce.number().min(0).max(100).optional(),
  sharedGiven: z.coerce.number().min(0).optional(),
  owners: z.array(z.any()).optional(),
  identification: z.any().optional(),
  internalRemarksText: z.string().optional(),
  applicationDate: z.string().optional(),
  autoGenerateInvoice: z.boolean().optional(),
  assignedTo: z.string().optional().nullable(),
  closeByEmployee: z.string().optional().nullable(),
  teamMembers: z.array(z.string()).optional(),
  nextActionDate: z.string().optional().nullable(),
  nextActionNote: z.string().optional(),
  portalReferenceNumber: z.string().optional(),
});

const createPaymentRequestSchema = z
  .object({
    clientId: z.string().optional().nullable(),
    newClient: z
      .object({
        clientName: z.string().min(1, 'Client/Company name is required'),
        contactPerson: z.string().min(1, 'Contact person is required'),
        mobile: z.string().min(7, 'Valid mobile number is required'),
        alternateMobile: z.string().optional(),
        email: z.string().optional(),
        businessType: z.string().optional(),
        pan: z.string().optional(),
        aadhaarNumber: z.string().optional(),
        gstin: z.string().optional(),
        addressLine1: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        pincode: z.string().optional(),
        closedBy: z.string().optional().nullable(),
      })
      .optional()
      .nullable(),
    applicationId: z.string().optional().nullable(),
    serviceId: z.string().optional().nullable(),
    schemes: z.array(z.string()).optional(),
    schemeName: z.string().optional(),
    description: z.string().min(2, 'Description is required'),
    baseAmount: z.coerce.number().positive('Base amount must be positive'),
    discountAmount: z.coerce.number().min(0).optional(),
    gstPercent: z.coerce.number().min(0).max(100).optional(),
    amount: z.coerce.number().positive().optional(),
    generateLink: z.boolean().optional(),
    expiresAt: z.string().optional(),
  })
  .refine((d) => Boolean(d.clientId || d.newClient), {
    message: 'Either an existing Client ID or New Client details are required',
  });

const createInvoiceSchema = z.object({
  clientId: z.string().min(1, 'Client ID is required'),
  applicationId: z.string().optional().nullable(),
  invoiceType: z.enum(['Proforma Invoice', 'Tax Invoice', 'Credit Note']).optional(),
  gstType: z.enum(['CGST_SGST', 'IGST', 'NONE']).optional(),
  dueDate: z.string().optional(),
  issueDate: z.string().optional(),
  notes: z.string().optional(),
  termsAndConditions: z.string().optional(),
  partPaymentTypeText: z.string().optional(),
  paymentTerms: z.array(z.any()).optional(),
  initialPaymentReceived: z.coerce.number().min(0).optional(),
  paymentMode: z.string().optional(),
  transactionReference: z.string().optional(),
  assignedTo: z.string().optional().nullable(),
  closedBy: z.string().optional().nullable(),
  shareGivenPercent: z.coerce.number().min(0).max(100).optional(),
  sharedGiven: z.coerce.number().min(0).optional(),
  schemes: z.array(z.string()).optional(),
  schemeName: z.string().optional(),
  clientPan: z.string().optional(),
  clientAadhaar: z.string().optional(),
  clientGstin: z.string().optional(),
  items: z
    .array(
      z.object({
        serviceId: z.string().optional().nullable(),
        description: z.string().min(1),
        sacCode: z.string().optional(),
        quantity: z.coerce.number().min(1).default(1),
        unitPrice: z.coerce.number().min(0),
        gstPercent: z.coerce.number().min(0).max(100).optional(),
      })
    )
    .min(1),
});

const recordPaymentSchema = z.object({
  invoiceId: z.string().min(1, 'Invoice ID is required'),
  amountReceived: z.coerce.number().positive('Amount must be positive'),
  paymentDate: z.string().optional(),
  paymentMode: z
    .enum(['UPI', 'NEFT', 'RTGS', 'IMPS', 'Bank Transfer', 'Cheque', 'Card', 'Cash', 'Razorpay', 'Other'])
    .optional(),
  transactionReference: z.string().optional(),
  notes: z.string().optional(),
  withGst: z.union([z.boolean(), z.string()]).optional(),
  gstPercent: z.coerce.number().min(0).max(100).optional(),
  confirmVerification: z.boolean().optional(),
  verificationNotes: z.string().optional(),
});

module.exports = {
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  createLeadSchema,
  createFollowUpSchema,
  createEmployeeSchema,
  createServiceSchema,
  createApplicationSchema,
  createPaymentRequestSchema,
  createInvoiceSchema,
  recordPaymentSchema,
};
