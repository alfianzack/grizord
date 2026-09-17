/** Fixed IPC channel names, shared by main and preload. */
export const CHANNELS = {
  ptyCreate: 'rowan:pty:create',
  ptyWrite: 'rowan:pty:write',
  ptyResize: 'rowan:pty:resize',
  ptyKill: 'rowan:pty:kill',
  ptyRestart: 'rowan:pty:restart',
  ptyEnded: 'rowan:pty:ended',
  ptyList: 'rowan:pty:list',
  ptySubscribe: 'rowan:pty:subscribe',
  ptyData: 'rowan:pty:data',
  ptyExit: 'rowan:pty:exit',
  pickFolder: 'rowan:app:pickFolder',
  openInOS: 'rowan:app:openInOS',
} as const;
