#!/usr/bin/env node
// Entry point: read settings, start the server, shut down cleanly.

import { loadConfig } from './config.js';
import { createApp } from './server.js';

const config = loadConfig();
const app = createApp(config);
const address = await app.listen(config.port, config.host);
const shownHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
console.log(`PulseChat listening on http://${shownHost}:${address.port}`);

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, closing connections...`);
  const force = setTimeout(() => process.exit(1), 5000);
  force.unref();
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
