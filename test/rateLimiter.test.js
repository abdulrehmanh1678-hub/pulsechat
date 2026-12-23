import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createLimiters, DEFAULT_RATE_LIMITS, TokenBucket } from '../src/rateLimiter.js';

function fakeClock(start = 0) {
  let time = start;
  return { now: () => time, advance: (ms) => (time += ms) };
}

describe('TokenBucket', () => {
  it('allows a burst up to capacity, then refuses', () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ capacity: 3, refillPerSecond: 1, now: clock.now });
    assert.equal(bucket.take(), true);
    assert.equal(bucket.take(), true);
    assert.equal(bucket.take(), true);
    assert.equal(bucket.take(), false);
  });

  it('refills over time but never above capacity', () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 2, now: clock.now });
    bucket.take();
    bucket.take();
    clock.advance(500);
    assert.equal(bucket.take(), true);
    assert.equal(bucket.take(), false);
    clock.advance(60_000);
    assert.equal(bucket.take(2), true);
    assert.equal(bucket.take(), false);
  });

  it('reports how long to wait', () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 0.5, now: clock.now });
    assert.equal(bucket.retryAfterMs(), 0);
    bucket.take();
    assert.equal(bucket.retryAfterMs(), 2000);
    clock.advance(1500);
    assert.equal(bucket.retryAfterMs(), 500);
  });

  it('does not refill when the clock goes backwards', () => {
    const clock = fakeClock(10_000);
    const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 1, now: clock.now });
    bucket.take();
    clock.advance(-5000);
    assert.equal(bucket.take(), false);
  });

  it('rejects invalid settings', () => {
    assert.throws(() => new TokenBucket({ capacity: 0, refillPerSecond: 1 }), RangeError);
    assert.throws(() => new TokenBucket({ capacity: 1, refillPerSecond: -1 }), RangeError);
  });
});

describe('createLimiters', () => {
  it('builds one bucket per limit', () => {
    const limiters = createLimiters();
    assert.deepEqual(Object.keys(limiters).sort(), Object.keys(DEFAULT_RATE_LIMITS).sort());
    assert.ok(limiters.messages instanceof TokenBucket);
  });
});
