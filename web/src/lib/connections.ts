'use client';

import type { Connection, ConnectionInput } from '@grid-agent/shared';

/**
 * The connection form's state, and the rules for turning it into an input.
 *
 * The port is a string here because that is what an input element holds; the
 * conversion and its validation live together so neither can drift.
 */

export interface ConnectionDraft {
  name: string;
  username: string;
  host: string;
  port: string;
  password: string;
}

export function emptyDraft(): ConnectionDraft {
  return { name: '', username: '', host: '', port: '22', password: '' };
}

/**
 * The password is always blank: main never sends it, and on edit a blank field
 * is what "keep the saved password" looks like.
 */
export function draftFrom(c: Connection): ConnectionDraft {
  return {
    name: c.name,
    username: c.username,
    host: c.host,
    port: String(c.port),
    password: '',
  };
}

export function validateDraft(d: ConnectionDraft): string | null {
  if (!d.name.trim()) return 'Give the connection a name.';
  if (!d.username.trim()) return 'A username is required.';
  if (!d.host.trim()) return 'A host or IP address is required.';
  if (!/^\d+$/.test(d.port.trim())) return 'The port must be a whole number.';
  const port = Number(d.port);
  if (port < 1 || port > 65535) return 'The port must be between 1 and 65535.';
  return null;
}

/**
 * `isEdit` decides what a blank password means: on edit it means "leave the
 * stored one alone", so the field is omitted entirely.
 */
export function toInput(d: ConnectionDraft, isEdit: boolean): ConnectionInput {
  const base = {
    name: d.name.trim(),
    username: d.username.trim(),
    host: d.host.trim(),
    port: Number(d.port.trim()),
  };
  if (!d.password) return isEdit ? base : { ...base, password: undefined };
  return { ...base, password: d.password };
}
