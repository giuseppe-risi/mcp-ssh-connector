interface RateLimitEntry {
  count: number;
  windowStart: number;
}

export class RateLimiter {
  private store = new Map<string, RateLimitEntry>();
  private maxRequests: number;
  private windowMs: number;

  constructor(maxRequests?: number, windowMs?: number) {
    this.maxRequests = maxRequests ?? parseInt(process.env.RATE_LIMIT_MAX || '10');
    this.windowMs = windowMs ?? parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000');
  }

  check(sessionId: string, tool: string): { allowed: boolean; remaining: number; resetMs: number } {
    const key = `${sessionId}:${tool}`;
    const now = Date.now();
    const entry = this.store.get(key);

    if (!entry || now - entry.windowStart >= this.windowMs) {
      this.store.set(key, { count: 1, windowStart: now });
      return { allowed: true, remaining: this.maxRequests - 1, resetMs: this.windowMs };
    }

    if (entry.count >= this.maxRequests) {
      const resetMs = this.windowMs - (now - entry.windowStart);
      return { allowed: false, remaining: 0, resetMs };
    }

    entry.count++;
    return { allowed: true, remaining: this.maxRequests - entry.count, resetMs: this.windowMs - (now - entry.windowStart) };
  }

  // Cleanup old entries
  cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (now - entry.windowStart >= this.windowMs) {
        this.store.delete(key);
      }
    }
  }
}

export const rateLimiter = new RateLimiter();
