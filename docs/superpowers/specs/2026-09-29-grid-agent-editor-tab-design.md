# Grid Agent — Editor tab

A VS Code-like text editor as a tab kind, next to Terminal and Connection.
Desktop only.

## Intent

A general editor for local files — open a folder, browse it, edit and save
files — without leaving Grid Agent for VS Code. Not tied to agent sessions.

Decided with the operator (2026-09-29):

- **General local editor**, not a session-review tool and not remote/SSH.
- **Mid-level features**: explorer tree, open files as sub-tabs, dirty marker,
  Ctrl+S, create / rename / delete from the explorer, Ctrl+F (Monaco's own),
  Quick Open (Ctrl+P). No workspace search, split view or IntelliSense.
- **One folder per Editor tab**, picked in a dialog when the tab is created.
  `+` becomes a small menu: Terminal / Editor. Several Editor tabs may be open.
- **No file watcher.** Save checks the file's mtime against the one it was
  opened with and asks before overwriting a file changed on disk. The explorer
  has a manual refresh.
- **Monaco**, bundled locally — the UI is a static export served over
  `app://`, so nothing may come from a CDN.

## Main process — `desktop/src/fs-service.ts`

The renderer never names an absolute path. It names a **root id** and a path
relative to that root; main resolves and checks it.

- `editor_root(id, path, created_at)` in `grid-agent.db`, created by
  `desktop/src/db/editor-roots.ts`. Picking the same folder twice reuses its row.
  A tab stores only `rootId`, so a restart reconnects to the same folder.
- Every relative path is resolved against the root and refused if it escapes —
  by `..`, an absolute path, or a symlink (checked with `realpath`).
- Operations: `openFolder` (dialog → root), `root` (id → path, exists),
  `list(dir)`, `read(file)` → `{ content, mtimeMs, eol }`,
  `write(file, content, expectedMtimeMs | null, force)` → `{ mtimeMs }` or
  `{ conflict: true }`, `createFile`, `createDir`, `rename`, `delete`
  (to the Recycle Bin via `shell.trashItem`), `listAll` for Quick Open —
  skipping `.git`, `node_modules`, `dist`, `.next`, `out`, capped at 20 000 files.
- UTF-8 only. Files over 5 MB or containing a NUL byte are refused with a
  message and an "open in the OS" button. The file's EOL is kept on save.

These are their own IPC channels (`grid-agent:editor:*`), not `DataOp` — like SSH,
they have no HTTP counterpart.

## Renderer

- `tabs.ts`: new `TabKind` `'editor'`; a tab carries `editorRootId`. Stored
  layouts without it still load.
- `TabBar`: `+` opens a menu (Terminal, and Editor when the bridge has it).
- `EditorTab`: explorer on the left (lazy-loaded tree, refresh, new file,
  new folder, rename, delete), open-file strip on top (● for dirty, ✕ closes and
  confirms when dirty), Monaco below. Ctrl+S saves; Ctrl+P opens Quick Open.
- `editor-files.ts`: pure state for the open files (open, activate, close,
  edit, saved) — the part worth unit-testing.
- `MonacoView`: the only file that touches Monaco, imported dynamically on the
  client so the static export never evaluates it. One model per open file;
  switching files swaps models and keeps each one's view state. TypeScript
  semantic diagnostics are off — there is no project context, so they would be
  noise.
- Inactive Editor tabs stay mounted (hidden), like terminal tabs, so unsaved
  edits survive a tab switch. Closing a tab with dirty files asks first; so does
  closing the window — the renderer reports the unsaved count and main asks in
  its own dialog (`unsaved-guard.ts`), since `beforeunload` in Electron cancels
  a close silently.

## Testing

- `fs-service` against a temp directory: escape attempts (`..`, absolute,
  symlink), conflict on write, binary / oversize refusal, EOL, listAll skips.
- `editor-roots` against an in-memory database.
- `tabs` and `editor-files` as pure functions.
- `EditorTab` with Monaco mocked and a fake bridge.
