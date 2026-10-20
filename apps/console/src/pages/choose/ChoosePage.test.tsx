import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { LangProvider } from '../../app/lang-state';
import { ChoosePage, LEGACY_SYSTEM_URL } from './ChoosePage';

function mount() {
  return render(
    <MemoryRouter initialEntries={['/choose']}>
      <LangProvider>
        <ChoosePage />
      </LangProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  window.localStorage.clear();
});

describe('ChoosePage', () => {
  it('offers both systems', () => {
    mount();
    expect(screen.getByRole('link', { name: /STP Console/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Balance Ops/ })).toBeInTheDocument();
  });

  it('enters the new console in-app, at the deposits page', () => {
    mount();
    expect(screen.getByRole('link', { name: /STP Console/ })).toHaveAttribute('href', '/deposits');
  });

  it('links the old system at its absolute address', () => {
    mount();
    expect(screen.getByRole('link', { name: /Balance Ops/ })).toHaveAttribute(
      'href',
      LEGACY_SYSTEM_URL,
    );
  });

  it('points the old-system link at the old Express port, not the console', () => {
    // The two systems run on separate origins; a chooser that sends both cards to 5173 is
    // the mistake this guards.
    expect(LEGACY_SYSTEM_URL).toMatch(/3001/);
    expect(LEGACY_SYSTEM_URL).not.toMatch(/5173/);
  });

  it('warns that the old system has its own login', () => {
    // Spec §9.2: one login page, two identity models. Saying so beats a surprise login wall.
    mount();
    expect(screen.getByText(/signs in separately/)).toBeInTheDocument();
  });

  it('says the new console has no data yet, so nobody reports it as broken', () => {
    mount();
    expect(screen.getByText(/interface only/)).toBeInTheDocument();
  });

  it('is bilingual', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: '中文' }));
    expect(screen.getByText(/新系统/)).toBeInTheDocument();
    expect(screen.getByText(/老系统/)).toBeInTheDocument();
    expect(screen.getByText(/需要单独登录/)).toBeInTheDocument();
  });
});
