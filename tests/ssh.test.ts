describe('SSH Auth', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it('throws when key file not found', () => {
    jest.doMock('fs', () => ({
      existsSync: jest.fn().mockReturnValue(false),
      readFileSync: jest.fn()
    }));

    const { buildConnectConfig } = require('../src/ssh/auth');

    expect(() => {
      buildConnectConfig('192.168.1.1', 22, {
        method: 'key',
        username: 'admin',
        keyPath: '/nonexistent/key'
      });
    }).toThrow('SSH key not found');
  });

  it('builds password config correctly', () => {
    jest.doMock('fs', () => ({
      existsSync: jest.fn().mockReturnValue(true),
      readFileSync: jest.fn()
    }));

    const { buildConnectConfig } = require('../src/ssh/auth');

    const config = buildConnectConfig('192.168.1.1', 22, {
      method: 'password',
      username: 'admin',
      password: 'secret'
    });

    expect(config.host).toBe('192.168.1.1');
    expect(config.port).toBe(22);
    expect(config.username).toBe('admin');
    expect(config.password).toBe('secret');
  });

  it('throws on password auth without password', () => {
    const { buildConnectConfig } = require('../src/ssh/auth');

    expect(() => {
      buildConnectConfig('192.168.1.1', 22, {
        method: 'password',
        username: 'admin'
      });
    }).toThrow('Password auth configured but no password provided');
  });
});

describe('SSH Connection Pool', () => {
  it('throws when server not registered', async () => {
    const { SSHConnectionPool } = require('../src/ssh/client');
    const pool = new SSHConnectionPool();

    await expect(pool.getConnection('nonexistent-server')).rejects.toThrow(
      'No config registered for server: nonexistent-server'
    );
  });
});
