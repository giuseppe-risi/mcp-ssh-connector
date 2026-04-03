import { sshPool } from '../ssh/client';
import { auditLog } from '../utils/logger';
import { rateLimiter } from '../utils/rate-limiter';

export interface ServerStatusInput {
  server_id: string;
  service_name: string;
  session_id: string;
}

export function parseServerStatusInput(args: Record<string, unknown>): ServerStatusInput {
  if (typeof args.server_id !== 'string' || !args.server_id) {
    throw new Error('server_id is required and must be a string');
  }
  if (typeof args.service_name !== 'string' || !args.service_name) {
    throw new Error('service_name is required and must be a string');
  }
  return {
    server_id: args.server_id,
    service_name: args.service_name,
    session_id: typeof args.session_id === 'string' ? args.session_id : 'default',
  };
}

export async function serverStatus(input: ServerStatusInput): Promise<{
  service: string;
  active: boolean;
  status: string;
  uptime?: string;
  logs: string[];
  duration_ms: number;
}> {
  const sessionId = input.session_id || 'default';

  const rateCheck = rateLimiter.check(sessionId, 'server-status');
  if (!rateCheck.allowed) {
    throw new Error(`Rate limit exceeded. Try again in ${Math.ceil(rateCheck.resetMs / 1000)}s`);
  }

  const startTime = Date.now();

  // Validate service name (alphanumeric, hyphens, underscores, dots only)
  if (!/^[a-zA-Z0-9._-]+$/.test(input.service_name)) {
    throw new Error(`Invalid service name: ${input.service_name}`);
  }

  const statusCmd = `systemctl status "${input.service_name}" --no-pager -l 2>/dev/null || service "${input.service_name}" status 2>/dev/null`;

  try {
    const { stdout, exitCode } = await sshPool.exec(input.server_id, statusCmd);
    const duration_ms = Date.now() - startTime;

    const lines = stdout.split('\n');
    const active = exitCode === 0 || stdout.includes('active (running)');

    // Parse uptime from systemctl output
    const uptimeLine = lines.find(l => l.includes('Active:'));
    const uptime = uptimeLine ? uptimeLine.trim() : undefined;

    // Last 10 log lines
    const logLines = lines.slice(-10).filter(Boolean);

    auditLog({
      server_id: input.server_id,
      tool: 'server-status',
      command: `systemctl status ${input.service_name}`,
      exit_code: exitCode,
      duration_ms,
      success: true,
    });

    return {
      service: input.service_name,
      active,
      status: active ? 'running' : 'stopped',
      uptime,
      logs: logLines,
      duration_ms,
    };
  } catch (err) {
    const duration_ms = Date.now() - startTime;
    auditLog({
      server_id: input.server_id,
      tool: 'server-status',
      command: `systemctl status ${input.service_name}`,
      duration_ms,
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
