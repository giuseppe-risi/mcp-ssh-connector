import { Client, ConnectConfig, SFTPWrapper } from 'ssh2';
import { logger } from '../utils/logger';

export interface SSHConnection {
  client: Client;
  serverId: string;
  connected: boolean;
  lastUsed: number;
}

export class SSHConnectionPool {
  private pool = new Map<string, SSHConnection>();
  private configs = new Map<string, ConnectConfig>();
  private retryAttempts: number;
  private retryDelayMs: number;
  private operationTimeout: number;

  constructor() {
    this.retryAttempts = parseInt(process.env.SSH_RETRY_ATTEMPTS || '3');
    this.retryDelayMs = parseInt(process.env.SSH_RETRY_DELAY_MS || '1000');
    this.operationTimeout = parseInt(process.env.SSH_OPERATION_TIMEOUT || '30000');
  }

  registerServer(serverId: string, config: ConnectConfig): void {
    this.configs.set(serverId, config);
  }

  async getConnection(serverId: string): Promise<Client> {
    const existing = this.pool.get(serverId);

    if (existing?.connected) {
      existing.lastUsed = Date.now();
      return existing.client;
    }

    return this.connect(serverId);
  }

  private async connect(serverId: string, attempt = 1): Promise<Client> {
    const config = this.configs.get(serverId);
    if (!config) {
      throw new Error(`No config registered for server: ${serverId}`);
    }

    logger.debug(`SSH connect attempt ${attempt}/${this.retryAttempts} for ${serverId}`);

    return new Promise((resolve, reject) => {
      const client = new Client();

      const timeoutId = setTimeout(() => {
        client.destroy();
        reject(new Error(`SSH connection timeout for ${serverId}`));
      }, config.readyTimeout || 10000);

      client.on('ready', () => {
        clearTimeout(timeoutId);
        const conn: SSHConnection = {
          client,
          serverId,
          connected: true,
          lastUsed: Date.now(),
        };
        this.pool.set(serverId, conn);

        client.on('close', () => {
          logger.warn(`SSH connection closed for ${serverId}, scheduling reconnect`);
          conn.connected = false;
          this.pool.delete(serverId);
        });

        client.on('error', (err: Error) => {
          logger.error(`SSH connection error for ${serverId}: ${err.message}`);
          conn.connected = false;
          this.pool.delete(serverId);
        });

        resolve(client);
      });

      client.on('error', async (err: Error) => {
        clearTimeout(timeoutId);
        logger.warn(`SSH connect error for ${serverId} (attempt ${attempt}): ${err.message}`);

        if (attempt < this.retryAttempts) {
          const delay = this.retryDelayMs * Math.pow(2, attempt - 1);
          logger.info(`Retrying SSH connect for ${serverId} in ${delay}ms`);
          await new Promise(r => setTimeout(r, delay));
          try {
            const conn = await this.connect(serverId, attempt + 1);
            resolve(conn);
          } catch (retryErr) {
            reject(retryErr);
          }
        } else {
          reject(new Error(`SSH connection failed for ${serverId} after ${this.retryAttempts} attempts: ${err.message}`));
        }
      });

      client.connect(config);
    });
  }

  async exec(serverId: string, command: string): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const client = await this.getConnection(serverId);

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error(`SSH exec timeout after ${this.operationTimeout}ms`));
      }, this.operationTimeout);

      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timeoutId);
          reject(err);
          return;
        }

        let stdout = '';
        let stderr = '';

        stream.on('data', (data: Buffer) => { stdout += data.toString(); });
        stream.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });

        stream.on('close', (exitCode: number) => {
          clearTimeout(timeoutId);
          resolve({ stdout, stderr, exitCode: exitCode ?? 0 });
        });

        stream.on('error', (streamErr: Error) => {
          clearTimeout(timeoutId);
          reject(streamErr);
        });
      });
    });
  }

  async sftp(serverId: string): Promise<SFTPWrapper> {
    const client = await this.getConnection(serverId);

    return new Promise((resolve, reject) => {
      client.sftp((err, sftp) => {
        if (err) reject(err);
        else resolve(sftp);
      });
    });
  }

  disconnect(serverId: string): void {
    const conn = this.pool.get(serverId);
    if (conn) {
      conn.client.end();
      this.pool.delete(serverId);
    }
  }

  disconnectAll(): void {
    for (const [serverId] of this.pool) {
      this.disconnect(serverId);
    }
  }
}

export const sshPool = new SSHConnectionPool();
