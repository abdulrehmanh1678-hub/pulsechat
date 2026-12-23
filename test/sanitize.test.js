import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  codePointLength,
  nickKey,
  sanitizeMessage,
  sanitizeNick,
  sanitizeRoom,
} from '../src/sanitize.js';

describe('sanitizeMessage', () => {
  it('trims and keeps ordinary text', () => {
    assert.deepEqual(sanitizeMessage('  hello world  '), { ok: true, value: 'hello world' });
  });

  it('keeps HTML as plain text (rendering escapes it, not the server)', () => {
    assert.equal(sanitizeMessage('<script>alert(1)</script>').value, '<script>alert(1)</script>');
  });

  it('removes control characters but keeps line breaks', () => {
    assert.equal(sanitizeMessage('a\u0000b\u0007c\nd').value, 'abc\nd');
  });

  it('normalises Windows line endings and tabs', () => {
    assert.equal(sanitizeMessage('a\r\nb\tc').value, 'a\nb  c');
  });

  it('collapses long runs of blank lines', () => {
    assert.equal(sanitizeMessage('a\n\n\n\n\nb').value, 'a\n\nb');
  });

  it('strips bidi overrides and zero-width characters', () => {
    assert.equal(sanitizeMessage('safe\u202Etxt.exe\u200B').value, 'safetxt.exe');
  });

  it('rejects empty and whitespace-only messages', () => {
    assert.equal(sanitizeMessage('').ok, false);
    assert.equal(sanitizeMessage('  \n\t ').ok, false);
    assert.equal(sanitizeMessage('\u200B\u200B').ok, false);
  });

  it('rejects non-strings', () => {
    for (const value of [null, undefined, 42, {}, ['x']]) {
      assert.equal(sanitizeMessage(value).ok, false);
    }
  });

  it('enforces the length limit in code points', () => {
    assert.equal(sanitizeMessage('x'.repeat(10), { maxLength: 10 }).ok, true);
    assert.equal(sanitizeMessage('x'.repeat(11), { maxLength: 10 }).ok, false);
    assert.equal(sanitizeMessage('😀'.repeat(10), { maxLength: 10 }).ok, true);
  });
});

describe('sanitizeNick', () => {
  it('accepts letters, numbers, spaces and _ - .', () => {
    assert.equal(sanitizeNick('ada_l-ove.1').value, 'ada_l-ove.1');
    assert.equal(sanitizeNick('Ana María').value, 'Ana María');
    assert.equal(sanitizeNick('محمد').value, 'محمد');
  });

  it('collapses inner whitespace and trims', () => {
    assert.equal(sanitizeNick('  ada    lovelace ').value, 'ada lovelace');
  });

  it('rejects names that are too short or too long', () => {
    assert.equal(sanitizeNick('a').ok, false);
    assert.equal(sanitizeNick('a'.repeat(25)).ok, false);
    assert.equal(sanitizeNick('a'.repeat(24)).ok, true);
  });

  it('rejects symbols and markup', () => {
    assert.equal(sanitizeNick('<img src=x>').ok, false);
    assert.equal(sanitizeNick('ada@home').ok, false);
  });

  it('rejects reserved names in any case', () => {
    assert.equal(sanitizeNick('System').ok, false);
    assert.equal(sanitizeNick('ADMIN').ok, false);
  });

  it('removes invisible characters used for look-alike names', () => {
    assert.equal(sanitizeNick('ad\u200Ba').value, 'ada');
  });

  it('rejects non-strings', () => {
    assert.equal(sanitizeNick(undefined).ok, false);
  });
});

describe('sanitizeRoom', () => {
  it('turns input into a lowercase slug', () => {
    assert.equal(sanitizeRoom('  Web Dev ').value, 'web-dev');
    assert.equal(sanitizeRoom('#General').value, 'general');
    assert.equal(sanitizeRoom('a__b--c').value, 'a-b-c');
  });

  it('rejects invalid characters, empty names and long names', () => {
    assert.equal(sanitizeRoom('café').ok, false);
    assert.equal(sanitizeRoom('../etc').ok, false);
    assert.equal(sanitizeRoom('---').ok, false);
    assert.equal(sanitizeRoom('').ok, false);
    assert.equal(sanitizeRoom('a'.repeat(31)).ok, false);
    assert.equal(sanitizeRoom(5).ok, false);
  });
});

describe('helpers', () => {
  it('counts code points, not UTF-16 units', () => {
    assert.equal(codePointLength('😀a'), 2);
  });

  it('nickKey ignores case', () => {
    assert.equal(nickKey('Ada'), nickKey('aDA'));
  });
});
