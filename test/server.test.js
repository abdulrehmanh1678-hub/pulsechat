import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';

import { clientIp, createApp, isOriginAllowed, resolveStaticPath } from '../src/server.js';
import { generousLimits } from './helpers/fakes.js';
import { openClient } from './helpers/socket.js';

async function start(options = {}) {
  const app = createApp({ rateLimits: generousLimits, ...options });
  const { port } = await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws` };
}

describe('HTTP', () => {
  let ctx;
  before(async () => {
    ctx = await start();
  });
  after(() => ctx.app.close());

  it('serves the web client with security headers', async () => {
    const res = await fetch(`${ctx.base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await res.text(), /<title>PulseChat<\/title>/);
  });

  it('serves scripts and styles with the right types', async () => {
    const js = await fetch(`${ctx.base}/js/app.js`);
    assert.match(js.headers.get('content-type'), /text\/javascript/);
    const css = await fetch(`${ctx.base}/css/styles.css`);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const svg = await fetch(`${ctx.base}/favicon.svg`);
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  });

  it('answers HEAD without a body', async () => {
    const res = await fetch(`${ctx.base}/`, { method: 'HEAD' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
  });

  it('returns 404 for missing files and directories', async () => {
    assert.equal((await fetch(`${ctx.base}/nope.html`)).status, 404);
    assert.equal((await fetch(`${ctx.base}/js`)).status, 404);
    assert.equal((await fetch(`${ctx.base}/api/nope`)).status, 404);
  });

  it('never serves files outside the public folder', async () => {
    for (const path of ['/..%2fpackage.json', '/..%2f..%2fetc%2fpasswd', '/%2e%2e/src/server.js']) {
      const res = await fetch(`${ctx.base}${path}`);
      assert.notEqual(res.status, 200, path);
    }
    assert.equal((await fetch(`${ctx.base}/%E0%A4%A`)).status, 400);
    assert.equal((await fetch(`${ctx.base}/a%00b`)).status, 400);
  });

  it('rejects methods other than GET and HEAD', async () => {
    const res = await fetch(`${ctx.base}/`, { method: 'POST' });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  });

  it('has a health check and a rooms API', async () => {
    const health = await (await fetch(`${ctx.base}/healthz`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(typeof health.connections, 'number');
    const { rooms } = await (await fetch(`${ctx.base}/api/rooms`)).json();
    assert.deepEqual(rooms.map((r) => r.name), ['general', 'random', 'help']);
  });
});

describe('WebSocket chat', () => {
  let ctx;
  const clients = [];
  const connect = async (url = ctx.ws, options) => {
    const client = await openClient(url, options);
    clients.push(client);
    return client;
  };
  const join = async (nick, room = 'general') => {
    const client = await connect();
    await client.next('hello');
    client.send({ type: 'join', nick, room });
    await client.next('joined');
    return client;
  };

  before(async () => {
    ctx = await start({ typingTimeoutMs: 100 });
  });
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
  });
  after(() => ctx.app.close());

  it('says hello on connect', async () => {
    const client = await connect();
    const hello = await client.next('hello');
    assert.equal(hello.limits.messageMax, 1000);
  });

  it('delivers messages to everyone in the room in real time', async () => {
    const ada = await join('ada');
    const bob = await join('bob');
    ada.send({ type: 'message', text: 'hello <b>bob</b>' });
    const [toAda, toBob] = await Promise.all([ada.next('message'), bob.next('message')]);
    assert.equal(toBob.message.body, 'hello <b>bob</b>');
    assert.equal(toBob.message.nick, 'ada');
    assert.deepEqual(toAda.message, toBob.message);
  });

  it('shows presence when people join and leave', async () => {
    const ada = await join('ada', 'presence');
    const bob = await join('bob', 'presence');
    const joinEvent = await ada.next('presence');
    assert.deepEqual(joinEvent.users, ['ada', 'bob']);
    await bob.close();
    const leaveEvent = await ada.next('presence', (m) => m.event === 'leave');
    assert.equal(leaveEvent.nick, 'bob');
    assert.deepEqual(leaveEvent.users, ['ada']);
  });

  it('relays typing indicators and clears them', async () => {
    const ada = await join('ada', 'typing');
    const bob = await join('bob', 'typing');
    ada.send({ type: 'typing', typing: true });
    assert.equal((await bob.next('typing')).typing, true);
    assert.equal((await bob.next('typing')).typing, false); // timeout clears it
  });

  it('sends history on join', async () => {
    const ada = await join('ada', 'history');
    ada.send({ type: 'message', text: 'first' });
    await ada.next('message');
    const late = await connect();
    await late.next('hello');
    late.send({ type: 'join', nick: 'late', room: 'history' });
    const joined = await late.next('joined');
    assert.deepEqual(joined.history.map((m) => m.body), ['first']);
  });

  it('keeps rooms separate', async () => {
    const ada = await join('ada', 'room-a');
    const bob = await join('bob', 'room-b');
    ada.send({ type: 'message', text: 'only room a' });
    await ada.next('message');
    assert.equal(await bob.nothing('message'), true);
  });

  it('reports invalid JSON and binary frames', async () => {
    const client = await connect();
    await client.next('hello');
    client.send('{not json');
    assert.equal((await client.next('error')).code, 'bad_request');
    client.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    assert.equal((await client.next('error')).code, 'bad_request');
  });

  it('closes connections that send oversized frames', async () => {
    const client = await connect();
    await client.next('hello');
    const closed = client.closed();
    client.send({ type: 'message', text: 'x'.repeat(20_000) });
    assert.equal(await closed, 1009);
  });

  it('only accepts upgrades on /ws', async () => {
    const url = ctx.ws.replace('/ws', '/other');
    await assert.rejects(openClient(url), /404/);
  });

  it('rejects browser origins that do not match', async () => {
    await assert.rejects(connect(ctx.ws, { origin: 'https://evil.example' }), /403/);
    const ok = await connect(ctx.ws, { origin: ctx.base });
    assert.equal((await ok.next('hello')).type, 'hello');
  });

  it('counts connections in the health check', async () => {
    await connect();
    await connect();
    const health = await (await fetch(`${ctx.base}/healthz`)).json();
    assert.ok(health.connections >= 2);
  });
});

