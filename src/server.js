const http = require('http');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const env = require('./config/env');
const { connectDatabase } = require('./config/db');
const { ensureCoreSeeds } = require('./services/seedService');
const { setSocketIO } = require('./services/notificationService');
const cloudinaryService = require('./services/cloudinaryService');
const createApp = require('./app');

async function start() {
  await connectDatabase();
  await ensureCoreSeeds();

  const app = createApp();
  const server = http.createServer(app);

  const allowedOrigins = Array.from(
    new Set([
      'https://crm.fundingbridge.co.in',
      ...env.CLIENT_URL.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
    ])
  );

  const io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
  });

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Unauthorized'));
      const payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
      socket.userId = payload.sub;
      socket.userRole = payload.role;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);
    socket.join(`role:${socket.userRole}`);
  });

  setSocketIO(io);

  server.listen(env.PORT, () => {
    const storageMode = cloudinaryService.isCloudinaryEnabled()
      ? `Cloudinary (${env.CLOUDINARY_DELIVERY_TYPE} / ${env.CLOUDINARY_FOLDER})`
      : 'Local Encrypted Vault';
    console.log(`FundingBridge Enterprise CRM API running on port ${env.PORT} (${env.NODE_ENV}) [Storage: ${storageMode}]`);
  });
}

start().catch((err) => {
  console.error('Failed to start FundingBridge CRM server:', err);
  process.exit(1);
});
