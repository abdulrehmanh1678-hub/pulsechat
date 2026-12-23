// PulseChat web client. Plain DOM, no framework.
// All user text is inserted with textContent, never innerHTML.

import {
  backoffDelay,
  colorIndex,
  dayLabel,
  formatTime,
  initials,
  isNewDay,
  shouldGroup,
  splitLinks,
  toRoomSlug,
  typingText,
} from './format.js';

const $ = (id) => document.getElementById(id);
const els = {
  joinView: $('join-view'),
  joinForm: $('join-form'),
  nickInput: $('nick-input'),
  roomInput: $('room-input'),
  roomSuggestions: $('room-suggestions'),
  joinError: $('join-error'),
  joinButton: $('join-button'),
  chatView: $('chat-view'),
  sidebar: $('sidebar'),
  roomList: $('room-list'),
  newRoomForm: $('new-room-form'),
  newRoomInput: $('new-room-input'),
  meAvatar: $('me-avatar'),
  meName: $('me-name'),
  themeToggle: $('theme-toggle'),
  logout: $('logout'),
  roomTitle: $('room-title'),
  onlineCount: $('online-count'),
  status: $('connection-status'),
  messages: $('messages'),
  messageList: $('message-list'),
  emptyState: $('empty-state'),
  loadOlder: $('load-older'),
  typing: $('typing'),
  composer: $('composer'),
  input: $('message-input'),
  charCount: $('char-count'),
  people: $('people'),
  peopleCount: $('people-count'),
  userList: $('user-list'),
  scrim: $('scrim'),
  toast: $('toast'),
};

const state = {
  ws: null,
  attempt: 0,
  reconnectTimer: null,
  nick: localStorage.getItem('pulsechat.nick') ?? '',
  room: null,
  wantedRoom: null,
  joined: false,
  users: [],
  rooms: [],
  history: [], // messages currently shown, oldest first
  hasMore: false,
  typing: new Map(), // nick -> timeout
  limits: { messageMax: 1000 },
  typingSent: false,
  typingStopTimer: null,
  unread: 0,
};

/* ---------- theme ---------- */

function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
applyTheme(localStorage.getItem('pulsechat.theme'));
els.themeToggle.addEventListener('click', () => {
  const current =
    document.documentElement.dataset.theme ??
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem('pulsechat.theme', next);
  applyTheme(next);
});

/* ---------- connection ---------- */

function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws`;
}

function setStatus(stateName, text) {
  els.status.dataset.state = stateName;
  els.status.textContent = text;
}

function connect() {
  clearTimeout(state.reconnectTimer);
  setStatus('connecting', state.attempt === 0 ? 'Connecting…' : 'Reconnecting…');
  const ws = new WebSocket(socketUrl());
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.attempt = 0;
    setStatus('online', 'Live');
    if (state.wantedRoom && state.nick) send({ type: 'join', nick: state.nick, room: state.wantedRoom });
  });
  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handlers[msg.type]?.(msg);
  });
  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    state.joined = false;
    clearTyping();
    setStatus('offline', 'Offline, retrying…');
    const delay = backoffDelay(state.attempt++);
    state.reconnectTimer = setTimeout(connect, delay);
  });
}

function send(payload) {
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

/* ---------- server events ---------- */

const handlers = {
  hello(msg) {
    state.limits = msg.limits ?? state.limits;
    renderRooms(msg.rooms);
  },

  joined(msg) {
    state.joined = true;
    state.room = msg.room;
    state.wantedRoom = msg.room;
    state.nick = msg.nick;
    state.users = msg.users;
    state.history = [];
    state.hasMore = msg.hasMore;
    localStorage.setItem('pulsechat.nick', msg.nick);
    if (location.hash !== `#${msg.room}`) history.replaceState(null, '', `#${msg.room}`);

    showChat();
    clearTyping();
    els.messageList.replaceChildren();
    appendMessages(msg.history);
    renderUsers();
    renderHeader();
    renderRooms(state.rooms);
    scrollToBottom(true);
    els.input.focus();
  },

  presence(msg) {
    if (msg.room !== state.room) return;
    state.users = msg.users;
    if (msg.event === 'leave') removeTyping(msg.nick);
    appendNotice(`${msg.nick} ${msg.event === 'join' ? 'joined' : 'left'}`);
    renderUsers();
    renderHeader();
  },

  message({ message }) {
    if (message.room !== state.room) return;
    removeTyping(message.nick);
    const nearBottom = isNearBottom();
    appendMessages([message]);
    if (nearBottom || message.nick === state.nick) scrollToBottom();
    if (document.hidden && message.nick !== state.nick) {
      state.unread += 1;
      updateTitle();
    }
  },

  history(msg) {
    if (msg.room !== state.room) return;
    state.hasMore = msg.hasMore;
    prependMessages(msg.messages);
  },

  typing(msg) {
    if (msg.room !== state.room || msg.nick === state.nick) return;
    if (msg.typing) {
      clearTimeout(state.typing.get(msg.nick));
      state.typing.set(msg.nick, setTimeout(() => removeTyping(msg.nick), 6000));
    } else {
      removeTyping(msg.nick);
    }
    renderTyping();
  },

  rooms(msg) {
    renderRooms(msg.rooms);
  },

  left() {
    state.joined = false;
  },

  error(msg) {
    if (!state.joined && ['invalid_nick', 'nick_taken', 'invalid_room'].includes(msg.code)) {
      state.wantedRoom = null;
      showJoin(msg.message);
      return;
    }
    if (msg.code === 'rate_limited') {
      const seconds = Math.max(1, Math.ceil((msg.retryAfterMs ?? 1000) / 1000));
      showToast(`Slow down a little. Try again in ${seconds}s.`);
      return;
    }
    showToast(msg.message ?? 'Something went wrong.');
  },
};

