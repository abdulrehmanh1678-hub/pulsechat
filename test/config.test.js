import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('has sensible defaults', () => {
    const config = loadConfig({});
    assert.equal(config.port, 3000);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.dbPath, './data/pulsechat.db');
    assert.equal(config.historyLimit, 50);
    assert.deepEqual(config.allowedOrigins, []);
    assert.equal(config.trustProxy, false);
  });

  it('reads environment variables', () => {
    const config = loadConfig({
      PORT: '8080',
      HOST: '127.0.0.1',
      DB_PATH: '/data/x.db',
      HISTORY_LIMIT: '20',
      MAX_MESSAGE_LENGTH: '500',
      ALLOWED_ORIGINS: 'https://a.test, https://b.test ,',
      TRUST_PROXY: 'true',
    });
    assert.equal(config.port, 8080);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.dbPath, '/data/x.db');
    assert.equal(config.historyLimit, 20);
    assert.equal(config.maxMessageLength, 500);
    assert.deepEqual(config.allowedOrigins, ['https://a.test', 'https://b.test']);
    assert.equal(config.trustProxy, true);
  });

  it('rejects bad numbers', () => {
    assert.throws(() => loadConfig({ PORT: 'abc' }), RangeError);
    assert.throws(() => loadConfig({ PORT: '70000' }), RangeError);
    assert.throws(() => loadConfig({ HISTORY_LIMIT: '0' }), RangeError);
  });
});
