import { describe, it, expect } from 'vitest';
import { findOnPath, listChatAgents, chatAgentProgram, chatAgentReadyMarker } from '../src/chat-agents.ts';

describe('chat agents', () => {
  it('finds claude.cmd through PATHEXT on Windows', () => {
    const exists = (p: string) => p.toLowerCase() === 'c:\\npm\\claude.cmd';
    const found = findOnPath(
      'claude',
      { Path: 'C:\\a;C:\\npm', PATHEXT: '.EXE;.CMD' },
      'win32',
      exists,
    );
    expect(found?.toLowerCase()).toBe('c:\\npm\\claude.cmd');
  });

  it('finds a bare program on POSIX', () => {
    const found = findOnPath(
      'claude',
      { PATH: '/usr/bin:/home/u/.local/bin' },
      'linux',
      (p) => p === '/home/u/.local/bin/claude',
    );
    expect(found).toBe('/home/u/.local/bin/claude');
  });

  it('returns null when nothing matches', () => {
    expect(findOnPath('claude', { PATH: '/usr/bin' }, 'linux', () => false)).toBeNull();
  });

  it('lists claude as not installed when it is not on PATH', () => {
    expect(listChatAgents({ PATH: '/usr/bin' }, 'linux', () => false)).toEqual([
      { id: 'claude', label: 'Claude', installed: false },
    ]);
  });

  it('maps only known ids to a program', () => {
    expect(chatAgentProgram('claude')).toBe('claude');
    expect(chatAgentProgram('rm -rf /')).toBeNull();
  });

  it('gives claude a ready marker that matches its input hint', () => {
    expect(chatAgentReadyMarker('claude')!.test('?forshortcuts')).toBe(true);
    expect(chatAgentReadyMarker('nope')).toBeNull();
  });
});