/* ---------- rendering ---------- */

function avatar(nick, className = 'avatar') {
  const el = document.createElement('span');
  el.className = `${className} color-${colorIndex(nick)}`;
  el.textContent = initials(nick);
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function messageBody(text) {
  const body = document.createElement('div');
  body.className = 'message-body';
  for (const part of splitLinks(text)) {
    if (part.type === 'link') {
      const a = document.createElement('a');
      a.href = part.href;
      a.textContent = part.value;
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
      body.append(a);
    } else {
      body.append(document.createTextNode(part.value));
    }
  }
  return body;
}

function daySeparator(timestamp) {
  const li = document.createElement('li');
  li.className = 'day-separator';
  li.textContent = dayLabel(timestamp);
  return li;
}

function messageItem(message, previous) {
  const grouped = shouldGroup(previous, message);
  const li = document.createElement('li');
  li.className = `message${grouped ? ' message--grouped' : ''}${message.nick === state.nick ? ' message--mine' : ''}`;
  li.dataset.id = String(message.id);

  if (grouped) {
    const time = document.createElement('time');
    time.className = 'message-time-hover';
    time.dateTime = new Date(message.createdAt).toISOString();
    time.textContent = formatTime(message.createdAt);
    li.append(time);
  } else {
    li.append(avatar(message.nick));
  }

  const content = document.createElement('div');
  content.className = 'message-content';
  if (!grouped) {
    const meta = document.createElement('div');
    meta.className = 'message-meta';
    const name = document.createElement('span');
    name.className = `message-nick text-${colorIndex(message.nick)}`;
    name.textContent = message.nick;
    const time = document.createElement('time');
    time.className = 'message-time';
    time.dateTime = new Date(message.createdAt).toISOString();
    time.textContent = formatTime(message.createdAt);
    meta.append(name, time);
    content.append(meta);
  }
  content.append(messageBody(message.body));
  li.append(content);
  return li;
}

/**
 * @param previous  Message to group with (undefined after a notice).
 * @param previousDay  Last message shown, used for day separators.
 */
function buildItems(messages, previous, previousDay = previous) {
  const fragment = document.createDocumentFragment();
  let prev = previous;
  let prevDay = previousDay;
  for (const message of messages) {
    if (isNewDay(prevDay, message)) fragment.append(daySeparator(message.createdAt));
    fragment.append(messageItem(message, prev));
    prev = message;
    prevDay = message;
  }
  return fragment;
}

function lastMessageItem() {
  const items = els.messageList.children;
  return items[items.length - 1];
}

function appendMessages(messages) {
  if (messages.length === 0) return updateEmpty();
  // A notice in between breaks grouping, so the next message gets a header.
  const lastIsNotice = lastMessageItem()?.classList.contains('notice');
  const last = state.history.at(-1);
  els.messageList.append(buildItems(messages, lastIsNotice ? undefined : last, last));
  state.history.push(...messages);
  updateEmpty();
}

function prependMessages(messages) {
  if (messages.length === 0) return updateEmpty();
  const scroller = els.messages;
  const before = scroller.scrollHeight - scroller.scrollTop;
  // Rebuild so grouping and day separators stay right across the join point.
  state.history = [...messages, ...state.history];
  els.messageList.replaceChildren(buildItems(state.history));
  scroller.scrollTop = scroller.scrollHeight - before;
  updateEmpty();
}

function appendNotice(text) {
  const li = document.createElement('li');
  li.className = 'notice';
  li.textContent = text;
  const nearBottom = isNearBottom();
  els.messageList.append(li);
  if (nearBottom) scrollToBottom();
}

function updateEmpty() {
  els.emptyState.hidden = state.history.length > 0;
  els.loadOlder.hidden = !state.hasMore;
}

function renderHeader() {
  els.roomTitle.textContent = `# ${state.room}`;
  els.onlineCount.textContent = `${state.users.length} online`;
  els.input.placeholder = `Message #${state.room}`;
  els.meName.textContent = state.nick;
  els.meAvatar.replaceWith((els.meAvatar = avatar(state.nick)));
  els.meAvatar.id = 'me-avatar';
  updateTitle();
}

function renderUsers() {
  els.peopleCount.textContent = `· ${state.users.length}`;
  els.userList.replaceChildren(
    ...state.users.map((nick) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = nick;
      li.append(avatar(nick, 'avatar avatar--small'), name);
      if (nick === state.nick) {
        const you = document.createElement('span');
        you.className = 'muted';
        you.textContent = '(you)';
        li.append(you);
      }
      return li;
    }),
  );
}

