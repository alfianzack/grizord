/** Fixed IPC channel names, used only by main and preload. */
export const CHANNELS = {
  // terminals
  ptyCreate: 'grizord:pty:create',
  ptyWrite: 'grizord:pty:write',
  ptyResize: 'grizord:pty:resize',
  ptyKill: 'grizord:pty:kill',
  ptyRestart: 'grizord:pty:restart',
  ptyEnded: 'grizord:pty:ended',
  ptyList: 'grizord:pty:list',
  ptyCreateTerminal: 'grizord:pty:createTerminal',
  ptySubscribe: 'grizord:pty:subscribe',
  ptyAck: 'grizord:pty:ack',
  ptyData: 'grizord:pty:data',
  ptyExit: 'grizord:pty:exit',
  // data — replaces the HTTP API inside the desktop app
  call: 'grizord:data:call',
  subSummaries: 'grizord:data:subSummaries',
  subSession: 'grizord:data:subSession',
  summary: 'grizord:data:summary',
  sessionEvent: 'grizord:data:sessionEvent',
  // keyboard
  shortcut: 'grizord:app:shortcut',
  // app
  pickFolder: 'grizord:app:pickFolder',
  readClipboard: 'grizord:app:readClipboard',
  writeClipboard: 'grizord:app:writeClipboard',
  openInOS: 'grizord:app:openInOS',
  // ssh connections — desktop only, deliberately NOT part of DataOp, which is
  // shared with the HTTP transport the browser build uses.
  sshList: 'grizord:ssh:list',
  sshCreate: 'grizord:ssh:create',
  sshUpdate: 'grizord:ssh:update',
  sshDelete: 'grizord:ssh:delete',
  sshConnect: 'grizord:ssh:connect',
} as const;

/** Every data operation the renderer may invoke. A closed set, by design. */
export type DataOp =
  | 'listAgents' | 'createAgent' | 'updateAgent' | 'deleteAgent'
  | 'listSessions' | 'getSession' | 'startSession'
  | 'say' | 'stop' | 'decidePermission' | 'answerQuestion'
  | 'eventsAfter';
