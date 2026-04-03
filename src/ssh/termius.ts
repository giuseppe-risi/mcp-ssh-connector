import { ServerAuthConfig } from './auth';

interface TermiusHost {
  id: string;
  label: string;
  address: string;
  port?: number;
  username?: string;
  identity?: {
    label: string;
    private_key?: string;
  };
  password?: string;
  group_id?: string;
}

interface TermiusExport {
  hosts?: TermiusHost[];
  identities?: Array<{
    id: string;
    label: string;
    private_key?: string;
    passphrase?: string;
  }>;
}

export interface ParsedServer {
  id: string;
  label: string;
  host: string;
  port: number;
  auth: ServerAuthConfig;
}

export function parseTermiusExport(json: string): ParsedServer[] {
  const data: TermiusExport = JSON.parse(json);
  const hosts = data.hosts || [];
  const identities = data.identities || [];

  return hosts.map((h) => {
    const identity = identities.find((i) => i.label === h.identity?.label);

    const auth: ServerAuthConfig = identity?.private_key
      ? {
          method: 'key',
          username: h.username || 'root',
          passphrase: identity.passphrase,
        }
      : {
          method: 'password',
          username: h.username || 'root',
          password: h.password,
        };

    return {
      id: h.id || h.label.toLowerCase().replace(/\s+/g, '-'),
      label: h.label,
      host: h.address,
      port: h.port || 22,
      auth,
    };
  });
}
