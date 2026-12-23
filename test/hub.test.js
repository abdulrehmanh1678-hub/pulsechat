import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { ChatHub, DEFAULT_ROOMS } from '../src/hub.js';
import { MessageStore } from '../src/store.js';
import { fakeClient, generousLimits } from './helpers/fakes.js';

describe('ChatHub', () => {
  let store;
  let hub;

  const make = (options = {}) =>
    new ChatHub({ store, rateLimits: generousLimits, typingTimeoutMs: 30, ...options });

  function joined(nick, room = 'general', h = hub) {
    const client = fakeClient();
    h.connect(client);
    h.handle(client, { type: 'join', nick, room });
    return client;
  }

  beforeEach(() => {
    store = new MessageStore();
    hub = make();
  });
  afterEach(() => store.close());

  describe('connecting', () => {
    it('greets a new client with rooms and limits', () => {
      const client = fakeClient();
      hub.connect(client);
      const hello = client.last('hello');
      assert.deepEqual(hello.rooms.map((r) => r.name), [...DEFAULT_ROOMS]);
      assert.equal(hello.limits.messageMax, 1000);
      assert.equal(hub.connectionCount, 1);
    });

    it('ignores messages from unknown clients', () => {
      const stranger = fakeClient();
      hub.handle(stranger, { type: 'ping' });
      assert.equal(stranger.sent.length, 0);
    });
  });

  describe('joining', () => {
    it('sends the room, users and history to the joiner', () => {
      store.add({ room: 'general', nick: 'old', body: 'earlier' });
      const ada = joined('ada');
      const msg = ada.last('joined');
      assert.equal(msg.room, 'general');
      assert.equal(msg.nick, 'ada');
      assert.deepEqual(msg.users, ['ada']);
      assert.deepEqual(msg.history.map((m) => m.body), ['earlier']);
      assert.equal(msg.hasMore, false);
    });

    it('normalises the room name and defaults to general', () => {
      const a = fakeClient();
      hub.connect(a);
      hub.handle(a, { type: 'join', nick: 'ada', room: ' Web Dev ' });
      assert.equal(a.last('joined').room, 'web-dev');
      const b = fakeClient();
      hub.connect(b);
      hub.handle(b, { type: 'join', nick: 'bob' });
      assert.equal(b.last('joined').room, 'general');
    });

    it('tells people already in the room, but not the joiner', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      const presence = ada.last('presence');
      assert.deepEqual(presence, {
        type: 'presence',
        room: 'general',
        event: 'join',
        nick: 'bob',
        users: ['ada', 'bob'],
      });
      assert.equal(bob.ofType('presence').length, 0);
    });

    it('refuses a nickname already used in the room, ignoring case', () => {
      joined('Ada');
      const copycat = joined('ada');
      assert.equal(copycat.last('error').code, 'nick_taken');
      assert.equal(copycat.ofType('joined').length, 0);
    });

    it('allows the same nickname in a different room', () => {
      joined('ada', 'general');
      const other = joined('ada', 'random');
      assert.equal(other.last('joined').room, 'random');
    });

    it('rejects invalid nicknames and room names', () => {
      const a = joined('<b>');
      assert.equal(a.last('error').code, 'invalid_nick');
      const b = joined('bob', '!!!');
      assert.equal(b.last('error').code, 'invalid_room');
    });

    it('moves a client between rooms and updates both', () => {
      const ada = joined('ada', 'general');
      const bob = joined('bob', 'general');
      const cy = joined('cy', 'random');
      bob.clear();
      cy.clear();
      hub.handle(ada, { type: 'join', nick: 'ada', room: 'random' });
      assert.deepEqual(bob.last('presence'), {
        type: 'presence', room: 'general', event: 'leave', nick: 'ada', users: ['bob'],
      });
      assert.equal(cy.last('presence').event, 'join');
      assert.deepEqual(hub.usersIn('random'), ['ada', 'cy']);
      assert.deepEqual(hub.usersIn('general'), ['bob']);
    });

    it('lets a client rejoin its own room without a clash', () => {
      const ada = joined('ada');
      hub.handle(ada, { type: 'join', nick: 'ada', room: 'general' });
      assert.equal(ada.ofType('joined').length, 2);
      assert.deepEqual(hub.usersIn('general'), ['ada']);
    });

    it('broadcasts room online counts to everyone', () => {
      const watcher = fakeClient();
      hub.connect(watcher);
      joined('ada', 'lobby');
      const rooms = watcher.last('rooms').rooms;
      assert.deepEqual(rooms.find((r) => r.name === 'lobby'), { name: 'lobby', online: 1, messages: 0 });
    });
  });

  describe('messages', () => {
    it('delivers to everyone in the room and saves them', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      const outsider = joined('cy', 'random');
      hub.handle(ada, { type: 'message', text: '  hello  ' });
      for (const client of [ada, bob]) {
        const { message } = client.last('message');
        assert.equal(message.body, 'hello');
        assert.equal(message.nick, 'ada');
        assert.equal(message.room, 'general');
        assert.equal(typeof message.id, 'number');
      }
      assert.equal(outsider.ofType('message').length, 0);
      assert.equal(store.history('general').messages[0].body, 'hello');
    });

    it('echoes a clientId to the sender only', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'message', text: 'hi', clientId: 'abc' });
      assert.equal(ada.last('message').clientId, 'abc');
      assert.equal(bob.last('message').clientId, undefined);
      hub.handle(ada, { type: 'message', text: 'hi', clientId: 'x'.repeat(65) });
      assert.equal(ada.last('message').clientId, undefined);
    });

    it('requires joining first', () => {
      const client = fakeClient();
      hub.connect(client);
      hub.handle(client, { type: 'message', text: 'hi' });
      assert.equal(client.last('error').code, 'not_in_room');
    });

    it('rejects empty or overlong messages', () => {
      const small = make({ maxMessageLength: 5 });
      const ada = joined('ada', 'general', small);
      small.handle(ada, { type: 'message', text: '   ' });
      assert.equal(ada.last('error').code, 'invalid_message');
      small.handle(ada, { type: 'message', text: 'toolong' });
      assert.equal(ada.last('error').code, 'invalid_message');
      assert.equal(store.history('general').messages.length, 0);
    });
  });

  describe('typing', () => {
    it('tells others when someone starts and stops typing', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'typing', typing: true });
      assert.deepEqual(bob.last('typing'), { type: 'typing', room: 'general', nick: 'ada', typing: true });
      assert.equal(ada.ofType('typing').length, 0);
      hub.handle(ada, { type: 'typing', typing: false });
      assert.equal(bob.last('typing').typing, false);
    });

    it('only announces the start once while typing continues', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'typing', typing: true });
      hub.handle(ada, { type: 'typing', typing: true });
      hub.handle(ada, { type: 'typing', typing: true });
      assert.equal(bob.ofType('typing').length, 1);
    });

    it('clears typing automatically after a timeout', async () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'typing', typing: true });
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(bob.last('typing').typing, false);
    });

    it('clears typing when the message is sent', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'typing', typing: true });
      hub.handle(ada, { type: 'message', text: 'done' });
      const types = bob.sent.map((m) => m.type);
      assert.ok(types.lastIndexOf('typing') < types.lastIndexOf('message'));
      assert.equal(bob.last('typing').typing, false);
    });

    it('ignores typing from someone not in a room', () => {
      const client = fakeClient();
      hub.connect(client);
      hub.handle(client, { type: 'typing', typing: true });
      assert.equal(client.ofType('error').length, 0);
    });

    it('clears typing when the typist disconnects', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'typing', typing: true });
      hub.disconnect(ada);
      assert.equal(bob.last('typing').typing, false);
      assert.equal(bob.last('presence').event, 'leave');
    });
  });

  describe('history paging', () => {
    it('returns older messages before an id', () => {
      const paged = make({ historyLimit: 2 });
      for (let i = 1; i <= 5; i++) store.add({ room: 'general', nick: 'n', body: `m${i}` });
      const ada = joined('ada', 'general', paged);
      const first = ada.last('joined');
      assert.deepEqual(first.history.map((m) => m.body), ['m4', 'm5']);
      assert.equal(first.hasMore, true);
      paged.handle(ada, { type: 'history', beforeId: first.history[0].id });
      const older = ada.last('history');
      assert.deepEqual(older.messages.map((m) => m.body), ['m2', 'm3']);
      assert.equal(older.hasMore, true);
    });

    it('validates beforeId', () => {
      const ada = joined('ada');
      for (const beforeId of [undefined, 'abc', -1, 0, 1.5]) {
        hub.handle(ada, { type: 'history', beforeId });
        assert.equal(ada.last('error').code, 'bad_request');
      }
    });

    it('requires a room', () => {
      const client = fakeClient();
      hub.connect(client);
      hub.handle(client, { type: 'history', beforeId: 5 });
      assert.equal(client.last('error').code, 'not_in_room');
    });
  });

  describe('leaving and other requests', () => {
    it('leave removes the user and confirms', () => {
      const ada = joined('ada');
      const bob = joined('bob');
      hub.handle(ada, { type: 'leave' });
      assert.deepEqual(ada.last('left'), { type: 'left', room: 'general' });
      assert.deepEqual(bob.last('presence').users, ['bob']);
      hub.handle(ada, { type: 'leave' }); // already out: no-op
      assert.equal(ada.ofType('left').length, 1);
    });

    it('empty rooms disappear from the active list', () => {
      const ada = joined('ada', 'pop-up');
      hub.disconnect(ada);
      assert.equal(hub.rooms.has('pop-up'), false);
      assert.equal(hub.listRooms().some((r) => r.name === 'pop-up'), false);
      assert.equal(hub.connectionCount, 0);
      hub.disconnect(ada); // twice is fine
    });

    it('rooms with history stay listed', () => {
      const ada = joined('ada', 'archive');
      hub.handle(ada, { type: 'message', text: 'keep me' });
      hub.disconnect(ada);
      assert.deepEqual(hub.listRooms().find((r) => r.name === 'archive'), {
        name: 'archive', online: 0, messages: 1,
      });
    });

    it('answers rooms and ping', () => {
      const client = fakeClient();
      hub.connect(client);
      hub.handle(client, { type: 'rooms' });
      assert.ok(Array.isArray(client.last('rooms').rooms));
      hub.handle(client, { type: 'ping' });
      assert.equal(typeof client.last('pong').at, 'number');
    });

    it('rejects unknown types and non-objects', () => {
      const client = fakeClient();
      hub.connect(client);
      hub.handle(client, { type: 'explode' });
      assert.equal(client.last('error').code, 'unknown_type');
      for (const bad of [null, 'text', 7, ['join']]) {
        hub.handle(client, bad);
        assert.equal(client.last('error').code, 'bad_request');
      }
    });
  });

  describe('rate limiting', () => {
    it('limits chat messages with a retry hint', () => {
      let time = 0;
      const limited = make({
        now: () => time,
        rateLimits: { ...generousLimits, messages: { capacity: 2, refillPerSecond: 1 } },
      });
      const ada = joined('ada', 'general', limited);
      limited.handle(ada, { type: 'message', text: '1' });
      limited.handle(ada, { type: 'message', text: '2' });
      limited.handle(ada, { type: 'message', text: '3' });
      const error = ada.last('error');
      assert.equal(error.code, 'rate_limited');
      assert.equal(error.retryAfterMs, 1000);
      assert.equal(store.history('general').messages.length, 2);
      time += 1000;
      limited.handle(ada, { type: 'message', text: '4' });
      assert.equal(store.history('general').messages.length, 3);
    });

    it('limits all frames', () => {
      const limited = make({
        now: () => 0,
        rateLimits: { ...generousLimits, frames: { capacity: 3, refillPerSecond: 1 } },
      });
      const client = fakeClient();
      limited.connect(client);
      for (let i = 0; i < 5; i++) limited.handle(client, { type: 'ping' });
      assert.equal(client.ofType('pong').length, 3);
      assert.equal(client.last('error').code, 'rate_limited');
    });

    it('limits room joins', () => {
      const limited = make({
        now: () => 0,
        rateLimits: { ...generousLimits, joins: { capacity: 1, refillPerSecond: 0.1 } },
      });
      const ada = joined('ada', 'one', limited);
      limited.handle(ada, { type: 'join', nick: 'ada', room: 'two' });
      assert.equal(ada.last('error').code, 'rate_limited');
      assert.equal(ada.ofType('joined').length, 1);
    });

    it('drops excess typing events silently', () => {
      const limited = make({
        now: () => 0,
        rateLimits: { ...generousLimits, typing: { capacity: 1, refillPerSecond: 0.1 } },
      });
      const ada = joined('ada', 'general', limited);
      const bob = joined('bob', 'general', limited);
      limited.handle(ada, { type: 'typing', typing: true });
      limited.handle(ada, { type: 'typing', typing: false });
      assert.equal(bob.ofType('typing').length, 1);
      assert.equal(ada.ofType('error').length, 0);
    });
  });
});
