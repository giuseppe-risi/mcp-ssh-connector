import 'dotenv/config';
import { startServer } from './server';
import { logger } from './utils/logger';
import { sshPool } from './ssh/client';

process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down...');
  sshPool.disconnectAll();
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down...');
  sshPool.disconnectAll();
  process.exit(0);
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection:', reason);
});

startServer().catch((err) => {
  logger.error('Failed to start server:', err);
  process.exit(1);
});
