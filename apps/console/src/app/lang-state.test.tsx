import { b } from '@stp/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider, useLang, useT } from './lang-state';

function Probe() {
  const { lang, setLang } = useLang();
  const t = useT();
  return (
    <>
      <span data-testid="lang">{lang}</span>
      <span data-testid="copy">{t(b('Deposits', '入金'))}</span>
      <button onClick={() => setLang(lang === 'en' ? 'zh' : 'en')}>toggle</button>
    </>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('language state', () => {
  it('defaults to English', () => {
    render(
      <LangProvider>
        <Probe />
      </LangProvider>,
    );
    expect(screen.getByTestId('lang')).toHaveTextContent('en');
    expect(screen.getByTestId('copy')).toHaveTextContent('Deposits');
  });

  it('toggles the rendered copy and persists the choice', async () => {
    const user = userEvent.setup();
    render(
      <LangProvider>
        <Probe />
      </LangProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByTestId('copy')).toHaveTextContent('入金');
    expect(window.localStorage.getItem('stp-lang')).toBe('zh');
  });

  it('restores a persisted choice on mount', () => {
    window.localStorage.setItem('stp-lang', 'zh');
    render(
      <LangProvider>
        <Probe />
      </LangProvider>,
    );
    expect(screen.getByTestId('copy')).toHaveTextContent('入金');
  });

  it('ignores a corrupt stored value rather than rendering nothing', () => {
    window.localStorage.setItem('stp-lang', 'klingon');
    render(
      <LangProvider>
        <Probe />
      </LangProvider>,
    );
    expect(screen.getByTestId('lang')).toHaveTextContent('en');
  });

  // Review Focus 1.
  it('loads with the default when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => undefined,
    });
    render(
      <LangProvider>
        <Probe />
      </LangProvider>,
    );
    expect(screen.getByTestId('copy')).toHaveTextContent('Deposits');
  });
});
