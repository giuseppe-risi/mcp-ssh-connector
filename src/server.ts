import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { buildConnectConfig, ServerAuthConfig } from './ssh/auth';
import { sshPool } from './ssh/client';
import { executeCommand, parseExecuteCommandInput } from './tools/execute-command';
import { readLog, parseReadLogInput } from './tools/read-log';
import { manageFiles, parseManageFilesInput } from './tools/manage-files';
import { serverStatus, parseServerStatusInput } from './tools/server-status';
import { logger } from './utils/logger';

interface ServerConfig {
  id: string;
  label: string;
  host: string;
  port: number;
  auth: ServerAuthConfig & { key_path?: string };
}

interface ServersFile {
  servers: ServerConfig[];
}

function loadAndRegisterServers(): void {
  const configDir = process.env.CONFIG_DIR || './config';
  const serversPath = path.join(configDir, 'servers.yml');

  if (!fs.existsSync(serversPath)) {
    logger.warn(`servers.yml not found at ${serversPath}`);
    return;
  }

  const config = yaml.load(fs.readFileSync(serversPath, 'utf8')) as ServersFile;
  const servers = config?.servers || [];

  for (const server of servers) {
    try {
      // Resolve env var passwords
      if (server.auth.password?.startsWith('${') && server.auth.password.endsWith('}')) {
        const envKey = server.auth.password.slice(2, -1);
        server.auth.password = process.env[envKey];
      }

      if (server.auth.key_path) {
        server.auth.keyPath = server.auth.key_path;
      }

      const connectConfig = buildConnectConfig(server.host, server.port || 22, server.auth);
      sshPool.registerServer(server.id, connectConfig);
      logger.info(`Registered server: ${server.id} (${server.host}:${server.port || 22})`);
    } catch (err) {
      logger.error(`Failed to register server ${server.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export async function startServer(): Promise<void> {
  loadAndRegisterServers();

  const server = new McpServer({
    name: 'mcp-ssh-connector',
    version: '1.0.0',
  });

  // execute_command tool
  server.tool(
    'execute_command',
    'Execute a shell command on a remote server via SSH. Commands must be whitelisted.',
    {
      server_id: z.string().describe('Target server ID from servers.yml'),
      command: z.string().describe('Shell command to execute (must be whitelisted)'),
      timeout_ms: z.number().optional().describe('Command timeout in milliseconds (default: 30000)'),
      session_id: z.string().optional().describe('Session ID for rate limiting (default: "default")'),
    },
    async (args) => {
      const input = parseExecuteCommandInput(args as Record<string, unknown>);
      const result = await executeCommand(input);
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        }],
      };
    }
  );

  // read_log tool
  server.tool(
    'read_log',
    'Read a log file from a remote server (tail or snapshot mode).',
    {
      server_id: z.string().describe('Target server ID'),
      log_path: z.string().describe('Absolute path to log file'),
      mode: z.enum(['tail', 'snapshot']).optional().describe('tail=last N lines, snapshot=first N lines (default: snapshot)'),
      lines: z.number().optional().describe('Number of lines to return (default: 100)'),
      session_id: z.string().optional().describe('Session ID for rate limiting'),
    },
    async (args) => {
      const input = parseReadLogInput(args as Record<string, unknown>);
      const result = await readLog(input);
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        }],
      };
    }
  );

  // manage_files tool
  server.tool(
    'manage_files',
    'Manage files on a remote server: list directory, read file, or write file.',
    {
      server_id: z.string().describe('Target server ID'),
      operation: z.enum(['list', 'read', 'write']).describe('File operation: list, read, or write'),
      path: z.string().describe('Absolute path on remote server'),
      content: z.string().optional().describe('Base64-encoded content for write operation'),
      session_id: z.string().optional().describe('Session ID for rate limiting'),
    },
    async (args) => {
      const input = parseManageFilesInput(args as Record<string, unknown>);
      const result = await manageFiles(input);
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        }],
      };
    }
  );

  // server_status tool
  server.tool(
    'server_status',
    'Check the status of a systemd service on a remote server.',
    {
      server_id: z.string().describe('Target server ID'),
      service_name: z.string().describe('Systemd service name (e.g., nginx, docker, ssh)'),
      session_id: z.string().optional().describe('Session ID for rate limiting'),
    },
    async (args) => {
      const input = parseServerStatusInput(args as Record<string, unknown>);
      const result = await serverStatus(input);
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        }],
      };
    }
  );

  const transport = process.env.MCP_TRANSPORT || 'stdio';

  if (transport === 'sse') {
    const port = parseInt(process.env.MCP_PORT || '3001');
    const httpServer = http.createServer();
    const sseTransports: Record<string, SSEServerTransport> = {};

    httpServer.on('request', (req, res) => {
      const url = new URL(req.url || '/', `http://localhost:${port}`);

      if (url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', transport: 'sse', version: '1.0.0' }));
        return;
      }

      if (url.pathname === '/sse' && req.method === 'GET') {
        const sseTransport = new SSEServerTransport('/messages', res);
        const sessionId = crypto.randomUUID();
        sseTransports[sessionId] = sseTransport;
        server.connect(sseTransport).catch(err => logger.error('SSE connect error:', err));
        req.on('close', () => { delete sseTransports[sessionId]; });
        return;
      }

      if (url.pathname === '/messages' && req.method === 'POST') {
        const sessionId = url.searchParams.get('sessionId');
        if (sessionId && sseTransports[sessionId]) {
          sseTransports[sessionId].handlePostMessage(req, res);
        } else {
          res.writeHead(404);
          res.end('Session not found');
        }
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    httpServer.listen(port, () => {
      logger.info(`MCP SSH Connector running (SSE) on port ${port}`);
    });
  } else {
    // stdio transport (default for Claude Code)
    const stdioTransport = new StdioServerTransport();
    await server.connect(stdioTransport);
    logger.info('MCP SSH Connector running (stdio)');
  }
}
