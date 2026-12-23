// Input validation and normalisation for everything a client can send.
//
// The server never trusts client input. Text is normalised and stripped of
// characters that can be abused (control codes, bidi overrides that reorder
// text, zero-width characters used to spoof names). Message bodies are stored
// as plain text and always rendered with textContent on the client, so HTML
// is never interpreted anywhere.

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const BIDI_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ZERO_WIDTH_CHARS = /[\u200B-\u200D\u2060\uFEFF]/g;
const NICK_PATTERN = /^[\p{L}\p{N}_.\- ]+$/u;
const ROOM_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const RESERVED_NICKS = new Set(['system', 'server', 'admin', 'pulsechat']);

export const LIMITS = Object.freeze({
  nickMin: 2,
  nickMax: 24,
  roomMax: 30,
  messageMax: 1000,
});

const ok = (value) => ({ ok: true, value });
const fail = (error) => ({ ok: false, error });

/** Length in Unicode code points, so emoji count as one character. */
export function codePointLength(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function stripUnsafe(text) {
  return text
    .normalize('NFC')
    .replace(BIDI_CHARS, '')
    .replace(ZERO_WIDTH_CHARS, '');
}

/**
 * Validate a chat message body.
 * Keeps line breaks, turns tabs into spaces, collapses long runs of blank
 * lines and trims the result.
 */
export function sanitizeMessage(input, { maxLength = LIMITS.messageMax } = {}) {
  if (typeof input !== 'string') return fail('Message must be text.');
  const text = stripUnsafe(input)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(CONTROL_CHARS, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length === 0) return fail('Message is empty.');
  if (codePointLength(text) > maxLength) {
    return fail(`Message is longer than ${maxLength} characters.`);
  }
  return ok(text);
}

/** Validate a nickname: 2-24 letters, digits, spaces, "_", "-" or ".". */
export function sanitizeNick(input) {
  if (typeof input !== 'string') return fail('Nickname must be text.');
  const nick = stripUnsafe(input)
    .replace(CONTROL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim();
  const length = codePointLength(nick);
  if (length < LIMITS.nickMin || length > LIMITS.nickMax) {
    return fail(`Nickname must be ${LIMITS.nickMin}-${LIMITS.nickMax} characters.`);
  }
  if (!NICK_PATTERN.test(nick)) {
    return fail('Nickname can use letters, numbers, spaces, "_", "-" and ".".');
  }
  if (RESERVED_NICKS.has(nick.toLowerCase())) {
    return fail('That nickname is reserved.');
  }
  return ok(nick);
}

/** Validate a room name and turn it into a lowercase slug like "web-dev". */
export function sanitizeRoom(input) {
  if (typeof input !== 'string') return fail('Room name must be text.');
  const room = stripUnsafe(input)
    .replace(CONTROL_CHARS, '')
    .trim()
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  if (room.length === 0) return fail('Room name is empty.');
  if (room.length > LIMITS.roomMax) {
    return fail(`Room name must be at most ${LIMITS.roomMax} characters.`);
  }
  if (!ROOM_PATTERN.test(room)) {
    return fail('Room name can use a-z, 0-9 and "-".');
  }
  return ok(room);
}

/** Compare nicknames without caring about case, so "Ana" and "ana" clash. */
export function nickKey(nick) {
  return nick.normalize('NFKC').toLowerCase();
}
