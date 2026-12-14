module.exports = {
  apps: [
    {
      name: 'fundingbridge-be',
      script: './src/server.js',
      instances: '1',
      exec_mode: 'cluster',
      watch: false,
      max_memory_restart: '512M',
      log_date_format: 'YYYY-MM-DD HH:mm Z',
      env: {
        NODE_ENV: 'production',
        PORT: 9009,
      },
    },
  ],
};
