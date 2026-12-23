// Message history, kept in SQLite through Node's built-in node:sqlite module,
// so there are no native add-ons to compile.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    room       TEXT    NOT NULL,
    nick       TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_room_id ON messages (room, id);
`;

function toMessage(row) {
  return {
    id: Number(row.id),
    room: row.room,
    nick: row.nick,
    body: row.body,
    createdAt: Number(row.created_at),
  };
}

export class MessageStore {
  /**
   * @param {string} [path]  File path, or ":memory:" for a throwaway database.
   * @param {object} [options]
   * @param {number} [options.maxPerRoom]  Oldest messages beyond this are pruned.
   */
  constructor(path = ':memory:', { maxPerRoom = 5000 } = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.maxPerRoom = maxPerRoom;
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 2000;');
    this.db.exec(SCHEMA);

    this.statements = {
      insert: this.db.prepare(
        'INSERT INTO messages (room, nick, body, created_at) VALUES (?, ?, ?, ?)',
      ),
      latest: this.db.prepare(
        'SELECT * FROM messages WHERE room = ? ORDER BY id DESC LIMIT ?',
      ),
      before: this.db.prepare(
        'SELECT * FROM messages WHERE room = ? AND id < ? ORDER BY id DESC LIMIT ?',
      ),
      rooms: this.db.prepare(
        `SELECT room, COUNT(*) AS count, MAX(created_at) AS last
           FROM messages GROUP BY room ORDER BY last DESC LIMIT ?`,
      ),
      prune: this.db.prepare(
        `DELETE FROM messages WHERE room = ? AND id <= (
           SELECT id FROM messages WHERE room = ? ORDER BY id DESC LIMIT 1 OFFSET ?
         )`,
      ),
    };
  }

  /** Save a message and return it with its id. */
  add({ room, nick, body, createdAt = Date.now() }) {
    const result = this.statements.insert.run(room, nick, body, createdAt);
    const id = Number(result.lastInsertRowid);
    if (id % 100 === 0) this.prune(room);
    return { id, room, nick, body, createdAt };
  }

  /**
   * Messages for a room, oldest first.
   * Pass `beforeId` to page back through older messages.
   * Returns `{ messages, hasMore }`.
   */
  history(room, { limit = 50, beforeId } = {}) {
    const size = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows =
      beforeId === undefined
        ? this.statements.latest.all(room, size + 1)
        : this.statements.before.all(room, Math.trunc(beforeId), size + 1);
    const hasMore = rows.length > size;
    const messages = rows.slice(0, size).reverse().map(toMessage);
    return { messages, hasMore };
  }

  /** Rooms that have history, most recently active first. */
  rooms(limit = 50) {
    return this.statements.rooms.all(limit).map((row) => ({
      name: row.room,
      messages: Number(row.count),
      lastMessageAt: Number(row.last),
    }));
  }

  /** Drop messages older than the newest `maxPerRoom` in a room. */
  prune(room) {
    this.statements.prune.run(room, room, this.maxPerRoom);
  }

  close() {
    if (this.db.isOpen) this.db.close();
  }
}
