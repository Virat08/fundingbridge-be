const mongoose = require('mongoose');

const DOCUMENT_CATEGORIES = [
  'Agreement',
  'Pitch Deck',
  'Detailed Project Report',
  'Application Documents',
  'Other Supporting Documents',
  'PAN',
  'Aadhaar',
  'GST Certificate',
  'Udyam Certificate',
  'Incorporation Certificate',
  'Bank Statements',
  'Financial Statements',
  'Project Reports',
];

const documentVersionSchema = new mongoose.Schema(
  {
    versionNumber: { type: Number, required: true },
    storageProvider: { type: String, enum: ['local', 'cloudinary'], default: 'local' },
    storageKey: { type: String, required: true },
    cloudinaryPublicId: { type: String, default: '' },
    cloudinaryResourceType: { type: String, default: '' },
    cloudinaryDeliveryType: { type: String, default: '' },
    cloudinaryVersion: { type: Number, default: null },
    cloudinaryFormat: { type: String, default: '' },
    cloudinaryUrl: { type: String, default: '' },
    originalFilename: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    isEncrypted: { type: Boolean, default: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const documentSchema = new mongoose.Schema(
  {
    documentCode: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true, trim: true },
    category: { type: String, required: true, enum: DOCUMENT_CATEGORIES, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null, index: true },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null, index: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', default: null, index: true },
    ownerEmployee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    currentVersion: { type: Number, default: 1 },
    versions: [documentVersionSchema],
    status: {
      type: String,
      enum: ['Uploaded', 'Under Review', 'Verified', 'Needs Revision'],
      default: 'Uploaded',
    },
    remarks: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    accessLogs: [
      {
        action: { type: String, enum: ['upload', 'preview', 'download', 'version_upload', 'delete'], required: true },
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        ipAddress: { type: String, default: '' },
        accessedAt: { type: Date, default: Date.now },
      },
    ],
    isDeleted: { type: Boolean, default: false, index: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

const Document = mongoose.model('Document', documentSchema);
Document.DOCUMENT_CATEGORIES = DOCUMENT_CATEGORIES;

module.exports = Document;