function renderRooms(rooms = []) {
  state.rooms = rooms;
  els.roomList.replaceChildren(
    ...rooms.map((room) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'room-button';
      if (room.name === state.room) button.setAttribute('aria-current', 'true');
      const name = document.createElement('span');
      name.textContent = `# ${room.name}`;
      button.append(name);
      if (room.online > 0) {
        const count = document.createElement('span');
        count.className = 'room-online';
        count.textContent = String(room.online);
        count.title = `${room.online} online`;
        button.append(count);
      }
      button.addEventListener('click', () => switchRoom(room.name));
      li.append(button);
      return li;
    }),
  );
  els.roomSuggestions.replaceChildren(
    ...rooms.map((room) => {
      const option = document.createElement('option');
      option.value = room.name;
      return option;
    }),
  );
}

function renderTyping() {
  els.typing.textContent = typingText(state.typing.keys());
}

function removeTyping(nick) {
  if (!state.typing.has(nick)) return;
  clearTimeout(state.typing.get(nick));
  state.typing.delete(nick);
  renderTyping();
}

function clearTyping() {
  for (const timer of state.typing.values()) clearTimeout(timer);
  state.typing.clear();
  renderTyping();
}

function updateTitle() {
  const prefix = state.unread > 0 ? `(${state.unread}) ` : '';
  document.title = state.room ? `${prefix}#${state.room} · PulseChat` : 'PulseChat';
}

/* ---------- scrolling ---------- */

function isNearBottom() {
  const { scrollTop, scrollHeight, clientHeight } = els.messages;
  return scrollHeight - scrollTop - clientHeight < 120;
}

function scrollToBottom(instant = false) {
  els.messages.scrollTo({ top: els.messages.scrollHeight, behavior: instant ? 'instant' : 'smooth' });
}

/* ---------- views ---------- */

function showJoin(error = '') {
  els.chatView.hidden = true;
  els.joinView.hidden = false;
  els.joinError.textContent = error;
  els.joinButton.disabled = false;
  els.nickInput.value = state.nick;
  els.nickInput.focus();
}

function showChat() {
  els.joinView.hidden = true;
  els.chatView.hidden = false;
  closePanels();
}

