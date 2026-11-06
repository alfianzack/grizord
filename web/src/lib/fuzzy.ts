/**
 * Quick Open's matcher: the query's characters must appear in the path in
 * order. Among matches, prefer characters that land in the file name and that
 * run together, then shorter paths — close enough to VS Code's feel without
 * its full scorer.
 */

function score(path: string, query: string): number | null {
  const p = path.toLowerCase();
  const nameStart = p.lastIndexOf('/') + 1;
  let total = 0;
  let from = 0;
  let prev = -2;
  for (const ch of query.toLowerCase()) {
    const at = p.indexOf(ch, from);
    if (at === -1) return null;
    total += 1;
    if (at === prev + 1) total += 3;
    if (at >= nameStart) total += 2;
    prev = at;
    from = at + 1;
  }
  return total;
}

export function fuzzyFilter(paths: string[], query: string, limit = 50): string[] {
  const q = query.replace(/\s+/g, '');
  if (!q) return paths.slice(0, limit);
  const ranked: Array<{ path: string; s: number }> = [];
  for (const path of paths) {
    const s = score(path, q);
    if (s !== null) ranked.push({ path, s });
  }
  ranked.sort((a, b) => b.s - a.s || a.path.length - b.path.length);
  return ranked.slice(0, limit).map((r) => r.path);
}
