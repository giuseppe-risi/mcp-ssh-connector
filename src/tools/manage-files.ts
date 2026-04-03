import crypto from 'crypto';
import { sshPool } from '../ssh/client';
import { auditLog } from '../utils/logger';
import { rateLimiter } from '../utils/rate-limiter';

const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE || '1048576'); // 1MB default

export interface ManageFilesInput {
  server_id: string;
  operation: 'list' | 'read' | 'write';
  path: string;
  content?: string;
  session_id: string;
}

export function parseManageFilesInput(args: Record<string, unknown>): ManageFilesInput {
  if (typeof args.server_id !== 'string' || !args.server_id) {
    throw new Error('server_id is required and must be a string');
  }
  if (typeof args.operation !== 'string' || !['list', 'read', 'write'].includes(args.operation)) {
    throw new Error('operation must be one of: list, read, write');
  }
  if (typeof args.path !== 'string' || !args.path) {
    throw new Error('path is required and must be a string');
  }
  return {
    server_id: args.server_id,
    operation: args.operation as 'list' | 'read' | 'write',
    path: args.path,
    content: typeof args.content === 'string' ? args.content : undefined,
    session_id: typeof args.session_id === 'string' ? args.session_id : 'default',
  };
}

export async function manageFiles(input: ManageFilesInput): Promise<object> {
  const sessionId = input.session_id || 'default';

  const rateCheck = rateLimiter.check(sessionId, 'manage-files');
  if (!rateCheck.allowed) {
    throw new Error(`Rate limit exceeded. Try again in ${Math.ceil(rateCheck.resetMs / 1000)}s`);
  }

  const startTime = Date.now();

  try {
    let result: object;

    switch (input.operation) {
      case 'list': {
        const cmd = `ls -la "${input.path}" 2>/dev/null | head -200`;
        const { stdout, exitCode } = await sshPool.exec(input.server_id, cmd);
        const duration_ms = Date.now() - startTime;

        if (exitCode !== 0) throw new Error(`Cannot list directory: ${input.path}`);

        const entries = stdout.trim().split('\n').slice(1).map(line => {
          const parts = line.trim().split(/\s+/);
          return {
            permissions: parts[0],
            links: parts[1],
            owner: parts[2],
            group: parts[3],
            size: parts[4],
            date: parts.slice(5, 8).join(' '),
            name: parts.slice(8).join(' '),
          };
        }).filter(e => e.name);

        result = { path: input.path, entries, count: entries.length, duration_ms };
        break;
      }

      case 'read': {
        // Check file size first
        const sizeCmd = `stat -c%s "${input.path}" 2>/dev/null`;
        const sizeResult = await sshPool.exec(input.server_id, sizeCmd);
        const fileSize = parseInt(sizeResult.stdout.trim());

        if (fileSize > MAX_FILE_SIZE) {
          throw new Error(`File too large: ${fileSize} bytes (max ${MAX_FILE_SIZE} bytes)`);
        }

        const readCmd = `cat "${input.path}" | base64 -w 0`;
        const { stdout, exitCode } = await sshPool.exec(input.server_id, readCmd);
        const duration_ms = Date.now() - startTime;

        if (exitCode !== 0) throw new Error(`Cannot read file: ${input.path}`);

        const content = Buffer.from(stdout.trim(), 'base64').toString('utf8');
        const checksum = crypto.createHash('sha256').update(content).digest('hex');

        result = { path: input.path, content, size_bytes: fileSize, sha256: checksum, duration_ms };
        break;
      }

      case 'write': {
        if (!input.content) throw new Error('content is required for write operation');

        const decoded = Buffer.from(input.content, 'base64').toString('utf8');
        const checksum = crypto.createHash('sha256').update(decoded).digest('hex');

        // Write via echo/base64 pipeline
        const writeCmd = `echo "${input.content}" | base64 -d > "${input.path}"`;
        const { exitCode } = await sshPool.exec(input.server_id, writeCmd);

        // Verify checksum
        const verifyCmd = `sha256sum "${input.path}" | awk '{print $1}'`;
        const verifyResult = await sshPool.exec(input.server_id, verifyCmd);
        const duration_ms = Date.now() - startTime;

        const remoteChecksum = verifyResult.stdout.trim();
        if (remoteChecksum !== checksum) {
          throw new Error(`Checksum mismatch after write. Expected: ${checksum}, Got: ${remoteChecksum}`);
        }

        result = { path: input.path, written: exitCode === 0, sha256: checksum, duration_ms };
        break;
      }
    }

    auditLog({
      server_id: input.server_id,
      tool: 'manage-files',
      command: `${input.operation} ${input.path}`,
      duration_ms: Date.now() - startTime,
      success: true,
    });

    return result!;
  } catch (err) {
    auditLog({
      server_id: input.server_id,
      tool: 'manage-files',
      command: `${input.operation} ${input.path}`,
      duration_ms: Date.now() - startTime,
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
