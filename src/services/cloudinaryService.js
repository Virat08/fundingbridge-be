const path = require('path');
const { v4: uuidv4 } = require('uuid');
const cloudinary = require('cloudinary').v2;
const env = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

let configuredSignature = '';

function parseCloudinaryUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'cloudinary:' || !parsed.hostname || !parsed.username || !parsed.password) {
      return null;
    }
    return {
      cloud_name: parsed.hostname,
      api_key: decodeURIComponent(parsed.username),
      api_secret: decodeURIComponent(parsed.password),
    };
  } catch {
    return null;
  }
}

function getCredentials() {
  const url = process.env.CLOUDINARY_URL || env.CLOUDINARY_URL;
  if (url) {
    const parsed = parseCloudinaryUrl(url);
    if (parsed) return parsed;
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY || env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET || env.CLOUDINARY_API_SECRET;

  if (cloudName && apiKey && apiSecret) {
    return {
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
    };
  }
  return null;
}

function getStorageProvider() {
  return (process.env.STORAGE_PROVIDER || env.STORAGE_PROVIDER || 'auto').toLowerCase();
}

function isCloudinaryEnabled() {
  const provider = getStorageProvider();
  if (provider === 'local') return false;
  const creds = getCredentials();
  if (provider === 'cloudinary') {
    if (!creds) {
      throw new AppError(
        'Cloudinary credentials are missing (set CLOUDINARY_URL or CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET)',
        500,
        'CLOUDINARY_NOT_CONFIGURED'
      );
    }
    return true;
  }
  return Boolean(creds);
}

function ensureConfigured() {
  const creds = getCredentials();
  if (!creds) {
    throw new AppError(
      'Cloudinary credentials are missing (set CLOUDINARY_URL or CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET)',
      500,
      'CLOUDINARY_NOT_CONFIGURED'
    );
  }
  const sig = `${creds.cloud_name}:${creds.api_key}`;
  if (configuredSignature !== sig) {
    cloudinary.config({
      cloud_name: creds.cloud_name,
      api_key: creds.api_key,
      api_secret: creds.api_secret,
      secure: true,
    });
    configuredSignature = sig;
  }
  return cloudinary;
}

function sanitizeSlug(input, fallback = 'document') {
  const cleaned = String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

function resolveResourceType(mimeType, isEncrypted) {
  if (isEncrypted) return 'raw';
  if (mimeType && mimeType.startsWith('image/')) return 'image';
  return 'raw';
}

function buildPublicId(originalFilename, resourceType, isEncrypted) {
  const ext = path.extname(originalFilename || '').toLowerCase();
  const base = path.basename(originalFilename || 'document', ext);
  const slug = sanitizeSlug(base, 'document');
  const shortId = uuidv4().split('-')[0];
  if (resourceType === 'raw') {
    const rawExt = isEncrypted ? `${ext}.enc` : ext;
    return `${slug}-${shortId}${rawExt}`;
  }
  return `${slug}-${shortId}`;
}

async function uploadBuffer({
  buffer,
  originalFilename,
  mimeType,
  category = 'general',
  isEncrypted = false,
  uploaderClient = null,
}) {
  const client = uploaderClient || ensureConfigured();
  const resourceType = resolveResourceType(mimeType, isEncrypted);
  const deliveryType = process.env.CLOUDINARY_DELIVERY_TYPE || env.CLOUDINARY_DELIVERY_TYPE || 'authenticated';
  const baseFolder = (process.env.CLOUDINARY_FOLDER || env.CLOUDINARY_FOLDER || 'fundingbridge-crm/documents').replace(
    /\/+$/,
    ''
  );
  const categorySlug = sanitizeSlug(category, 'general');
  const folder = `${baseFolder}/${categorySlug}`;
  const publicId = buildPublicId(originalFilename, resourceType, isEncrypted);

  const result = await new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(
      {
        folder,
        public_id: publicId,
        resource_type: resourceType,
        type: deliveryType,
        overwrite: false,
        use_filename: false,
      },
      (error, res) => {
        if (error) return reject(error);
        return resolve(res);
      }
    );
    stream.end(buffer);
  });

  return {
    storageProvider: 'cloudinary',
    publicId: result.public_id,
    resourceType: result.resource_type || resourceType,
    deliveryType: result.type || deliveryType,
    version: result.version || null,
    format: result.format || '',
    secureUrl: result.secure_url || '',
    bytes: result.bytes || buffer.length,
  };
}

function getSignedDownloadUrl({
  publicId,
  resourceType = 'raw',
  deliveryType = 'authenticated',
  format = '',
  ttlSeconds = 120,
}) {
  const client = ensureConfigured();
  if (deliveryType === 'upload') {
    return client.url(publicId, {
      resource_type: resourceType,
      type: 'upload',
      secure: true,
    });
  }
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  return client.utils.private_download_url(
    publicId,
    resourceType === 'image' ? format || '' : '',
    {
      resource_type: resourceType,
      type: deliveryType,
      expires_at: expiresAt,
    }
  );
}

async function downloadBuffer({ publicId, resourceType = 'raw', deliveryType = 'authenticated', format = '' }) {
  const signedUrl = getSignedDownloadUrl({ publicId, resourceType, deliveryType, format });
  const response = await fetch(signedUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new AppError(
      `Failed to retrieve document from Cloudinary (HTTP ${response.status})`,
      response.status === 404 ? 404 : 502,
      'CLOUDINARY_DOWNLOAD_FAILED'
    );
  }
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

async function deleteAsset({ publicId, resourceType = 'raw', deliveryType = 'authenticated' }) {
  if (!publicId) return { result: 'not_found' };
  const client = ensureConfigured();
  return client.uploader.destroy(publicId, {
    resource_type: resourceType,
    type: deliveryType,
    invalidate: true,
  });
}

module.exports = {
  isCloudinaryEnabled,
  ensureConfigured,
  uploadBuffer,
  getSignedDownloadUrl,
  downloadBuffer,
  deleteAsset,
  resolveResourceType,
  buildPublicId,
};
