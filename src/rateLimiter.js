// A small token bucket. Each client gets its own buckets, so one noisy
// connection cannot flood a room or the server.

export class TokenBucket {
  /**
   * @param {object} options
   * @param {number} options.capacity  Burst size: tokens available at once.
   * @param {number} options.refillPerSecond  Tokens added back each second.
   * @param {() => number} [options.now]  Clock in milliseconds (for tests).
   */
  constructor({ capacity, refillPerSecond, now = Date.now }) {
    if (!(capacity > 0) || !(refillPerSecond > 0)) {
      throw new RangeError('capacity and refillPerSecond must be positive');
    }
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.now = now;
    this.tokens = capacity;
    this.updatedAt = now();
  }

  #refill() {
    const current = this.now();
    const elapsed = Math.max(0, current - this.updatedAt) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSecond);
    this.updatedAt = current;
  }

  /** Spend tokens. Returns false (and spends nothing) if there are too few. */
  take(cost = 1) {
    this.#refill();
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  /** Milliseconds until `cost` tokens will be available. */
  retryAfterMs(cost = 1) {
    this.#refill();
    if (this.tokens >= cost) return 0;
    return Math.ceil(((cost - this.tokens) / this.refillPerSecond) * 1000);
  }
}

/** The default limits each connection gets. */
export const DEFAULT_RATE_LIMITS = Object.freeze({
  // Any frame at all: protects JSON parsing and the event loop.
  frames: { capacity: 30, refillPerSecond: 10 },
  // Chat messages: bursts of 5, then one per second.
  messages: { capacity: 5, refillPerSecond: 1 },
  // Joining or switching rooms.
  joins: { capacity: 5, refillPerSecond: 0.2 },
  // Typing notifications are dropped silently when over the limit.
  typing: { capacity: 6, refillPerSecond: 2 },
});

export function createLimiters(limits = DEFAULT_RATE_LIMITS, now = Date.now) {
  return Object.fromEntries(
    Object.entries(limits).map(([name, opts]) => [name, new TokenBucket({ ...opts, now })]),
  );
}
