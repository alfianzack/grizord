import type { EditorSearchOptions } from './types';

/**
 * Search-and-replace rules shared by main (which does the replacing) and the
 * renderer (which previews it), so the preview never promises something the
 * replace will not do. They follow VS Code's search panel.
 */

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The query as a global regex. Throws on an invalid regex, with its message. */
export function searchRegex(query: string, opts: EditorSearchOptions = {}): RegExp {
  let source = opts.regex ? query : escapeRegex(query);
  if (opts.wholeWord) source = `\\b(?:${source})\\b`;
  return new RegExp(source, opts.matchCase ? 'g' : 'gi');
}

/**
 * The replacement text for one regex match, VS Code style: `$&` / `$0` is the
 * whole match, `$1`…`$99` a group, `$<name>` a named group, `$$` a dollar, and
 * `\n`, `\t`, `\\` the escapes. A group that does not exist stays as typed.
 */
export function expandReplacement(replace: string, m: RegExpExecArray): string {
  return replace.replace(/\$\$|\$&|\$(\d{1,2})|\$<([^>]*)>|\\([nt\\])/g, (tok, num?: string, name?: string, esc?: string) => {
    if (tok === '$$') return '$';
    if (tok === '$&') return m[0];
    if (esc !== undefined) return esc === 'n' ? '\n' : esc === 't' ? '\t' : '\\';
    if (num !== undefined) {
      const i = Number(num);
      if (i === 0) return m[0];
      if (i < m.length) return m[i] ?? '';
      // `$12` with only one group: VS Code reads it as `$1` followed by `2`.
      if (num.length === 2 && Number(num[0]) < m.length) return (m[Number(num[0])] ?? '') + num[1];
      return tok;
    }
    if (name !== undefined) return m.groups && name in m.groups ? (m.groups[name] ?? '') : tok;
    return tok;
  });
}

/** Preserve Case: the replacement takes the shape of the text it replaces. */
export function withCaseOf(matched: string, replacement: string): string {
  if (!/[a-zA-Z]/.test(matched)) return replacement;
  if (matched === matched.toUpperCase()) return replacement.toUpperCase();
  if (matched === matched.toLowerCase()) return replacement.toLowerCase();
  const first = matched[0];
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/** What one match becomes. Without regex mode the replacement is literal text. */
export function replacementFor(
  m: RegExpExecArray, replace: string, regex: boolean, preserveCase: boolean,
): string {
  const text = regex ? expandReplacement(replace, m) : replace;
  return preserveCase ? withCaseOf(m[0], text) : text;
}
