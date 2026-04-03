import fs from 'fs';
import { ConnectConfig } from 'ssh2';

export interface ServerAuthConfig {
  method: 'key' | 'password';
  keyPath?: string;
  passphrase?: string;
  password?: string;
  username: string;
}

export function buildConnectConfig(
  host: string,
  port: number,
  authConfig: ServerAuthConfig
): ConnectConfig {
  const base: ConnectConfig = {
    host,
    port,
    username: authConfig.username,
    readyTimeout: parseInt(process.env.SSH_CONNECT_TIMEOUT || '10000'),
    keepaliveInterval: 10000,
  };

  if (authConfig.method === 'key') {
    const keyPath = authConfig.keyPath || process.env.SSH_DEFAULT_KEY_PATH || '/app/keys/id_rsa';

    if (!fs.existsSync(keyPath)) {
      throw new Error(`SSH key not found: ${keyPath}`);
    }

    const privateKey = fs.readFileSync(keyPath);
    const passphrase = authConfig.passphrase || process.env.SSH_KEY_PASSPHRASE || undefined;

    return {
      ...base,
      privateKey,
      ...(passphrase ? { passphrase } : {}),
    };
  }

  if (authConfig.method === 'password') {
    if (!authConfig.password) {
      throw new Error('Password auth configured but no password provided');
    }
    return {
      ...base,
      password: authConfig.password,
    };
  }

  throw new Error(`Unsupported auth method: ${(authConfig as ServerAuthConfig).method}`);
}
