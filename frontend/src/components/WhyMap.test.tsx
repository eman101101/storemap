/** "Why map a Store?": four short paragraphs, a picture each, the free plan last. */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WhyMap from './WhyMap';
import { AuthContext } from '../contexts';
import type { User } from '../types';

afterEach(() => cleanup());

function renderPage(user: User | null = null) {
  render(
    <AuthContext.Provider value={{ user, providers: { hanko: false }, loading: false, refresh: async () => {} }}>
      <MemoryRouter>
        <WhyMap />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe('WhyMap', () => {
  it('is four paragraphs, each with a picture of its own', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Why map a Store?' })).toBeInTheDocument();
    const steps = document.querySelectorAll('.why-step');
    expect(steps).toHaveLength(4);
    // each: one heading, one paragraph, and a drawing
    steps.forEach((step) => {
      expect(step.querySelectorAll('h2')).toHaveLength(1);
      expect(step.querySelectorAll('.why-copy > p')).toHaveLength(1);
      expect(step.querySelector('svg, .why-plans')).toBeTruthy();
    });
    expect([...steps].map((s) => s.querySelector('h2')!.textContent)).toEqual([
      '“Where is it?” is the question a shop answers all day.',
      'A printed sheet is wrong the first time you move a shelf.',
      'You draw it yourself, in an afternoon — from a photo.',
      'The free plan is a whole map, not a taster.',
    ]);
  });

  it('keeps each paragraph short — four sentences at most', () => {
    renderPage();
    document.querySelectorAll('.why-copy > p').forEach((p) => {
      const sentences = (p.textContent ?? '').split(/[.?!](\s|$)/).filter((s) => s.trim());
      expect(sentences.length).toBeLessThanOrEqual(4);
    });
  });

  it('promotes the free plan as something to use: what it holds, that it lasts — and the two things the membership adds', () => {
    renderPage();
    // A14: low-stock alerts are not promised while the stock features are off for now
    expect(screen.getByText(/Every store, every product, planograms, QR codes to print by the door: free, for good/)).toBeInTheDocument();
    expect(screen.queryByText('Low-stock alerts')).toBeNull();
    expect(screen.getByText('Every store, every product')).toBeInTheDocument();
    expect(screen.getByText('10 GB of photos')).toBeInTheDocument();
    expect(screen.getByText('Store analytics insights')).toBeInTheDocument();
    expect(screen.getByText(/30 days free, no card/)).toBeInTheDocument();
    expect(screen.getByText('Member · $20 a year')).toBeInTheDocument();
  });

  it('starts a map without an account, or from the dashboard once signed in — its name in ordinary letters; and shows the plans on request', () => {
    renderPage();
    const create = screen.getByRole('link', { name: 'Create a Map' });
    expect(create).toHaveAttribute('href', '/try/blank');
    expect(create.textContent).toBe('Create a Map'); // none of the wordmark's blocks
    expect(create.querySelector('svg')).toBeNull();
    cleanup();
    renderPage({ id: 'u1', email: 'a@b.co', name: 'Ana', avatar_url: '', provider: 'email' });
    expect(screen.getByRole('link', { name: 'Create a Map' })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See the plans' }));
    expect(screen.getByRole('dialog', { name: 'Plans' })).toBeInTheDocument();
  });
});
