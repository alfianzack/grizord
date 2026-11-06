import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Connection } from '@grid-agent/shared';

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId, onRestart }: { sessionId: string; onRestart?: (() => void) | null }) => (
    <div data-testid="terminal-pane">
      {sessionId}
      {/* A remote pane must never show a control that does nothing: onRestart
       * is either a working reconnect or explicitly null (no button at all) —
       * never the default bridge.pty.restart, which is inert for an adopted
       * shell. */}
      {onRestart && (
        <button type="button" onClick={onRestart}>{`reconnect ${sessionId}`}</button>
      )}
    </div>
  ),
}));

import { useConnections } from '@/lib/useConnections';
import { ConnectionsList } from '@/components/ConnectionsList';
import { ConnectionsPanes } from '@/components/ConnectionsPanes';

function Harness({ desktop = true, onShow = () => {}, onShowOpen }: {
  desktop?: boolean; onShow?: () => void; onShowOpen?: () => void;
}) {
  const c = useConnections(desktop, onShow);
  return <><ConnectionsList c={c} onShowOpen={onShowOpen} /><ConnectionsPanes c={c} /></>;
}

const saved: Connection = {
  id: 'c1', name: 'vps', username: 'root', host: '10.0.0.5', port: 22,
  hasPassword: true, hostKeyFp: null, createdAt: 0, updatedAt: 0,
};
const noPassword: Connection = { ...saved, id: 'c2', name: 'bare', hasPassword: false };

const pty = {
  kill: vi.fn(async () => {}),
  list: vi.fn(async (): Promise<Array<{
    sessionId: string; state: string; cwd: string; label: string;
    kind: 'local' | 'ssh'; isTerminal: boolean;
  }>> => []),
};

const ssh = {
  list: vi.fn(async (): Promise<Connection[]> => [saved]),
  create: vi.fn(async (): Promise<Connection> => saved),
  update: vi.fn(async (): Promise<Connection> => saved),
  remove: vi.fn(async () => {}),
  connect: vi.fn(async () => ({ terminalId: 'ssh:1', label: 'root@10.0.0.5:22' })),
};

beforeEach(() => {
  vi.clearAllMocks();
  ssh.list.mockResolvedValue([saved]);
  ssh.connect.mockResolvedValue({ terminalId: 'ssh:1', label: 'root@10.0.0.5:22' });
  pty.list.mockResolvedValue([]);
  (window as unknown as { gridAgent?: unknown }).gridAgent = { ssh, pty };
});

