import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { sshPool } from '../ssh/client';
import { auditLog, logger } from '../utils/logger';
import { rateLimiter } from '../utils/rate-limiter';

interface WhitelistConfig {
  allowed_commands: string[];
  blocked_commands: string[];
}

function loadWhitelist(): WhitelistConfig {
  const configDir = process.env.CONFIG_DIR || './config';
  const whitelistPath = path.join(configDir, 'whitelist.yml');

  if (!fs.existsSync(whitelistPath)) {
    logger.warn('whitelist.yml not found, all commands blocked');
    return { allowed_commands: [], blocked_commands: [] };
  }

  return yaml.load(fs.readFileSync(whitelistPath, 'utf8')) as WhitelistConfig;
}

function globMatch(pattern: string, str: string): boolean {
  // Simple glob: * matches any sequence of characters
  const regexStr = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${regexStr}$`).test(str);
}

export function isCommandAllowed(command: string): { allowed: boolean; reason: string } {
  const whitelist = loadWhitelist();

  // Check blocked first
  for (const blocked of whitelist.blocked_commands) {
    if (globMatch(blocked, command)) {
      return { allowed: false, reason: `Command matches blocked pattern: ${blocked}` };
    }
  }

  // Check allowed
  for (const allowed of whitelist.allowed_commands) {
    if (globMatch(allowed, command)) {
      return { allowed: true, reason: 'Command is whitelisted' };
    }
  }

  return { allowed: false, reason: 'Command not in whitelist' };
}

export interface ExecuteCommandInput {
  server_id: string;
  command: string;
  timeout_ms?: number;
  session_id?: string;
}

export function parseExecuteCommandInput(args: Record<string, unknown>): ExecuteCommandInput {
  if (typeof args.server_id !== 'string' || !args.server_id) {
    throw new Error('server_id is required and must be a string');
  }
  if (typeof args.command !== 'string' || !args.command) {
    throw new Error('command is required and must be a string');
  }
  return {
    server_id: args.server_id,
    command: args.command,
    timeout_ms: typeof args.timeout_ms === 'number' ? args.timeout_ms : 30000,
    session_id: typeof args.session_id === 'string' ? args.session_id : 'default',
  };
}

export async function executeCommand(input: ExecuteCommandInput): Promise<{
  stdout: string;
  stderr: string;
  exit_code: number;
  duration_ms: number;
}> {
  const sessionId = input.session_id || 'default';

  // Rate limit check
  const rateCheck = rateLimiter.check(sessionId, 'execute-command');
  if (!rateCheck.allowed) {
    throw new Error(`Rate limit exceeded. Try again in ${Math.ceil(rateCheck.resetMs / 1000)}s`);
  }

  // Whitelist check
  const { allowed, reason } = isCommandAllowed(input.command);
  if (!allowed) {
    logger.warn(`Command blocked: "${input.command}" - ${reason}`);
    throw new Error(`Command not allowed: ${reason}`);
  }

  const startTime = Date.now();

  try {
    const result = await sshPool.exec(input.server_id, input.command);
    const duration_ms = Date.now() - startTime;

    auditLog({
      server_id: input.server_id,
      tool: 'execute-command',
      command: input.command,
      exit_code: result.exitCode,
      duration_ms,
      success: true,
    });

    return { stdout: result.stdout, stderr: result.stderr, exit_code: result.exitCode, duration_ms };
  } catch (err) {
    const duration_ms = Date.now() - startTime;
    const error = err instanceof Error ? err.message : String(err);

    auditLog({
      server_id: input.server_id,
      tool: 'execute-command',
      command: input.command,
      duration_ms,
      success: false,
      error,
    });

    throw err;
  }
}