function closePanels() {
  els.sidebar.classList.remove('open');
  els.people.classList.remove('open');
  els.scrim.hidden = true;
}

function switchRoom(name) {
  const room = toRoomSlug(name);
  if (!room || room === state.room) return closePanels();
  state.wantedRoom = room;
  sendTypingStop();
  send({ type: 'join', nick: state.nick, room });
}

let toastTimer;
function showToast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3500);
}

/* ---------- composer ---------- */

function autoSize() {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(els.input.scrollHeight, 160)}px`;
}

function updateCharCount() {
  const length = [...els.input.value].length;
  const max = state.limits.messageMax ?? 1000;
  const remaining = max - length;
  els.charCount.textContent = remaining <= 100 ? String(remaining) : '';
  els.charCount.classList.toggle('over', remaining < 0);
}

function sendTypingStop() {
  clearTimeout(state.typingStopTimer);
  if (state.typingSent) {
    send({ type: 'typing', typing: false });
    state.typingSent = false;
  }
}

els.input.addEventListener('input', () => {
  autoSize();
  updateCharCount();
  if (!state.joined) return;
  if (els.input.value.trim() === '') return sendTypingStop();
  if (!state.typingSent) {
    send({ type: 'typing', typing: true });
    state.typingSent = true;
  }
  clearTimeout(state.typingStopTimer);
  state.typingStopTimer = setTimeout(sendTypingStop, 3000);
});

els.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = els.input.value.trim();
  if (!text) return;
  if ([...text].length > (state.limits.messageMax ?? 1000)) {
    showToast('That message is too long.');
    return;
  }
  if (!send({ type: 'message', text })) {
    showToast('You are offline. Your message was not sent.');
    return;
  }
  state.typingSent = false; // the server clears typing when a message arrives
  clearTimeout(state.typingStopTimer);
  els.input.value = '';
  autoSize();
  updateCharCount();
});

/* ---------- other controls ---------- */

els.joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const nick = els.nickInput.value.trim();
  const room = toRoomSlug(els.roomInput.value) || 'general';
  if (nick.length < 2) {
    els.joinError.textContent = 'Pick a nickname with at least 2 characters.';
    return;
  }
  state.nick = nick;
  state.wantedRoom = room;
  els.joinError.textContent = '';
  els.joinButton.disabled = true;
  if (!send({ type: 'join', nick, room })) {
    // Not connected yet; the open handler joins once the socket is ready.
    setTimeout(() => {
      els.joinButton.disabled = false;
    }, 1500);
  }
});

els.newRoomForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const room = toRoomSlug(els.newRoomInput.value);
  if (!room) return showToast('Room names use a-z, 0-9 and "-".');
  els.newRoomInput.value = '';
  switchRoom(room);
});

els.loadOlder.addEventListener('click', () => {
  const oldest = state.history[0];
  if (oldest) send({ type: 'history', beforeId: oldest.id });
});

els.logout.addEventListener('click', () => {
  send({ type: 'leave' });
  state.room = null;
  state.wantedRoom = null;
  state.joined = false;
  history.replaceState(null, '', location.pathname);
  updateTitle();
  showJoin();
});

$('sidebar-open').addEventListener('click', () => {
  els.sidebar.classList.add('open');
  els.scrim.hidden = false;
});
$('sidebar-close').addEventListener('click', closePanels);
$('people-toggle').addEventListener('click', () => {
  const open = !els.people.classList.contains('open');
  els.people.classList.toggle('open', open);
  els.chatView.classList.toggle('people-hidden', !open && innerWidth > 1100);
  els.scrim.hidden = !open || innerWidth > 1100;
});
els.scrim.addEventListener('click', closePanels);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closePanels();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    state.unread = 0;
    updateTitle();
  }
});

/* ---------- start ---------- */

const hashRoom = toRoomSlug(decodeURIComponent(location.hash.slice(1)));
if (hashRoom) els.roomInput.value = hashRoom;
els.nickInput.value = state.nick;
if (state.nick && hashRoom) {
  // Returning visitor with a room link: join straight away.
  state.wantedRoom = hashRoom;
}
connect();
if (!state.wantedRoom) showJoin();
