import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SettingsMenu } from '@/components/SettingsMenu';

beforeEach(() => { localStorage.clear(); });

describe('SettingsMenu', () => {
  it('opens on click', () => {
    render(<SettingsMenu onOpenAgents={() => {}} />);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByLabelText('settings'));
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('shows Claude checked by default', () => {
    render(<SettingsMenu onOpenAgents={() => {}} />);
    fireEvent.click(screen.getByLabelText('settings'));
    expect(screen.getByRole('menuitemradio', { name: 'Claude' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemradio', { name: 'Navy' }).getAttribute('aria-checked')).toBe('false');
  });

  it('saves and applies a chosen theme', () => {
    render(<SettingsMenu onOpenAgents={() => {}} />);
    fireEvent.click(screen.getByLabelText('settings'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Navy' }));
    expect(localStorage.getItem('grid-agent.theme.v1')).toBe('navy');
    expect(document.documentElement.style.getPropertyValue('--color-bg')).toBe('#16233d');
    expect(screen.getByRole('menuitemradio', { name: 'Navy' }).getAttribute('aria-checked')).toBe('true');
  });

  it('Agents (SDK) calls onOpenAgents and closes', () => {
    const onOpenAgents = vi.fn();
    render(<SettingsMenu onOpenAgents={onOpenAgents} />);
    fireEvent.click(screen.getByLabelText('settings'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agents (SDK)' }));
    expect(onOpenAgents).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on Escape', () => {
    render(<SettingsMenu onOpenAgents={() => {}} />);
    fireEvent.click(screen.getByLabelText('settings'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on outside click', () => {
    render(<SettingsMenu onOpenAgents={() => {}} />);
    fireEvent.click(screen.getByLabelText('settings'));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
