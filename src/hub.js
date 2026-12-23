// The chat logic, independent of WebSockets.
//
// A "client" is any object with an `id` and a `send(payload)` function, which
// makes the hub easy to test with plain fakes. The server wraps each WebSocket
// in such an object.

import { createLimiters, DEFAULT_RATE_LIMITS } from './rateLimiter.js';
import {
  LIMITS,
  nickKey,
  sanitizeMessage,
  sanitizeNick,
  sanitizeRoom,
} from './sanitize.js';

export const DEFAULT_ROOMS = Object.freeze(['general', 'random', 'help']);

export class ChatHub {
  /**
   * @param {object} options
   * @param {import('./store.js').MessageStore} options.store
   * @param {number} [options.historyLimit]  Messages sent when joining.
   * @param {number} [options.maxMessageLength]
   * @param {number} [options.typingTimeoutMs]  Typing state clears after this.
   * @param {object} [options.rateLimits]
   * @param {() => number} [options.now]
   */
  constructor({
    store,
    historyLimit = 50,
    maxMessageLength = LIMITS.messageMax,
    typingTimeoutMs = 5000,
    rateLimits = DEFAULT_RATE_LIMITS,
    now = Date.now,
  }) {
    this.store = store;
    this.historyLimit = historyLimit;
    this.maxMessageLength = maxMessageLength;
    this.typingTimeoutMs = typingTimeoutMs;
    this.rateLimits = rateLimits;
    this.now = now;
    /** @type {Map<string, {client: object, room?: string, nick?: string, limiters: object, typingTimer?: NodeJS.Timeout}>} */
    this.sessions = new Map();
    /** @type {Map<string, Map<string, string>>} room -> nickKey -> client id */
    this.rooms = new Map();
  }

  get connectionCount() {
    return this.sessions.size;
  }

  connect(client) {
    this.sessions.set(client.id, {
      client,
      limiters: createLimiters(this.rateLimits, this.now),
    });
    client.send({
      type: 'hello',
      rooms: this.listRooms(),
      limits: { ...LIMITS, messageMax: this.maxMessageLength },
    });
  }

  disconnect(client) {
    const session = this.sessions.get(client.id);
    if (!session) return;
    this.#leaveRoom(session);
    this.sessions.delete(client.id);
  }

  /** Handle one parsed message from a client. */
  handle(client, msg) {
    const session = this.sessions.get(client.id);
    if (!session) return;

    if (!session.limiters.frames.take()) {
      this.#rateLimited(session, 'frames');
      return;
    }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
      this.#error(session, 'bad_request', 'Expected a JSON object.');
      return;
    }

