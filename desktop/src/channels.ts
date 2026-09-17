/** Fixed IPC channel names, used only by main and preload. */
export const CHANNELS = {
  // terminals
  ptyCreate: 'rowan:pty:create',
  ptyWrite: 'rowan:pty:write',
  ptyResize: 'rowan:pty:resize',
  ptyKill: 'rowan:pty:kill',
  ptyRestart: 'rowan:pty:restart',
  ptyEnded: 'rowan:pty:ended',
  ptyList: 'rowan:pty:list',
  ptyCreateTerminal: 'rowan:pty:createTerminal',
  ptySubscribe: 'rowan:pty:subscribe',
  ptyData: 'rowan:pty:data',
  ptyExit: 'rowan:pty:exit',
  // data — replaces the HTTP API inside the desktop app
  call: 'rowan:data:call',
  subSummaries: 'rowan:data:subSummaries',
  subSession: 'rowan:data:subSession',
  summary: 'rowan:data:summary',
  sessionEvent: 'rowan:data:sessionEvent',
  // keyboard
  shortcut: 'rowan:app:shortcut',
  // app
  pickFolder: 'rowan:app:pickFolder',
  openInOS: 'rowan:app:openInOS',
} as const;

/** Every data operation the renderer may invoke. A closed set, by design. */
export type DataOp =
  | 'listAgents' | 'createAgent' | 'updateAgent' | 'deleteAgent'
  | 'listSessions' | 'getSession' | 'startSession'
  | 'say' | 'stop' | 'decidePermission' | 'answerQuestion'
  | 'eventsAfter';
