const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_key_for_cloudinary_suite_12345';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_for_cloudinary_suite_12345';
process.env.DOCUMENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { connectDatabase } = require('../src/config/db');
const { ROLES } = require('../src/config/roles');
const User = require('../src/models/User');
const cloudinaryService = require('../src/services/cloudinaryService');
const documentService = require('../src/services/documentService');
const env = require('../src/config/env');

let replSet;
let ownerUser;
let otherUser;
let tempVaultDir;

test.before(async () => {
  tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-cld-vault-'));
  env.STORAGE_DIR = tempVaultDir;

  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replSet.getUri());

  ownerUser = await User.create({
    employeeId: 'FB-EMP-TEST-1',
    fullName: 'Owner Exec',
    email: 'owner.cld@fundingbridge.co.in',
    mobile: '9800000001',
    passwordHash: 'hashed',
    role: ROLES.SALES_EXECUTIVE,
    designation: 'Sales Executive',
  });

  otherUser = await User.create({
    employeeId: 'FB-EMP-TEST-2',
    fullName: 'Other Exec',
    email: 'other.cld@fundingbridge.co.in',
    mobile: '9800000002',
    passwordHash: 'hashed',
    role: ROLES.SALES_EXECUTIVE,
    designation: 'Sales Executive',
  });
});

test.after(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
  if (tempVaultDir && fs.existsSync(tempVaultDir)) {
    fs.rmSync(tempVaultDir, { recursive: true, force: true });
  }
});

test('CLD-01: cloudinaryService selects correct resource types, folders, and signed URLs', async () => {
  assert.equal(cloudinaryService.resolveResourceType('application/pdf', false), 'raw');
  assert.equal(cloudinaryService.resolveResourceType('image/png', false), 'image');
  assert.equal(cloudinaryService.resolveResourceType('image/png', true), 'raw');

  const rawId = cloudinaryService.buildPublicId('PAN Card Front.pdf', 'raw', false);
  assert.match(rawId, /^pan-card-front-[a-f0-9]+\.pdf$/);

  const imgId = cloudinaryService.buildPublicId('Receipt Image.png', 'image', false);
  assert.match(imgId, /^receipt-image-[a-f0-9]+$/);

  const prevUrl = process.env.CLOUDINARY_URL;
  const prevEnvUrl = env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = '';
  env.CLOUDINARY_URL = '';
  process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';
  process.env.CLOUDINARY_API_KEY = 'testkey123';
  process.env.CLOUDINARY_API_SECRET = 'testsecret456';
  process.env.STORAGE_PROVIDER = 'cloudinary';

  assert.equal(cloudinaryService.isCloudinaryEnabled(), true);

  const signed = cloudinaryService.getSignedDownloadUrl({
    publicId: 'fundingbridge-crm/documents/pan/pan-123.pdf',
    resourceType: 'raw',
    deliveryType: 'authenticated',
  });
  process.env.CLOUDINARY_URL = prevUrl || '';
  env.CLOUDINARY_URL = prevEnvUrl || '';
  assert.ok(signed.includes('https://api.cloudinary.com/v1_1/testcloud/raw/download'));
  assert.ok(signed.includes('signature='));
  assert.ok(signed.includes('type=authenticated'));

  let capturedOptions = null;
  let capturedBytes = null;
  const mockClient = {
    uploader: {
      upload_stream(options, cb) {
        capturedOptions = options;
        const chunks = [];
        return {
          end(buf) {
            chunks.push(buf);
            capturedBytes = Buffer.concat(chunks);
            cb(null, {
              public_id: `${options.folder}/${options.public_id}`,
              resource_type: options.resource_type,
              type: options.type,
              version: 1700000001,
              format: '',
              secure_url: `https://res.cloudinary.com/testcloud/raw/authenticated/v1700000001/${options.folder}/${options.public_id}`,
              bytes: capturedBytes.length,
            });
          },
        };
      },
    },
  };

  const samplePdf = Buffer.from('%PDF-1.4\nhello-cloudinary');
  const uploaded = await cloudinaryService.uploadBuffer({
    buffer: samplePdf,
    originalFilename: 'Client Agreement.pdf',
    mimeType: 'application/pdf',
    category: 'Agreement',
    isEncrypted: false,
    uploaderClient: mockClient,
  });

  assert.equal(uploaded.storageProvider, 'cloudinary');
  assert.equal(uploaded.resourceType, 'raw');
  assert.equal(uploaded.deliveryType, 'authenticated');
  assert.equal(capturedOptions.folder, 'fundingbridge-crm/documents/agreement');
  assert.ok(capturedBytes.equals(samplePdf));
});

