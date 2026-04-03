module.exports = {
  apps: [
    {
      name: 'mcp-ssh-connector',
      script: 'dist/index.js',
      instances: 1,           // MCP is stateful per session
      exec_mode: 'fork',
      watch: false,           // Never watch in production

      // Memory limit
      max_memory_restart: '256M',

      // Restart policy
      restart_delay: 3000,
      max_restarts: 10,
      min_uptime: '5s',

      // Logs
      log_file: '/app/logs/pm2.log',
      error_file: '/app/logs/pm2-error.log',
      out_file: '/app/logs/pm2-out.log',
      log_date_format: 'YYYY-MM-DDTHH:mm:ss.SSSZ',
      merge_logs: true,

      // Environment
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
