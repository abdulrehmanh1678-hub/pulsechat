# PulseChat

[![CI](https://github.com/abdulrehmanh1678-hub/pulsechat/actions/workflows/ci.yml/badge.svg)](https://github.com/abdulrehmanh1678-hub/pulsechat/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

A real-time chat app built with **Node.js and WebSockets**, with no frontend framework and no native add-ons.
Rooms, nicknames, live presence, typing indicators and message history that survives restarts, plus the
protections a public chat needs: rate limiting, input sanitising, origin checks and a strict Content Security Policy.

![PulseChat in the light theme: rooms on the left, the #general conversation in the middle with "leo is typing…" above the composer, and who is online on the right](docs/chat-light.png)

<p align="center">
  <img src="docs/chat-dark.png" alt="Dark theme" width="64%" />
  &nbsp;
  <img src="docs/mobile.png" alt="Phone layout" width="18%" />
  <img src="docs/mobile-rooms.png" alt="Phone layout with the rooms drawer open" width="18%" />
</p>

## Features

- **Rooms**: `#general`, `#random` and `#help` are always there; type a name to create any other room. Room links work (`/#design`).
- **Nicknames**: unique per room (case-insensitive), validated on the server, remembered in the browser.
- **Presence**: who is online in each room, live online counts in the room list, join and leave notices.
- **Typing indicators**: "ana and bo are typing…", cleared on send, on leave, or automatically after a few seconds.
- **Message history in SQLite**: the last 50 messages arrive on join, "Load older messages" pages back, and old messages are pruned per room.
- **Resilient client**: reconnects with exponential backoff and rejoins its room; unread count in the tab title.
- **Clean, responsive UI**: three columns on desktop, drawers on phones, light and dark themes, keyboard friendly (Enter to send, Shift+Enter for a new line, Esc closes drawers).

## Security and abuse protection

| Concern | What PulseChat does |
| --- | --- |
| Flooding | Token-bucket rate limits per connection: all frames (30 burst, 10/s), messages (5 burst, 1/s), room joins and typing events. Clients get a `retryAfterMs` hint. |
| Too many sockets | At most 20 connections per IP (configurable). |
| Huge frames | WebSocket frames over 8 KB close the connection (code 1009). Messages are capped at 1000 characters. |
| XSS | Message text is stored as plain text and always rendered with `textContent`. Only `http(s)` links are made clickable, with `rel="noopener noreferrer nofollow"`. A strict CSP (`script-src 'self'`, no inline scripts or styles) backs this up. |
| Spoofing and invisible text | Bidi overrides, zero-width and control characters are stripped; nicknames are limited to letters, numbers, spaces and `_ - .`; reserved names such as `system` are refused. |
| Cross-site WebSocket hijacking | Browser `Origin` must match the host (or `ALLOWED_ORIGINS`). |
| SQL injection | Every query is a prepared statement. |
| Path traversal | Static files are resolved and checked to stay inside `public/`. |
| Dead connections | Ping/pong heartbeat drops sockets that stop answering. |

## Quick start

Requires Node.js 22.13 or newer (it uses the built-in `node:sqlite` module).

```bash
git clone https://github.com/abdulrehmanh1678-hub/pulsechat.git
cd pulsechat
npm install
npm start
```

Open <http://localhost:3000> in two browser windows, pick two nicknames and start chatting.

### With Docker

```bash
docker compose up --build
```

Message history is kept in the `pulsechat-data` volume. Or without compose:

```bash
docker build -t pulsechat .
docker run -p 3000:3000 -v pulsechat-data:/data pulsechat
```

The image runs as the unprivileged `node` user and has a health check on `/healthz`.

## Configuration

All settings are environment variables (see [`.env.example`](.env.example)).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `DB_PATH` | `./data/pulsechat.db` | SQLite file (`:memory:` for no persistence) |
| `HISTORY_LIMIT` | `50` | Messages sent on join and per "load older" page |
| `MAX_MESSAGE_LENGTH` | `1000` | Longest message, in characters |
| `MAX_MESSAGES_PER_ROOM` | `5000` | Older messages are pruned beyond this |
| `MAX_CONNECTIONS_PER_IP` | `20` | Simultaneous sockets per client IP |
| `ALLOWED_ORIGINS` | *(same host)* | Comma-separated origins allowed to open the socket |
| `TRUST_PROXY` | `false` | Use `X-Forwarded-For` for the client IP (only behind a trusted proxy) |

## How it works

```
browser (public/js/app.js)
   │  JSON over WebSocket  /ws
   ▼
src/server.js   HTTP static files, /healthz, /api/rooms, upgrade checks, heartbeat
   │
   ▼
src/hub.js      rooms, nicknames, presence, typing, history paging, rate limits
   │                    │
   ▼                    ▼
src/store.js        src/sanitize.js, src/rateLimiter.js
(node:sqlite)
```

`ChatHub` knows nothing about WebSockets: a client is any object with an `id` and a `send()` method.
That keeps the chat rules easy to test with plain fakes, and the transport easy to swap.

### Protocol

Every frame is a JSON object with a `type`.

**Client → server**

| Type | Fields | Effect |
| --- | --- | --- |
| `join` | `nick`, `room` | Join (or switch to) a room |
| `message` | `text`, optional `clientId` | Send a message to the room |
| `typing` | `typing: true \| false` | Start or stop the typing indicator |
| `history` | `beforeId` | Fetch older messages |
| `leave` | | Leave the current room |
| `rooms` | | Ask for the room list |
| `ping` | | Server answers `pong` |

**Server → client**

| Type | Fields |
| --- | --- |
| `hello` | `rooms`, `limits` |
| `joined` | `room`, `nick`, `users`, `history`, `hasMore` |
| `message` | `message: { id, room, nick, body, createdAt }`, `clientId` (sender only) |
| `presence` | `room`, `event: "join" \| "leave"`, `nick`, `users` |
| `typing` | `room`, `nick`, `typing` |
| `history` | `room`, `messages`, `hasMore` |
| `rooms` | `rooms: [{ name, online, messages }]` |
| `left` | `room` |
| `error` | `code`, `message`, `retryAfterMs` (when rate limited) |

Error codes: `bad_request`, `unknown_type`, `invalid_nick`, `invalid_room`, `invalid_message`, `nick_taken`, `not_in_room`, `rate_limited`.

Try it from a terminal with any WebSocket client, for example:

```bash
npx wscat -c ws://localhost:3000/ws
> {"type":"join","nick":"terminal","room":"general"}
> {"type":"message","text":"hello from the command line"}
```

## Development

```bash
npm run dev            # restart on file changes
npm test               # 100+ tests with node:test
npm run test:coverage  # with a coverage report
npm run lint           # ESLint
```

The tests cover the sanitising rules, the token bucket, the SQLite store, every chat event in the hub,
and the real server end to end over HTTP and WebSockets: live delivery, presence, typing, history after
a restart, rate limits, oversized frames, origin checks, connection caps, heartbeats and path traversal.

CI runs lint, the tests on Node 22 and 24 (Linux, plus Windows and macOS on Node 22), and builds and
smoke-tests the Docker image.

### Screenshots

The images in `docs/` are rendered from the running app in headless Chromium. The script also acts as a
browser end-to-end test: two tabs join a room, one sends a message and starts typing, and the other must see both.

```bash
npm i --no-save puppeteer-core @sparticuz/chromium   # or set CHROME_PATH to a local Chrome
npm run screenshots
```

## Project layout

```
public/            web client (HTML, CSS, ES modules)
  js/app.js        DOM and socket handling
  js/format.js     pure helpers (links, grouping, typing text), unit tested
src/
  index.js         entry point and graceful shutdown
  server.js        HTTP + WebSocket server
  hub.js           chat logic
  store.js         SQLite message history
  sanitize.js      input validation
  rateLimiter.js   token bucket
  config.js        environment settings
test/              node:test suites
scripts/           screenshot renderer
```

## Ideas for next steps

- Accounts and persistent identities (sessions or OAuth)
- Direct messages and private rooms
- Horizontal scaling with Redis pub/sub between instances
- Message edits, reactions and file uploads

## License

[MIT](LICENSE)
