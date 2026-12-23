// HTTP + WebSocket server: serves the web client from /public, a small JSON
// API, and the chat socket at /ws.

import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { ChatHub } from './hub.js';
import { MessageStore } from './store.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
});

const MAX_PAYLOAD_BYTES = 8 * 1024;
const HEARTBEAT_MS = 30_000;

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

function sendText(res, status, text) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

/** Resolve a URL path inside PUBLIC_DIR, or return null if it escapes it. */
export function resolveStaticPath(urlPath, root = PUBLIC_DIR) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = normalize(decoded === '/' ? '/index.html' : decoded).replace(/^[/\\]+/, '');
  const base = resolve(root);
  const full = resolve(base, relative);
  if (full !== base && !full.startsWith(base + sep)) return null;
  return full;
}

async function serveStatic(req, res, root) {
  const url = new URL(req.url, 'http://localhost');
  const filePath = resolveStaticPath(url.pathname, root);
  if (!filePath) return sendText(res, 400, 'Bad request');
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return sendText(res, 404, 'Not found');
    const body = await readFile(filePath);
    const type = CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream';
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return sendText(res, 404, 'Not found');
    sendText(res, 500, 'Server error');
  }
}

/** Client IP, using X-Forwarded-For only when explicitly told to trust it. */
export function clientIp(req, trustProxy = false) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * Browsers always send Origin on WebSocket upgrades. Accept it if it is in
 * the allow list, or (with no list) if it matches the Host header. Clients
 * that send no Origin (CLI tools, tests) are allowed.
 */
export function isOriginAllowed(origin, host, allowedOrigins = []) {
  if (!origin) return true;
  if (allowedOrigins.length > 0) return allowedOrigins.includes(origin);
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function rejectUpgrade(socket, status, reason) {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * Build the app. Nothing listens until you call `listen()`.
 * @param {object} [options]  See config.js for the meaning of each option.
 */
export function createApp(options = {}) {
  const {
    dbPath = ':memory:',
    historyLimit = 50,
    maxMessageLength = 1000,
    maxMessagesPerRoom = 5000,
    maxConnectionsPerIp = 20,
    allowedOrigins = [],
    trustProxy = false,
    heartbeatMs = HEARTBEAT_MS,
    typingTimeoutMs,
    rateLimits,
    publicDir = PUBLIC_DIR,
  } = options;

  const startedAt = Date.now();
  const store = new MessageStore(dbPath, { maxPerRoom: maxMessagesPerRoom });
  const hub = new ChatHub({ store, historyLimit, maxMessageLength, typingTimeoutMs, rateLimits });
  const connectionsPerIp = new Map();

  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendText(res, 405, 'Method not allowed');
    }
    if (pathname === '/healthz') {
      return sendJson(res, 200, {
        status: 'ok',
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        connections: hub.connectionCount,
      });
    }
    if (pathname === '/api/rooms') return sendJson(res, 200, { rooms: hub.listRooms() });
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    return serveStatic(req, res, publicDir);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
    if (!isOriginAllowed(req.headers.origin, req.headers.host, allowedOrigins)) {
      return rejectUpgrade(socket, 403, 'Forbidden');
    }
    const ip = clientIp(req, trustProxy);
    if ((connectionsPerIp.get(ip) ?? 0) >= maxConnectionsPerIp) {
      return rejectUpgrade(socket, 429, 'Too Many Requests');
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, ip));
  });

  wss.on('connection', (ws, ip) => {
    connectionsPerIp.set(ip, (connectionsPerIp.get(ip) ?? 0) + 1);
    ws.isAlive = true;
    const client = {
      id: randomUUID(),
      send(payload) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
      },
    };
    hub.connect(client);

    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (data, isBinary) => {
      ws.isAlive = true;
      if (isBinary) {
        return client.send({ type: 'error', code: 'bad_request', message: 'Send text frames.' });
      }
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return client.send({ type: 'error', code: 'bad_request', message: 'Invalid JSON.' });
      }
      hub.handle(client, msg);
    });
    ws.on('close', () => {
      hub.disconnect(client);
      const remaining = (connectionsPerIp.get(ip) ?? 1) - 1;
      if (remaining > 0) connectionsPerIp.set(ip, remaining);
      else connectionsPerIp.delete(ip);
    });
    ws.on('error', () => ws.terminate());
  });

  // Drop connections that stop answering pings (closed laptop, lost wifi).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    server,
    wss,
    hub,
    store,
    listen(port = 3000, host = '0.0.0.0') {
      return new Promise((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolveListen(server.address());
        });
      });
    },
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.close(1001, 'Server shutting down');
      await new Promise((done) => wss.close(() => done()));
      await new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
      });
      store.close();
    },
  };
}
