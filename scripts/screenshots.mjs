/* global document */ // used inside page.evaluate callbacks, which run in the browser
// Renders the README screenshots from the real app in headless Chromium.
// It also works as an end-to-end check: two browser tabs join the same room,
// chat, and one sees the other typing.
//
// Needs a browser driver that is not a project dependency:
//   npm i --no-save puppeteer-core @sparticuz/chromium
//   npm run screenshots
// To use a Chrome you already have, set CHROME_PATH instead of @sparticuz/chromium.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/server.js';

async function launchBrowser() {
  let puppeteer;
  try {
    puppeteer = (await import('puppeteer-core')).default;
  } catch {
    console.error('Install the browser driver first: npm i --no-save puppeteer-core @sparticuz/chromium');
    process.exit(1);
  }
  if (process.env.CHROME_PATH) {
    return puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  }
  const chromium = (await import('@sparticuz/chromium')).default;
  return puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
  });
}

const MINUTE = 60_000;
const demo = [
  ['maya', 'Hey all! Did the new deploy go out?', 42],
  ['leo', 'Yep, shipped an hour ago. Typing indicators are live now 🎉', 40],
  ['leo', 'Rooms remember their history too, so you can scroll back after a reload.', 39],
  ['sam', 'Nice. I tried spamming the send button and it politely told me to slow down.', 31],
  ['maya', 'That is the rate limiter: bursts of 5, then one message a second.', 30],
  ['ren', 'Docs are here if anyone needs them: https://github.com/abdulrehmanh1678-hub/pulsechat', 12],
  ['sam', 'Reading now. The mobile layout looks great on my phone.', 6],
];

function seed(store) {
  const now = Date.now();
  for (const [nick, body, minutesAgo] of demo) {
    store.add({ room: 'general', nick, body, createdAt: now - minutesAgo * MINUTE });
  }
  store.add({ room: 'design', nick: 'ren', body: 'New colour palette is up for review.', createdAt: now - 90 * MINUTE });
  store.add({ room: 'help', nick: 'sam', body: 'How do I make a new room?', createdAt: now - 120 * MINUTE });
}

async function openAs(browser, base, nick, { width, height, theme = 'light', room = 'general' }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
  await page.evaluateOnNewDocument((n) => localStorage.setItem('pulsechat.nick', n), nick);
  await page.goto(`${base}/#${room}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('#chat-view:not([hidden])');
  await page.waitForFunction(() => document.querySelectorAll('.message').length > 0);
  return page;
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'pulsechat-shots-'));
  const outDir = new URL('../docs/', import.meta.url).pathname;
  mkdirSync(outDir, { recursive: true });
  const app = createApp({ dbPath: join(dir, 'demo.db') });
  seed(app.store);
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();

  try {
    // Join screen.
    const join = await browser.newPage();
    await join.setViewport({ width: 1280, height: 800, deviceScaleFactor: 2 });
    await join.goto(base, { waitUntil: 'networkidle0' });
    await join.type('#nick-input', 'maya');
    await join.screenshot({ path: `${outDir}join.png` });
    await join.close();

    // Background people so the room has presence.
    const others = [];
    for (const nick of ['sam', 'ren']) {
      others.push(await openAs(browser, base, nick, { width: 800, height: 600 }));
    }

    const maya = await openAs(browser, base, 'maya', { width: 1440, height: 900 });
    const leo = await openAs(browser, base, 'leo', { width: 1440, height: 900 });

    // Leo sends a message; Maya must receive it live.
    await leo.type('#message-input', 'Welcome back Maya 👋');
    await leo.keyboard.press('Enter');
    await maya.waitForFunction(() =>
      [...document.querySelectorAll('.message-body')].some((el) => el.textContent.includes('Welcome back Maya')),
    );

    // Leo starts typing; Maya must see the indicator.
    await leo.type('#message-input', 'Want to pair on the');
    await maya.waitForFunction(() => document.querySelector('#typing').textContent.includes('leo is typing'));
    await maya.type('#message-input', 'Sounds good, give me five minutes');
    await maya.screenshot({ path: `${outDir}chat-light.png` });

    // Dark theme.
    await maya.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await new Promise((r) => setTimeout(r, 150));
    await maya.screenshot({ path: `${outDir}chat-dark.png` });

    // Phone layout.
    const phone = await openAs(browser, base, 'kai', { width: 390, height: 844 });
    await phone.screenshot({ path: `${outDir}mobile.png` });
    await phone.click('#sidebar-open');
    await new Promise((r) => setTimeout(r, 300));
    await phone.screenshot({ path: `${outDir}mobile-rooms.png` });

    console.log(`Screenshots written to ${outDir}`);
  } finally {
    await browser.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