describe('Connections', () => {
  it('lists saved connections', async () => {
    render(<Harness />);
    expect(await screen.findByText('vps')).toBeTruthy();
    expect(screen.getByText('root@10.0.0.5:22')).toBeTruthy();
  });

  it('connects by id and nothing else, then shows the pane', async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));

    // The id is the whole payload: the host, the user and the secret stay in main.
    expect(ssh.connect).toHaveBeenCalledWith('c1', undefined);
    expect(await screen.findByTestId('terminal-pane')).toHaveTextContent('ssh:1');
  });

  it('re-adopts remote shells that are still open, so a reload cannot strand them', async () => {
    pty.list.mockResolvedValue([
      { sessionId: 'ssh:old', state: 'live', cwd: '', label: 'root@10.0.0.5:22', kind: 'ssh', isTerminal: true },
      { sessionId: 'term:1', state: 'live', cwd: 'C:/proj', label: 'C:/proj', kind: 'local', isTerminal: true },
    ]);
    render(<Harness />);

    // The remote one comes back; the local terminal belongs to another tab.
    expect(await screen.findByTestId('terminal-pane')).toHaveTextContent('ssh:old');
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(1);
  });

  it('keeps a pane opened during this mount when a stale pty.list() resolves after it', async () => {
    // The mount effect's pty.list() is a snapshot; it can resolve after a
    // connect made during the same mount already added its pane. A stale
    // snapshot that does not contain that pane must not erase it.
    let resolveList!: (shells: Array<{
      sessionId: string; state: string; cwd: string; label: string;
      kind: 'local' | 'ssh'; isTerminal: boolean;
    }>) => void;
    pty.list.mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));

    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));
    expect(await screen.findByTestId('terminal-pane')).toHaveTextContent('ssh:1');

    // The stale snapshot was taken before the connect above finished, so it
    // does not know about ssh:1.
    resolveList([]);
    await waitFor(() => expect(pty.list).toHaveBeenCalled());

    expect(screen.getByTestId('terminal-pane')).toHaveTextContent('ssh:1');
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(1);
  });

  it('shows a readable error when the connect fails, and opens no pane', async () => {
    ssh.connect.mockRejectedValue(new Error('authentication failed — check the username and password'));
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));

    expect(await screen.findByText(/authentication failed/i)).toBeTruthy();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('asks for a password when the connection has none saved, and passes it through', async () => {
    ssh.list.mockResolvedValue([noPassword]);
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to bare/i }));

    const field = await screen.findByLabelText(/password/i);
    await userEvent.type(field, 'typed-once');
    await userEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() => expect(ssh.connect).toHaveBeenCalledWith('c2', 'typed-once'));
  });

  it('creates a connection from the form', async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));

    await userEvent.type(screen.getByLabelText(/^name/i), 'prod');
    await userEvent.type(screen.getByLabelText(/username/i), 'deploy');
    await userEvent.type(screen.getByLabelText(/host/i), '192.168.1.9');
    await userEvent.type(screen.getByLabelText(/password/i), 's3cret');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(ssh.create).toHaveBeenCalledWith({
      name: 'prod', username: 'deploy', host: '192.168.1.9', port: 22, password: 's3cret',
    }));
  });

  it('refuses to save an invalid port and does not call the bridge', async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));

    await userEvent.type(screen.getByLabelText(/^name/i), 'prod');
    await userEvent.type(screen.getByLabelText(/username/i), 'deploy');
    await userEvent.type(screen.getByLabelText(/host/i), 'h');
    await userEvent.clear(screen.getByLabelText(/port/i));
    await userEvent.type(screen.getByLabelText(/port/i), '99999');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByText(/port must be between/i)).toBeTruthy();
    expect(ssh.create).not.toHaveBeenCalled();
  });

  it('guards create against a double-click, so only one connection is made', async () => {
    let release!: (c: Connection) => void;
    ssh.create.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));

    await userEvent.type(screen.getByLabelText(/^name/i), 'prod');
    await userEvent.type(screen.getByLabelText(/username/i), 'deploy');
    await userEvent.type(screen.getByLabelText(/host/i), '192.168.1.9');

    const save = screen.getByRole('button', { name: /^save$/i });
    await userEvent.click(save);
    expect(save).toBeDisabled();
    await userEvent.click(save);

    expect(ssh.create).toHaveBeenCalledTimes(1);
    release(saved);
  });

  it('closes the form and reports a failed refresh after a successful create', async () => {
    render(<Harness />);
    await screen.findByText('vps');

    // The create itself succeeds — only the follow-up refresh fails. The
    // write is what decided success, so the form still closes; a stale
    // `connections` list is harmless (the service enforces the password
    // invariant on its own), so the refresh failure is just surfaced as an
    // error rather than reopening anything.
    ssh.list.mockRejectedValueOnce(new Error('list unavailable'));

    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));
    await userEvent.type(screen.getByLabelText(/^name/i), 'prod');
    await userEvent.type(screen.getByLabelText(/username/i), 'deploy');
    await userEvent.type(screen.getByLabelText(/host/i), '192.168.1.9');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText(/list unavailable/i)).toBeTruthy();
    expect(screen.queryByRole('form', { name: /new connection/i })).toBeNull();
  });

  it('edits without resending the stored password', async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /edit vps/i }));
    await userEvent.clear(screen.getByLabelText(/^name/i));
    await userEvent.type(screen.getByLabelText(/^name/i), 'renamed');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(ssh.update).toHaveBeenCalledWith('c1', {
      name: 'renamed', username: 'root', host: '10.0.0.5', port: 22,
    }));
  });

  it('deletes after confirming', async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /delete vps/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(ssh.remove).toHaveBeenCalledWith('c1'));
  });

  it('shows a readable error when delete fails, and leaves the confirm dialog usable', async () => {
    // Once, not persistent: a lingering rejection here would silently break
    // every later test in this file that calls ssh.remove successfully.
    ssh.remove.mockRejectedValueOnce(new Error('server refused the delete'));
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /delete vps/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^delete$/i }));

    expect(await screen.findByText(/server refused the delete/i)).toBeTruthy();
    // The dialog is still there and its Cancel button still works — the
    // operator is not stranded by the failed call.
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByText(/delete the connection/i)).toBeNull();
  });

  it('closes the confirm dialog and reports a failed refresh after a successful delete', async () => {
    render(<Harness />);
    await screen.findByText('vps');

    // The removal itself succeeds — only the follow-up refresh fails. The
    // dialog should not stay captioned for a row that is already gone.
    ssh.list.mockRejectedValueOnce(new Error('list unavailable'));

    await userEvent.click(await screen.findByRole('button', { name: /delete vps/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^delete$/i }));

    expect(await screen.findByText(/list unavailable/i)).toBeTruthy();
    expect(screen.queryByText(/delete the connection/i)).toBeNull();
  });

  it('guards delete against a double-click, so only one remove call is made', async () => {
    let release!: () => void;
    ssh.remove.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /delete vps/i }));

    const del = await screen.findByRole('button', { name: /^delete$/i });
    await userEvent.click(del);
    expect(del).toBeDisabled();
    await userEvent.click(del);

    expect(ssh.remove).toHaveBeenCalledTimes(1);
    release();
  });

  it('reconnects a remote pane through its connection when its dead control is clicked', async () => {
    // PtyManager.restart is inert for an adopted (remote) shell — there is no
    // command to re-run — so the default restart button would be a control
    // that does nothing on the normal end of every remote session. The pane
    // must instead carry its connectionId and wire a real reconnect.
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));
    await screen.findByTestId('terminal-pane');

    ssh.connect.mockClear();
    pty.kill.mockClear();
    await userEvent.click(screen.getByRole('button', { name: /reconnect ssh:1/i }));

    expect(pty.kill).toHaveBeenCalledWith('ssh:1');
    expect(ssh.connect).toHaveBeenCalledWith('c1', undefined);
  });

  it('drops the reconnect control when a pane outlives the connection behind it', async () => {
    // The pane carries a connectionId, but the row behind it is gone. Trusting
    // that id blindly leaves a button that closes the pane and then silently
    // does nothing — worse than the inert control this whole feature replaced.
    // With nothing to reopen, the right answer is no button at all.
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));
    await screen.findByTestId('terminal-pane');
    expect(screen.getByRole('button', { name: /reconnect ssh:1/i })).toBeTruthy();

    ssh.list.mockResolvedValue([]);          // deleted out from under the open pane
    await userEvent.click(screen.getByRole('button', { name: /delete vps/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^delete$/i }));

    // The shell stays open and visible — only the way to redial it is gone.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /reconnect ssh:1/i })).toBeNull());
    expect(screen.getByTestId('terminal-pane')).toBeTruthy();
  });

  it('asks for the password again when reconnecting a connection that has none saved', async () => {
    // Dialling straight away would fail with "no password for X — edit the
    // connection to save one", which sends the operator to the wrong place:
    // this connection is meant to be asked every time.
    ssh.list.mockResolvedValue([noPassword]);
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to bare/i }));
    await userEvent.type(await screen.findByLabelText(/password/i), 'typed-once');
    await userEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await screen.findByTestId('terminal-pane');

    ssh.connect.mockClear();
    await userEvent.click(screen.getByRole('button', { name: /reconnect ssh:1/i }));

    expect(await screen.findByLabelText(/password/i)).toBeTruthy();
    expect(ssh.connect).not.toHaveBeenCalled();
  });

  it('reconnects a re-adopted remote pane by matching its label to a saved connection', async () => {
    // A pane recovered from pty.list() after a reload never went through this
    // component's own connect(), so it starts with no known connectionId. It
    // must still resolve one — from the saved connections list — rather than
    // showing a reconnect control that can never work.
    pty.list.mockResolvedValue([
      { sessionId: 'ssh:old', state: 'live', cwd: '', label: 'root@10.0.0.5:22', kind: 'ssh', isTerminal: true },
    ]);
    render(<Harness />);
    await screen.findByTestId('terminal-pane');

    await userEvent.click(await screen.findByRole('button', { name: /reconnect ssh:old/i }));

    expect(ssh.connect).toHaveBeenCalledWith('c1', undefined);
  });

  it('tells a browser user that connections need the desktop app', () => {
    render(<Harness desktop={false} />);
    expect(screen.getByText(/only available in the desktop app/i)).toBeTruthy();
  });

  it('right-click on a row offers edit and delete', async () => {
    render(<Harness />);
    const row = await screen.findByRole('button', { name: /connect to vps/i });
    fireEvent.contextMenu(row);

    const menu = await screen.findByRole('menu');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /^edit$/i }));
    expect(await screen.findByLabelText(/^name/i)).toBeTruthy();

    fireEvent.contextMenu(row);
    await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^delete$/i }));
    expect(await screen.findByText(/delete the connection/i)).toBeTruthy();
  });

  it('connecting calls onShow', async () => {
    const onShow = vi.fn();
    render(<Harness onShow={onShow} />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));
    await screen.findByTestId('terminal-pane');
    expect(onShow).toHaveBeenCalled();
  });

  it('calls onShow for a failed connect, so the error is visible', async () => {
    ssh.connect.mockRejectedValue(new Error('boom'));
    const onShow = vi.fn();
    render(<Harness onShow={onShow} />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));
    expect(await screen.findByText(/boom/i)).toBeTruthy();
    expect(onShow).toHaveBeenCalled();
  });

  it('calls onShow for new and password modes, but not for closing', async () => {
    ssh.list.mockResolvedValue([noPassword]);
    const onShow = vi.fn();
    render(<Harness onShow={onShow} />);
    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));
    expect(onShow).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(onShow).toHaveBeenCalledTimes(1);

    await userEvent.click(await screen.findByRole('button', { name: /connect to bare/i }));
    expect(onShow).toHaveBeenCalledTimes(2);
  });

  it('the Connections header shows the open shells, with their count, and dials nothing', async () => {
    const onShowOpen = vi.fn();
    render(<Harness onShowOpen={onShowOpen} />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));
    await screen.findByTestId('terminal-pane');
    ssh.connect.mockClear();

    await userEvent.click(screen.getByRole('button', { name: /show open connections \(1\)/i }));
    expect(onShowOpen).toHaveBeenCalledTimes(1);
    expect(ssh.connect).not.toHaveBeenCalled();
  });
});
