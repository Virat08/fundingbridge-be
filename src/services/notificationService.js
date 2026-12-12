const nodemailer = require('nodemailer');
const Notification = require('../models/Notification');
const Setting = require('../models/Setting');
const env = require('../config/env');

let ioInstance = null;

function setSocketIO(io) {
  ioInstance = io;
}

function getTransporter() {
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) {
    return null;
  }
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
}

async function createNotification({
  recipient,
  recipientEmail = '',
  type,
  title,
  message,
  entityType = '',
  entityId = null,
  actionUrl = '',
  actor = null,
}) {
  if (!recipient) return null;

  const notification = await Notification.create({
    recipient,
    type,
    title,
    message,
    entityType,
    entityId,
    actionUrl,
    actor,
  });

  if (ioInstance) {
    ioInstance.to(`user:${String(recipient)}`).emit('notification:new', notification);
  }

  // Optional SMTP email delivery if enabled in settings and SMTP configured
  try {
    if (recipientEmail) {
      const settings = await Setting.findOne({ key: 'global' }).lean();
      if (settings?.notificationSettings?.enableEmail) {
        const transporter = getTransporter();
        if (transporter) {
          await transporter.sendMail({
            from: env.SMTP_FROM,
            to: recipientEmail,
            subject: `[FundingBridge CRM] ${title}`,
            text: message,
          });
        }
      }
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('Email notification failed:', err.message);
    }
  }

  return notification;
}

async function notifyUsers(recipientIds, payload) {
  const uniqueIds = [...new Set(recipientIds.filter(Boolean).map(String))];
  return Promise.all(uniqueIds.map((id) => createNotification({ ...payload, recipient: id })));
}

module.exports = {
  setSocketIO,
  createNotification,
  notifyUsers,
  getTransporter,
};
