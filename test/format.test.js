import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  AVATAR_COLORS,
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
} from '../public/js/format.js';

describe('client format helpers', () => {
  it('gives each nickname a stable colour slot', () => {
    assert.equal(colorIndex('ada'), colorIndex('ADA'));
    const slot = colorIndex('someone');
    assert.ok(slot >= 0 && slot < AVATAR_COLORS);
  });

  it('builds initials', () => {
    assert.equal(initials('ada'), 'A');
    assert.equal(initials('ada lovelace'), 'AL');
    assert.equal(initials('grace_brewster_hopper'), 'GH');
    assert.equal(initials('😀 smile'), '😀S');
    assert.equal(initials('   '), '?');
  });

  it('finds http and https links and leaves everything else as text', () => {
    assert.deepEqual(splitLinks('see https://example.com/a?b=1, ok'), [
      { type: 'text', value: 'see ' },
      { type: 'link', value: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { type: 'text', value: ', ok' },
    ]);
    assert.deepEqual(splitLinks('javascript:alert(1)'), [{ type: 'text', value: 'javascript:alert(1)' }]);
    assert.deepEqual(splitLinks(''), [{ type: 'text', value: '' }]);
    const parts = splitLinks('(http://a.test) and http://b.test.');
    assert.deepEqual(
      parts.filter((p) => p.type === 'link').map((p) => p.value),
      ['http://a.test', 'http://b.test'],
    );
  });

  it('treats a link that will not parse as text', () => {
    assert.deepEqual(splitLinks('http://[bad'), [{ type: 'text', value: 'http://[bad' }]);
  });

  it('labels days', () => {
    const now = new Date(2026, 5, 15, 12, 0).getTime();
    assert.equal(dayLabel(now - 60_000, now), 'Today');
    assert.equal(dayLabel(now - 24 * 3600_000, now), 'Yesterday');
    assert.match(dayLabel(now - 5 * 24 * 3600_000, now, 'en-US'), /Jun/);
    assert.match(formatTime(now, 'en-GB'), /12:00/);
  });

  it('groups consecutive messages from one person within five minutes', () => {
    const base = new Date(2026, 5, 15, 12, 0).getTime();
    const a = { nick: 'ada', createdAt: base };
    assert.equal(shouldGroup(undefined, a), false);
    assert.equal(shouldGroup(a, { nick: 'ada', createdAt: base + 60_000 }), true);
    assert.equal(shouldGroup(a, { nick: 'bob', createdAt: base + 60_000 }), false);
    assert.equal(shouldGroup(a, { nick: 'ada', createdAt: base + 6 * 60_000 }), false);
    assert.equal(isNewDay(undefined, a), true);
    assert.equal(isNewDay(a, { createdAt: base + 1000 }), false);
    assert.equal(isNewDay(a, { createdAt: base + 24 * 3600_000 }), true);
  });

  it('describes who is typing', () => {
    assert.equal(typingText([]), '');
    assert.equal(typingText(['ada']), 'ada is typing…');
    assert.equal(typingText(['ada', 'bob']), 'ada and bob are typing…');
    assert.equal(typingText(['ada', 'bob', 'cy']), 'ada, bob and cy are typing…');
    assert.equal(typingText(['a', 'b', 'c', 'd', 'e']), 'a, b and 3 others are typing…');
    assert.equal(typingText(new Map([['ada', 1]]).keys()), 'ada is typing…');
  });

  it('backs off exponentially with a cap', () => {
    const mid = () => 0.5;
    assert.equal(backoffDelay(0, mid), 500);
    assert.equal(backoffDelay(1, mid), 1000);
    assert.equal(backoffDelay(3, mid), 4000);
    assert.equal(backoffDelay(20, mid), 15000);
    assert.equal(backoffDelay(0, () => 0), 375);
    assert.equal(backoffDelay(0, () => 1), 625);
  });

  it('makes room slugs like the server', () => {
    assert.equal(toRoomSlug('  #Web Dev! '), 'web-dev');
    assert.equal(toRoomSlug('---'), '');
    assert.equal(toRoomSlug('x'.repeat(40)).length, 30);
  });
});
