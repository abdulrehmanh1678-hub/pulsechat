// Pure helpers used by the web client. No DOM access here, so they can be
// unit-tested in Node.

export const AVATAR_COLORS = 8;
const GROUP_WINDOW_MS = 5 * 60 * 1000;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi;
const TRAILING_PUNCTUATION = /[.,!?;:)\]}'"]+$/;

/** Stable colour slot (0-7) for a nickname, so each person keeps one colour. */
export function colorIndex(nick) {
  let hash = 0;
  for (const char of nick.toLowerCase()) {
    hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  }
  return hash % AVATAR_COLORS;
}

/** One or two letters for an avatar: "Ada Lovelace" -> "AL", "bob" -> "B". */
export function initials(nick) {
  const words = nick.trim().split(/[\s_.-]+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = [...words[0]][0];
  const second = words.length > 1 ? [...words[words.length - 1]][0] : '';
  return (first + second).toUpperCase();
}

/**
 * Split text into plain parts and http(s) links. The client renders each part
 * with textContent, so nothing here is ever treated as HTML.
 */
export function splitLinks(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    let url = match[0];
    const trailing = url.match(TRAILING_PUNCTUATION);
    if (trailing) url = url.slice(0, -trailing[0].length);
    const start = match.index;
    if (start > last) parts.push({ type: 'text', value: text.slice(last, start) });
    let href = null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') href = parsed.href;
    } catch {
      href = null;
    }
    parts.push(href ? { type: 'link', value: url, href } : { type: 'text', value: url });
    last = start + url.length;
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts.length > 0 ? parts : [{ type: 'text', value: text }];
}

function sameDay(a, b) {
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate()
  );
}

/** "14:05" style time in the viewer's locale. */
export function formatTime(timestamp, locale) {
  return new Date(timestamp).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** "Today", "Yesterday" or a short date, for day separators. */
export function dayLabel(timestamp, now = Date.now(), locale) {
  if (sameDay(timestamp, now)) return 'Today';
  if (sameDay(timestamp, now - 24 * 60 * 60 * 1000)) return 'Yesterday';
  return new Date(timestamp).toLocaleDateString(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

/** True when a message should start a new day section. */
export function isNewDay(previous, message) {
  return !previous || !sameDay(previous.createdAt, message.createdAt);
}

/** Consecutive messages from one person within 5 minutes share a header. */
export function shouldGroup(previous, message) {
  return Boolean(
    previous &&
      previous.nick === message.nick &&
      message.createdAt - previous.createdAt < GROUP_WINDOW_MS &&
      sameDay(previous.createdAt, message.createdAt),
  );
}

/** "Ana is typing…", "Ana and Bo are typing…", "Ana, Bo and 2 others are typing…" */
export function typingText(nicks) {
  const names = [...nicks];
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]} are typing…`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others are typing…`;
}

/** Exponential backoff for reconnects: 0.5s, 1s, 2s … capped at 15s, with jitter. */
export function backoffDelay(attempt, random = Math.random) {
  const base = Math.min(15_000, 500 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.75 + random() * 0.5));
}

/** Same rules as the server's room names, so the UI can fix input early. */
export function toRoomSlug(input) {
  return String(input)
    .trim()
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}
