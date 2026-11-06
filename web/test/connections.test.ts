import { describe, it, expect } from 'vitest';
import type { Connection } from '@grid-agent/shared';
import {
  emptyDraft, draftFrom, validateDraft, toInput,
} from '@/lib/connections';

const good = { name: 'vps', username: 'root', host: '10.0.0.5', port: '22', password: 'hunter2' };

describe('emptyDraft', () => {
  it('defaults the port to 22 so the common case needs no typing', () => {
    expect(emptyDraft().port).toBe('22');
  });
});

describe('draftFrom', () => {
  it('fills the form from a saved connection', () => {
    const c: Connection = {
      id: 'x', name: 'vps', username: 'root', host: 'h', port: 2222,
      hasPassword: true, hostKeyFp: null, createdAt: 0, updatedAt: 0,
    };
    expect(draftFrom(c)).toEqual({
      name: 'vps', username: 'root', host: 'h', port: '2222', password: '',
    });
  });

  it('never carries a password into the form, even for a connection that has one', () => {
    const c: Connection = {
      id: 'x', name: 'vps', username: 'root', host: 'h', port: 22,
      hasPassword: true, hostKeyFp: null, createdAt: 0, updatedAt: 0,
    };
    // The renderer is never told the password; an empty field is the only truth
    // it can show, and an empty field on edit means "keep what is stored".
    expect(draftFrom(c).password).toBe('');
  });
});

describe('validateDraft', () => {
  it('accepts a complete draft', () => {
    expect(validateDraft(good)).toBeNull();
  });

  it.each([
    ['name', { ...good, name: '  ' }, /name/i],
    ['username', { ...good, username: '' }, /username/i],
    ['host', { ...good, host: '' }, /host/i],
  ])('rejects a missing %s', (_field, draft, expected) => {
    expect(validateDraft(draft)).toMatch(expected);
  });

  it.each(['0', '65536', '-1', 'abc', '22.5', ''])('rejects the port %s', (port) => {
    expect(validateDraft({ ...good, port })).toMatch(/port/i);
  });

  it.each(['1', '22', '2222', '65535'])('accepts the port %s', (port) => {
    expect(validateDraft({ ...good, port })).toBeNull();
  });
});

describe('toInput', () => {
  it('trims and converts the port to a number', () => {
    expect(toInput({ ...good, name: ' vps ', host: ' h ' }, false)).toEqual({
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'hunter2',
    });
  });

  it('omits the password on edit when the field is blank, so the stored one is kept', () => {
    const input = toInput({ ...good, password: '' }, true);
    expect('password' in input).toBe(false);
  });

  it('sends an empty password on create when the field is blank', () => {
    // On create there is nothing to keep, so an absent password simply means none.
    const input = toInput({ ...good, password: '' }, false);
    expect(input.password).toBeUndefined();
  });

  it('sends a typed password on edit, replacing the stored one', () => {
    expect(toInput({ ...good, password: 'new-one' }, true).password).toBe('new-one');
  });

  it('never trims the password — unlike name, username, host and port, leading or trailing spaces are part of it', () => {
    // A future "trim every field uniformly" tidy-up would silently start
    // rejecting passwords with meaningful surrounding whitespace, and the
    // symptom would be "authentication failed" — nobody debugs that as a
    // client-side bug.
    expect(toInput({ ...good, password: ' hunter2 ' }, false).password).toBe(' hunter2 ');
  });
});
