/** The site's top bar: what it carries elsewhere, and what it leaves out
 *  over an editor. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TopNav } from '../App';
import { AuthContext, LoginModalContext } from '../contexts';
import { ThemeProvider } from '../theme';

// jsdom has no matchMedia — the theme provider listens to the OS setting
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })),
  });
  localStorage.clear();
});
afterEach(() => cleanup());

function bar(editing = false) {
  return render(
    <AuthContext.Provider value={{ user: null, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
      <LoginModalContext.Provider value={{ openLogin: () => {} }}>
        <ThemeProvider>
          <MemoryRouter>
            <TopNav editing={editing} />
          </MemoryRouter>
        </ThemeProvider>
      </LoginModalContext.Provider>
    </AuthContext.Provider>
  );
}
const link = (name: string) => screen.queryByRole('link', { name });

describe('the site’s top bar', () => {
  // the case for mapping a shop is one paragraph on the homepage now (Landing,
  // "Why map a store?") — a link of its own had nothing left to lead to
  it('elsewhere it carries the brand, the site’s one way on, and the Account menu — and no link to a “Why” page', () => {
    bar();
    expect(link('item.place — home')).toHaveAttribute('href', '/');
    expect(link('Find a store')).toHaveAttribute('href', '/stores');
    expect(link('Why map a Store?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
  });

  it('over an editor it is the brand and the Account menu alone — the link is gone, not hidden', () => {
    bar(true);
    expect(link('item.place — home')).toBeInTheDocument();
    expect(link('Find a store')).toBeNull();
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
  });
});