    switch (msg.type) {
      case 'join':
        return this.#join(session, msg);
      case 'leave':
        return this.#leaveRoom(session, true);
      case 'message':
        return this.#message(session, msg);
      case 'typing':
        return this.#typing(session, msg);
      case 'history':
        return this.#history(session, msg);
      case 'rooms':
        return session.client.send({ type: 'rooms', rooms: this.listRooms() });
      case 'ping':
        return session.client.send({ type: 'pong', at: this.now() });
      default:
        return this.#error(session, 'unknown_type', 'Unknown message type.');
    }
  }

  /** Default rooms, rooms with people in them and rooms with history. */
  listRooms() {
    const byName = new Map();
    const add = (name) => {
      if (!byName.has(name)) byName.set(name, { name, online: 0, messages: 0 });
      return byName.get(name);
    };
    for (const name of DEFAULT_ROOMS) add(name);
    for (const row of this.store.rooms(30)) add(row.name).messages = row.messages;
    for (const [name, members] of this.rooms) add(name).online = members.size;
    return [...byName.values()];
  }

  usersIn(room) {
    const members = this.rooms.get(room);
    if (!members) return [];
    return [...members.values()]
      .map((id) => this.sessions.get(id)?.nick)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }

  #join(session, msg) {
    if (!session.limiters.joins.take()) return this.#rateLimited(session, 'joins');

    const nick = sanitizeNick(msg.nick);
    if (!nick.ok) return this.#error(session, 'invalid_nick', nick.error);
    const room = sanitizeRoom(msg.room ?? 'general');
    if (!room.ok) return this.#error(session, 'invalid_room', room.error);

    const members = this.rooms.get(room.value);
    const takenBy = members?.get(nickKey(nick.value));
    if (takenBy && takenBy !== session.client.id) {
      return this.#error(session, 'nick_taken', `"${nick.value}" is already in #${room.value}.`);
    }

    this.#leaveRoom(session);
    session.nick = nick.value;
    session.room = room.value;
    if (!this.rooms.has(room.value)) this.rooms.set(room.value, new Map());
    this.rooms.get(room.value).set(nickKey(nick.value), session.client.id);

    const { messages, hasMore } = this.store.history(room.value, { limit: this.historyLimit });
    session.client.send({
      type: 'joined',
      room: room.value,
      nick: nick.value,
      users: this.usersIn(room.value),
      history: messages,
      hasMore,
    });
    this.#broadcastPresence(room.value, 'join', nick.value, session.client.id);
    this.#broadcastRooms();
  }

  #leaveRoom(session, notify = false) {
    const { room, nick } = session;
    if (!room) return;
    this.#clearTyping(session);
    const members = this.rooms.get(room);
    members?.delete(nickKey(nick));
    if (members && members.size === 0) this.rooms.delete(room);
    session.room = undefined;
    if (notify) session.client.send({ type: 'left', room });
    this.#broadcastPresence(room, 'leave', nick);
    this.#broadcastRooms();
  }

  #message(session, msg) {
    if (!session.room) return this.#error(session, 'not_in_room', 'Join a room first.');
    if (!session.limiters.messages.take()) return this.#rateLimited(session, 'messages');

    const body = sanitizeMessage(msg.text, { maxLength: this.maxMessageLength });
    if (!body.ok) return this.#error(session, 'invalid_message', body.error);

    this.#clearTyping(session);
    const message = this.store.add({
      room: session.room,
      nick: session.nick,
      body: body.value,
      createdAt: this.now(),
    });
    const clientId =
      typeof msg.clientId === 'string' && msg.clientId.length <= 64 ? msg.clientId : undefined;
    for (const peer of this.#peers(session.room)) {
      const payload = { type: 'message', message };
      if (clientId && peer === session) payload.clientId = clientId;
      peer.client.send(payload);
    }
  }

  #typing(session, msg) {
    if (!session.room) return;
    if (!session.limiters.typing.take()) return; // silently dropped
    const typing = msg.typing === true;
    if (typing) {
      const wasTyping = Boolean(session.typingTimer);
      clearTimeout(session.typingTimer);
      session.typingTimer = setTimeout(() => this.#clearTyping(session), this.typingTimeoutMs);
      session.typingTimer.unref?.();
      if (!wasTyping) this.#broadcastTyping(session, true);
    } else {
      this.#clearTyping(session);
    }
  }

  #clearTyping(session) {
    if (!session.typingTimer) return;
    clearTimeout(session.typingTimer);
    session.typingTimer = undefined;
    if (session.room) this.#broadcastTyping(session, false);
  }

  #broadcastTyping(session, typing) {
    for (const peer of this.#peers(session.room)) {
      if (peer === session) continue;
      peer.client.send({ type: 'typing', room: session.room, nick: session.nick, typing });
    }
  }

  #history(session, msg) {
    if (!session.room) return this.#error(session, 'not_in_room', 'Join a room first.');
    const beforeId = Number(msg.beforeId);
    if (!Number.isSafeInteger(beforeId) || beforeId < 1) {
      return this.#error(session, 'bad_request', 'beforeId must be a positive integer.');
    }
    const { messages, hasMore } = this.store.history(session.room, {
      limit: this.historyLimit,
      beforeId,
    });
    session.client.send({ type: 'history', room: session.room, messages, hasMore });
  }

  #broadcastPresence(room, event, nick, exceptId) {
    const users = this.usersIn(room);
    for (const peer of this.#peers(room)) {
      if (peer.client.id === exceptId) continue;
      peer.client.send({ type: 'presence', room, event, nick, users });
    }
  }

  #broadcastRooms() {
    const rooms = this.listRooms();
    for (const session of this.sessions.values()) {
      session.client.send({ type: 'rooms', rooms });
    }
  }

  *#peers(room) {
    const members = this.rooms.get(room);
    if (!members) return;
    for (const id of members.values()) {
      const session = this.sessions.get(id);
      if (session) yield session;
    }
  }

  #rateLimited(session, bucket) {
    const retryAfterMs = session.limiters[bucket].retryAfterMs();
    session.client.send({
      type: 'error',
      code: 'rate_limited',
      message: 'Slow down a little.',
      retryAfterMs,
    });
  }

  #error(session, code, message) {
    session.client.send({ type: 'error', code, message });
  }
}
