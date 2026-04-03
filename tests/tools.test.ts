import { isCommandAllowed } from '../src/tools/execute-command';

// Mock the whitelist
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  existsSync: jest.fn().mockReturnValue(true),
  readFileSync: jest.fn().mockReturnValue(`
allowed_commands:
  - "echo *"
  - "ls *"
  - "systemctl status *"
  - "tail *"
blocked_commands:
  - "rm *"
  - "shutdown *"
  `)
}));

jest.mock('js-yaml', () => ({
  load: jest.fn().mockReturnValue({
    allowed_commands: ['echo *', 'ls *', 'systemctl status *', 'tail *'],
    blocked_commands: ['rm *', 'shutdown *']
  })
}));

describe('Command Whitelist', () => {
  it('allows whitelisted command', () => {
    const result = isCommandAllowed('echo hello');
    expect(result.allowed).toBe(true);
  });

  it('allows ls command', () => {
    const result = isCommandAllowed('ls -la /tmp');
    expect(result.allowed).toBe(true);
  });

  it('blocks rm command', () => {
    const result = isCommandAllowed('rm -rf /tmp');
    expect(result.allowed).toBe(false);
  });

  it('blocks shutdown command', () => {
    const result = isCommandAllowed('shutdown -h now');
    expect(result.allowed).toBe(false);
  });

  it('blocks unlisted command', () => {
    const result = isCommandAllowed('apt install something');
    expect(result.allowed).toBe(false);
  });
});

describe('Rate Limiter', () => {
  it('allows requests under limit', () => {
    const { RateLimiter } = require('../src/utils/rate-limiter');
    const rl = new RateLimiter(5, 60000);

    for (let i = 0; i < 5; i++) {
      const result = rl.check('test-session', 'execute-command');
      expect(result.allowed).toBe(true);
    }
  });

  it('blocks requests over limit', () => {
    const { RateLimiter } = require('../src/utils/rate-limiter');
    const rl = new RateLimiter(5, 60000);

    for (let i = 0; i < 5; i++) {
      rl.check('test-session2', 'execute-command');
    }

    const result = rl.check('test-session2', 'execute-command');
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
  });

  it('allows different tools independently', () => {
    const { RateLimiter } = require('../src/utils/rate-limiter');
    const rl = new RateLimiter(1, 60000);

    rl.check('session3', 'tool-a');
    const resultA = rl.check('session3', 'tool-a');
    expect(resultA.allowed).toBe(false);

    const resultB = rl.check('session3', 'tool-b');
    expect(resultB.allowed).toBe(true);
  });
});