describe('limits and persistence', () => {
  it('caps connections per IP', async () => {
    const ctx = await start({ maxConnectionsPerIp: 2 });
    const a = await openClient(ctx.ws);
    const b = await openClient(ctx.ws);
    await assert.rejects(openClient(ctx.ws), /429/);
    await a.close();
    await new Promise((r) => setTimeout(r, 50));
    const c = await openClient(ctx.ws);
    await Promise.all([b.close(), c.close()]);
    await ctx.app.close();
  });

  it('rate limits chat messages over the socket', async () => {
    const ctx = await start({
      rateLimits: { ...generousLimits, messages: { capacity: 2, refillPerSecond: 0.5 } },
    });
    const ada = await openClient(ctx.ws);
    ada.send({ type: 'join', nick: 'ada', room: 'general' });
    await ada.next('joined');
    for (let i = 0; i < 3; i++) ada.send({ type: 'message', text: `m${i}` });
    const error = await ada.next('error');
    assert.equal(error.code, 'rate_limited');
    assert.ok(error.retryAfterMs > 0);
    await ada.close();
    await ctx.app.close();
  });

  it('keeps message history across restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulsechat-server-'));
    const dbPath = join(dir, 'chat.db');
    try {
      const first = await start({ dbPath });
      const ada = await openClient(first.ws);
      ada.send({ type: 'join', nick: 'ada', room: 'general' });
      await ada.next('joined');
      ada.send({ type: 'message', text: 'still here after restart' });
      await ada.next('message');
      await ada.close();
      await first.app.close();

      const second = await start({ dbPath });
      const bob = await openClient(second.ws);
      bob.send({ type: 'join', nick: 'bob', room: 'general' });
      const joined = await bob.next('joined');
      assert.equal(joined.history.at(-1).body, 'still here after restart');
      await bob.close();
      await second.app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops connections that stop answering pings', async () => {
    const ctx = await start({ heartbeatMs: 40 });
    // A client that never answers pings, like a laptop that went to sleep.
    const client = await openClient(ctx.ws, { autoPong: false });
    const code = await client.closed();
    assert.ok(code === 1006 || code === undefined);
    await ctx.app.close();
  });
});

describe('helpers', () => {
  const root = resolve('/srv/public');

  it('resolveStaticPath keeps paths inside the root', () => {
    assert.equal(resolveStaticPath('/', root), join(root, 'index.html'));
    assert.equal(resolveStaticPath('/css/a.css', root), join(root, 'css', 'a.css'));
    assert.equal(resolveStaticPath('/../../etc/passwd', root), join(root, 'etc', 'passwd'));
    assert.equal(resolveStaticPath('/%2e%2e%2f%2e%2e%2fsecret', root), join(root, 'secret'));
    assert.equal(resolveStaticPath('/bad%zz', root), null);
    assert.equal(resolveStaticPath('/a%00', root), null);
  });

  it('isOriginAllowed matches the host or an allow list', () => {
    assert.equal(isOriginAllowed(undefined, 'chat.test'), true);
    assert.equal(isOriginAllowed('https://chat.test', 'chat.test'), true);
    assert.equal(isOriginAllowed('https://evil.test', 'chat.test'), false);
    assert.equal(isOriginAllowed('not a url', 'chat.test'), false);
    assert.equal(isOriginAllowed('https://app.test', 'api.test', ['https://app.test']), true);
    assert.equal(isOriginAllowed('https://api.test', 'api.test', ['https://app.test']), false);
  });

  it('clientIp trusts X-Forwarded-For only when told to', () => {
    const req = { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }, socket: { remoteAddress: '10.0.0.1' } };
    assert.equal(clientIp(req), '10.0.0.1');
    assert.equal(clientIp(req, true), '203.0.113.9');
    assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '::1' } }, true), '::1');
    assert.equal(clientIp({ headers: {}, socket: {} }), 'unknown');
  });
});
