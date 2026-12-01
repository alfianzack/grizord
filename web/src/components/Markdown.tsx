'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { getBridge } from '@/lib/bridge';

/** The text inside a rendered code block, for its Copy button. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return '';
}

async function copyText(text: string): Promise<void> {
  const bridge = getBridge();
  if (bridge?.app.writeClipboard) return bridge.app.writeClipboard(text);
  await navigator.clipboard?.writeText(text);
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    await copyText(textOf(children).replace(/\n$/, ''));
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="group relative my-2">
      <button
        type="button"
        onClick={() => void copy()}
        className="absolute right-2 top-2 rounded border border-[var(--color-border)] bg-[var(--color-panel)] px-2 py-0.5 text-[11px] text-[var(--color-muted)] opacity-0 transition hover:text-[var(--color-text)] focus:opacity-100 group-hover:opacity-100"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre className="md-code overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-sidebar)] p-3 font-mono text-[12.5px] leading-relaxed">
        {children}
      </pre>
    </div>
  );
}

const components: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children }) => (className
    ? <code className={className}>{children}</code>
    : <code className="rounded bg-[var(--color-sidebar)] px-1 py-0.5 font-mono text-[0.9em]">{children}</code>),
  // Links are not followed: the window never navigates away from the app, and
  // main's openInOS opens folders, not URLs. The address shows on hover.
  a: ({ href, children }) => (
    <span title={href} className="underline decoration-[var(--color-muted)] underline-offset-2">{children}</span>
  ),
  // Images are never fetched: a reply could carry a URL built to send data
  // somewhere the moment it renders. The alt text stands in, the URL on hover.
  img: ({ alt, src }) => (
    <span title={typeof src === 'string' ? src : undefined} className="text-[var(--color-muted)]">
      [image{alt ? `: ${alt}` : ''}]
    </span>
  ),
  h1: ({ children }) => <h1 className="mb-2 mt-4 text-xl font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="mb-2 mt-4 text-lg font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-1 mt-3 font-semibold">{children}</h3>,
  p: ({ children }) => <p className="my-2 leading-relaxed">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-[var(--color-border)] pl-3 text-[var(--color-muted)]">{children}</blockquote>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto"><table className="border-collapse text-sm">{children}</table></div>
  ),
  th: ({ children }) => <th className="border border-[var(--color-border)] px-2 py-1 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="border border-[var(--color-border)] px-2 py-1">{children}</td>,
};

/**
 * Claude's replies as markdown. Raw HTML in the text is shown as text, never
 * rendered (react-markdown's default, and no rehype-raw here).
 */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="md text-sm text-[var(--color-text)]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
