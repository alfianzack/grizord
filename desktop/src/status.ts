/**
 * Maps a backend error message onto the HTTP status the UI already branches on,
 * so the IPC transport behaves exactly like the HTTP one it replaces.
 *
 * This lives apart from main.ts so it can be tested: main imports electron, which
 * cannot be loaded in a plain vitest process.
 */
export function statusFor(message: string): number {
  const m = message.toLowerCase();
  if (m === 'not found') return 404;
  if (
    m.includes('already ended') ||
    m.includes('is parked on this session') ||
    m.includes('cannot be deleted') ||
    m.includes('still running')
  ) return 409;
  if (m.includes('is required') || m.includes('must be')) return 400;
  return 500;
}