test('CLD-02: documentService uploads to Cloudinary, hides private URLs in list, enforces RBAC, and supports encrypted mode', async () => {
  process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';
  process.env.CLOUDINARY_API_KEY = 'testkey123';
  process.env.CLOUDINARY_API_SECRET = 'testsecret456';
  process.env.STORAGE_PROVIDER = 'cloudinary';
  process.env.CLOUDINARY_ENCRYPT_AT_REST = 'false';

  const remoteBlobs = new Map();
  const origUpload = cloudinaryService.uploadBuffer;
  const origDownload = cloudinaryService.downloadBuffer;

  cloudinaryService.uploadBuffer = async ({ buffer, originalFilename, mimeType, category, isEncrypted }) => {
    const resType = cloudinaryService.resolveResourceType(mimeType, isEncrypted);
    const pubId = `fundingbridge-crm/documents/${category.toLowerCase()}/${cloudinaryService.buildPublicId(originalFilename, resType, isEncrypted)}`;
    remoteBlobs.set(pubId, buffer);
    return {
      storageProvider: 'cloudinary',
      publicId: pubId,
      resourceType: resType,
      deliveryType: 'authenticated',
      version: 1700000002,
      format: mimeType === 'image/png' ? 'png' : '',
      secureUrl: `https://res.cloudinary.com/testcloud/${resType}/authenticated/v1700000002/${pubId}`,
      bytes: buffer.length,
    };
  };

  cloudinaryService.downloadBuffer = async ({ publicId }) => {
    if (!remoteBlobs.has(publicId)) {
      throw new Error(`Missing mocked blob for ${publicId}`);
    }
    return remoteBlobs.get(publicId);
  };

  try {
    const rawPdf = Buffer.from('%PDF-1.4\nCloudinary Stored Document');
    const doc = await documentService.uploadDocument({
      file: {
        buffer: rawPdf,
        originalname: 'Bank Statement Q4.pdf',
        mimetype: 'application/pdf',
        size: rawPdf.length,
      },
      body: {
        title: 'Q4 Bank Statement',
        category: 'Bank Statements',
      },
      user: ownerUser,
      ipAddress: '127.0.0.1',
    });

    assert.equal(doc.versions[0].storageProvider, 'cloudinary');
    assert.equal(doc.versions[0].isEncrypted, false);
    assert.equal(fs.readdirSync(tempVaultDir).length, 0, 'Nothing should be written to local vault when Cloudinary is active');

    // listDocuments should never expose cloudinaryPublicId or cloudinaryUrl
    const listed = await documentService.listDocuments({}, ownerUser);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].versions[0].storageProvider, 'cloudinary');
    assert.equal(listed[0].versions[0].cloudinaryPublicId, undefined);
    assert.equal(listed[0].versions[0].cloudinaryUrl, undefined);
    assert.equal(listed[0].versions[0].storageKey, undefined);

    // Other sales executive must be denied
    await assert.rejects(
      () => documentService.getDocumentContent(doc._id, { user: otherUser }),
      (err) => err.statusCode === 403
    );

    // Owner retrieves exact PDF bytes from Cloudinary
    const fetched = await documentService.getDocumentContent(doc._id, { user: ownerUser, mode: 'download' });
    assert.ok(fetched.buffer.equals(rawPdf));
    assert.equal(fetched.filename, 'Bank Statement Q4.pdf');

    // Encrypted-at-rest mode on Cloudinary
    process.env.CLOUDINARY_ENCRYPT_AT_REST = 'true';
    const secretImage = Buffer.from('PNG_SECRET_AADHAAR_BYTES');
    const encDoc = await documentService.uploadDocument({
      file: {
        buffer: secretImage,
        originalname: 'Aadhaar.png',
        mimetype: 'image/png',
        size: secretImage.length,
      },
      body: {
        title: 'Aadhaar Card',
        category: 'Aadhaar',
      },
      user: ownerUser,
    });

    assert.equal(encDoc.versions[0].storageProvider, 'cloudinary');
    assert.equal(encDoc.versions[0].isEncrypted, true);
    const storedBlob = remoteBlobs.get(encDoc.versions[0].cloudinaryPublicId);
    assert.ok(!storedBlob.equals(secretImage), 'Encrypted blob in Cloudinary must not match plaintext');

    const decrypted = await documentService.getDocumentContent(encDoc._id, { user: ownerUser });
    assert.ok(decrypted.buffer.equals(secretImage));
  } finally {
    cloudinaryService.uploadBuffer = origUpload;
    cloudinaryService.downloadBuffer = origDownload;
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    delete process.env.STORAGE_PROVIDER;
    delete process.env.CLOUDINARY_ENCRYPT_AT_REST;
  }
});
