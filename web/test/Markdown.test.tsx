import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Markdown } from '@/components/Markdown';

afterEach(() => { delete (window as { gridAgent?: unknown }).gridAgent; });

describe('Markdown', () => {
  it('renders a heading', () => {
    render(<Markdown text={'# Title'} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Title' })).toBeInTheDocument();
  });

  it('renders a GFM table', () => {
    render(<Markdown text={'| a | b |\n|---|---|\n| 1 | 2 |'} />);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '2' })).toBeInTheDocument();
  });

  it('gives a fenced code block a Copy button that copies the code', async () => {
    const writeClipboard = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { gridAgent?: unknown }).gridAgent = { pty: {}, data: {}, app: { writeClipboard } };
    render(<Markdown text={'```ts\nconst x = 1;\n```'} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })); });
    expect(writeClipboard).toHaveBeenCalledWith('const x = 1;');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('shows raw HTML as text and never renders a script element', () => {
    const { container } = render(<Markdown text={'<script>alert(1)</script> hi'} />);
    expect(container.querySelector('script')).toBeNull();
  });

  it('never loads an image: shows its alt text instead', () => {
    const { container } = render(<Markdown text={'![secret chart](https://evil.example/?d=abc)'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/secret chart/)).toBeInTheDocument();
  });

  it('does not make links clickable', () => {
    const { container } = render(<Markdown text={'[click](javascript:alert(1)) and [site](https://example.com)'} />);
    expect(container.querySelector('a')).toBeNull();
    expect(screen.getByText('click')).toBeInTheDocument();
    expect(screen.getByText('site').getAttribute('title')).toBe('https://example.com');
  });
});
