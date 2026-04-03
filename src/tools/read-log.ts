import { sshPool } from '../ssh/client';
import { auditLog } from '../utils/logger';
import { rateLimiter } from '../utils/rate-limiter';

export interface ReadLogInput {
  server_id: string;
  log_path: string;
  mode: 'tail' | 'snapshot';
  lines: number;
  session_id: string;
}

export function parseReadLogInput(args: Record<string, unknown>): ReadLogInput {
  if (typeof args.server_id !== 'string' || !args.server_id) {
    throw new Error('server_id is required and must be a string');
  }
  if (typeof args.log_path !== 'string' || !args.log_path) {
    throw new Error('log_path is required and must be a string');
  }
  const mode = args.mode === 'tail' ? 'tail' : 'snapshot';
  const lines = typeof args.lines === 'number' ? args.lines : 100;
  const session_id = typeof args.session_id === 'string' ? args.session_id : 'default';
  return { server_id: args.server_id, log_path: args.log_path, mode, lines, session_id };
}

export async function readLog(input: ReadLogInput): Promise<{
  content: string;
  lines_returned: number;
  log_path: string;
  mode: string;
  duration_ms: number;
}> {
  const sessionId = input.session_id || 'default';

  const rateCheck = rateLimiter.check(sessionId, 'read-log');
  if (!rateCheck.allowed) {
    throw new Error(`Rate limit exceeded. Try again in ${Math.ceil(rateCheck.resetMs / 1000)}s`);
  }

  const startTime = Date.now();

  // Sanitize log path - only allow /var/log, /tmp, /app/logs, /home paths
  const allowedPrefixes = ['/var/log', '/tmp', '/app', '/home', '/opt'];
  const isAllowed = allowedPrefixes.some(prefix => input.log_path.startsWith(prefix));
  if (!isAllowed) {
    throw new Error(`Log path not allowed. Allowed prefixes: ${allowedPrefixes.join(', ')}`);
  }

  const command = input.mode === 'tail'
    ? `tail -n ${input.lines} "${input.log_path}" 2>/dev/null`
    : `head -n ${input.lines} "${input.log_path}" 2>/dev/null`;

  try {
    const result = await sshPool.exec(input.server_id, command);
    const duration_ms = Date.now() - startTime;
    const lines = result.stdout.split('\n').filter(Boolean);

    auditLog({
      server_id: input.server_id,
      tool: 'read-log',
      command: `${input.mode} ${input.log_path}`,
      exit_code: result.exitCode,
      duration_ms,
      success: result.exitCode === 0,
    });

    return {
      content: result.stdout,
      lines_returned: lines.length,
      log_path: input.log_path,
      mode: input.mode,
      duration_ms,
    };
  } catch (err) {
    const duration_ms = Date.now() - startTime;
    auditLog({
      server_id: input.server_id,
      tool: 'read-log',
      command: `${input.mode} ${input.log_path}`,
      duration_ms,
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
