import { describe, it, expect, afterEach } from 'vitest';
import { getBridge } from '@/lib/bridge';

/**
 * ipcRenderer.invoke rejects with Electron's own framing —
 * "Error invoking remote method '<channel>': Error: <message>" — wrapped
 * around whatever message main actually threw. The ssh channels are not part
 * of the DataOp envelope (see channels.ts), so nothing else strips this, and
 * ConnectionsPanes renders the rejection message verbatim. The operator must see
 * the message the code wrote, not the plumbing in front of it.
 */
describe('getBridge', () => {
  afterEach(() => {
    delete (window as { gridAgent?: unknown }).gridAgent;
  });

  it('returns null when there is no bridge', () => {
    expect(getBridge()).toBeNull();
  });

  it('strips Electron\'s "Error invoking remote method" framing from every ssh call', async () => {
    const written = 'host key for 10.0.0.5 has changed — refusing to connect';
    const framed = () => Promise.reject(
      new Error(`Error invoking remote method 'grid-agent:ssh:connect': Error: ${written}`),
    );
    (window as unknown as { gridAgent?: unknown }).gridAgent = {
      pty: {}, data: {}, app: {},
      ssh: {
        list: framed, create: framed, update: framed, remove: framed, connect: framed,
      },
    };

    const bridge = getBridge();
    await expect(bridge!.ssh!.connect('c1')).rejects.toThrow(written);
    // Exactly the message the code wrote — no leftover framing either side.
    await bridge!.ssh!.connect('c1').catch((e: unknown) => {
      expect((e as Error).message).toBe(written);
    });
  });

  it('leaves a message with no Electron framing alone', async () => {
    const plain = () => Promise.reject(new Error('authentication failed'));
    (window as unknown as { gridAgent?: unknown }).gridAgent = {
      pty: {}, data: {}, app: {},
      ssh: { list: plain, create: plain, update: plain, remove: plain, connect: plain },
    };

    await expect(getBridge()!.ssh!.list()).rejects.toThrow('authentication failed');
  });

  it('strips the framing from every projects call too', async () => {
    const written = 'Claude was not found on PATH';
    const framed = () => Promise.reject(
      new Error(`Error invoking remote method 'grid-agent:chat:start': Error: ${written}`),
    );
    (window as unknown as { gridAgent?: unknown }).gridAgent = {
      pty: {}, data: {}, app: {},
      projects: {
        list: framed, open: framed, adopt: framed, remove: framed,
        agents: framed, startChat: framed, createTerminal: framed,
      },
    };

    const projects = getBridge()!.projects!;
    await projects.startChat('p1', 'claude').catch((e: unknown) => {
      expect((e as Error).message).toBe(written);
    });
    await expect(projects.createTerminal('p1')).rejects.toThrow(written);
  });

  it('does not touch pty or data, and tolerates a bridge with no ssh at all', () => {
    (window as unknown as { gridAgent?: unknown }).gridAgent = { pty: {}, data: {}, app: {} };
    expect(getBridge()!.ssh).toBeUndefined();
  });
});
