/** Fixed IPC channel names, used only by main and preload. */
export const CHANNELS = {
  // terminals
  ptyCreate: 'grid-agent:pty:create',
  ptyWrite: 'grid-agent:pty:write',
  ptyResize: 'grid-agent:pty:resize',
  ptyKill: 'grid-agent:pty:kill',
  ptyRestart: 'grid-agent:pty:restart',
  ptyEnded: 'grid-agent:pty:ended',
  ptyList: 'grid-agent:pty:list',
  ptyCreateTerminal: 'grid-agent:pty:createTerminal',
  ptySubscribe: 'grid-agent:pty:subscribe',
  ptyUnsubscribe: 'grid-agent:pty:unsubscribe',
  ptyAck: 'grid-agent:pty:ack',
  ptyData: 'grid-agent:pty:data',
  ptyExit: 'grid-agent:pty:exit',
  // data — replaces the HTTP API inside the desktop app
  call: 'grid-agent:data:call',
  subSummaries: 'grid-agent:data:subSummaries',
  subSession: 'grid-agent:data:subSession',
  summary: 'grid-agent:data:summary',
  sessionEvent: 'grid-agent:data:sessionEvent',
  // keyboard
  shortcut: 'grid-agent:app:shortcut',
  // app
  pickFolder: 'grid-agent:app:pickFolder',
  readClipboard: 'grid-agent:app:readClipboard',
  writeClipboard: 'grid-agent:app:writeClipboard',
  openInOS: 'grid-agent:app:openInOS',
  // ssh connections — desktop only, deliberately NOT part of DataOp, which is
  // shared with the HTTP transport the browser build uses.
  sshList: 'grid-agent:ssh:list',
  sshCreate: 'grid-agent:ssh:create',
  sshUpdate: 'grid-agent:ssh:update',
  sshDelete: 'grid-agent:ssh:delete',
  sshConnect: 'grid-agent:ssh:connect',
  // editor — desktop only, for the same reason as ssh. Every call after
  // openFolder names a root id and a path relative to it, never an absolute path.
  editorOpenFolder: 'grid-agent:editor:openFolder',
  editorRoot: 'grid-agent:editor:root',
  editorList: 'grid-agent:editor:list',
  editorListAll: 'grid-agent:editor:listAll',
  editorSearch: 'grid-agent:editor:search',
  /** main → renderer: files with hits, while a search is still running. */
  editorSearchProgress: 'grid-agent:editor:searchProgress',
  editorReplace: 'grid-agent:editor:replace',
  editorStat: 'grid-agent:editor:stat',
  editorRead: 'grid-agent:editor:read',
  editorWrite: 'grid-agent:editor:write',
  editorCreateFile: 'grid-agent:editor:createFile',
  editorCreateDir: 'grid-agent:editor:createDir',
  editorRename: 'grid-agent:editor:rename',
  editorDelete: 'grid-agent:editor:delete',
  editorOpenInOS: 'grid-agent:editor:openInOS',
  editorUnsaved: 'grid-agent:editor:unsaved',
  // projects and chats — desktop only. Every call names a project or agent id;
  // main resolves the folder and the program, never the renderer.
  projectsList: 'grid-agent:project:list',
  projectsOpen: 'grid-agent:project:open',
  projectsAdopt: 'grid-agent:project:adopt',
  projectsRemove: 'grid-agent:project:remove',
  chatAgentsList: 'grid-agent:chat:agents',
  chatStart: 'grid-agent:chat:start',
  chatDeliver: 'grid-agent:chat:deliver',
  chatPaste: 'grid-agent:chat:paste',
  ptyCreateProjectTerminal: 'grid-agent:pty:createProjectTerminal',
} as const;

/** Every data operation the renderer may invoke. A closed set, by design. */
export type DataOp =
  | 'listAgents' | 'createAgent' | 'updateAgent' | 'deleteAgent'
  | 'listSessions' | 'getSession' | 'startSession'
  | 'say' | 'stop' | 'decidePermission' | 'answerQuestion'
  | 'eventsAfter'
  // chat view: project ids, never paths; main resolves the folder.
  | 'startChatSession' | 'chatHistory' | 'listEarlierChats' | 'earlierHistory' | 'interrupt';
