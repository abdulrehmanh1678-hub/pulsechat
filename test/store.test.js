import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { MessageStore } from '../src/store.js';

describe('MessageStore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pulsechat-store-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('adds messages and returns them oldest first', () => {
    const store = new MessageStore();
    store.add({ room: 'general', nick: 'ada', body: 'one', createdAt: 1 });
    store.add({ room: 'general', nick: 'bob', body: 'two', createdAt: 2 });
    store.add({ room: 'random', nick: 'ada', body: 'other', createdAt: 3 });
    const { messages, hasMore } = store.history('general');
    assert.deepEqual(
      messages.map((m) => [m.nick, m.body, m.createdAt]),
      [
        ['ada', 'one', 1],
        ['bob', 'two', 2],
      ],
    );
    assert.equal(hasMore, false);
    store.close();
  });

  it('pages back through older messages', () => {
    const store = new MessageStore();
    for (let i = 1; i <= 7; i++) store.add({ room: 'r', nick: 'n', body: `m${i}`, createdAt: i });
    const page1 = store.history('r', { limit: 3 });
    assert.deepEqual(page1.messages.map((m) => m.body), ['m5', 'm6', 'm7']);
    assert.equal(page1.hasMore, true);
    const page2 = store.history('r', { limit: 3, beforeId: page1.messages[0].id });
    assert.deepEqual(page2.messages.map((m) => m.body), ['m2', 'm3', 'm4']);
    assert.equal(page2.hasMore, true);
    const page3 = store.history('r', { limit: 3, beforeId: page2.messages[0].id });
    assert.deepEqual(page3.messages.map((m) => m.body), ['m1']);
    assert.equal(page3.hasMore, false);
    store.close();
  });

  it('clamps the page size', () => {
    const store = new MessageStore();
    for (let i = 0; i < 5; i++) store.add({ room: 'r', nick: 'n', body: 'x' });
    assert.equal(store.history('r', { limit: 0 }).messages.length, 1);
    assert.equal(store.history('r', { limit: 10_000 }).messages.length, 5);
    store.close();
  });

  it('lists rooms with counts, most recent first', () => {
    const store = new MessageStore();
    store.add({ room: 'old', nick: 'n', body: 'x', createdAt: 1 });
    store.add({ room: 'new', nick: 'n', body: 'x', createdAt: 5 });
    store.add({ room: 'new', nick: 'n', body: 'y', createdAt: 6 });
    assert.deepEqual(store.rooms(), [
      { name: 'new', messages: 2, lastMessageAt: 6 },
      { name: 'old', messages: 1, lastMessageAt: 1 },
    ]);
    store.close();
  });

  it('prunes old messages beyond the per-room limit', () => {
    const store = new MessageStore(':memory:', { maxPerRoom: 3 });
    for (let i = 1; i <= 6; i++) store.add({ room: 'r', nick: 'n', body: `m${i}` });
    store.add({ room: 'keep', nick: 'n', body: 'safe' });
    store.prune('r');
    assert.deepEqual(store.history('r').messages.map((m) => m.body), ['m4', 'm5', 'm6']);
    assert.equal(store.history('keep').messages.length, 1);
    store.close();
  });

  it('keeps history on disk between restarts', () => {
    const path = join(dir, 'nested', 'chat.db');
    const first = new MessageStore(path);
    first.add({ room: 'general', nick: 'ada', body: 'persisted' });
    first.close();
    const second = new MessageStore(path);
    assert.equal(second.history('general').messages[0].body, 'persisted');
    second.close();
    second.close(); // closing twice is harmless
  });

  it('stores text exactly, including quotes and markup', () => {
    const store = new MessageStore();
    const body = `'; DROP TABLE messages; -- <b>"hi"</b>`;
    store.add({ room: 'r', nick: 'n', body });
    assert.equal(store.history('r').messages[0].body, body);
    store.close();
  });
});
