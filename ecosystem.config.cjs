module.exports = {
  apps: [
    {
      name: 'trading-worker',
      script: 'dist/server.js',
      cwd: __dirname,
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: 5555,
        HOST: '0.0.0.0',
        AUTO_START_BOT: 'true',
        DATA_DIR: './data',
        TELEGRAM_POLLING: 'true'
      }
    }
  ]
};
