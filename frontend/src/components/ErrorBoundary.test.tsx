/**
 * The last line of defence: a page that fails to render shows the fallback
 * instead of a blank site, the console keeps the line it always had, and the
 * tracker is told — once. An error the boundary catches must not also be
 * reported as uncaught, and one nothing catches must be reported exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ErrorBoundary from './ErrorBoundary';
import { reportClientError, installGlobalReporter, __resetReportBudgetForTests } from '../lib/reporter';

// the boundary's own report is recorded here; the window listeners stay real
vi.mock('../lib/reporter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/reporter')>();
  return { ...actual, reportClientError: vi.fn(async () => {}) };
});

const reported = vi.mocked(reportClientError);
let errorLog: ReturnType<typeof vi.spyOn>;

/** A page that cannot render. */
function Boom(): never {
  throw new Error('the shelf has no geometry');
}
function Calm() {
  return <p>All good</p>;
}

const PAGE = (
  <MemoryRouter>
    <ErrorBoundary>
      <Boom />
    </ErrorBoundary>
  </MemoryRouter>
);

beforeEach(() => {
  reported.mockClear();
  // React itself logs the error and its component stack: keep that out of the run's output
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorLog.mockRestore();
});

describe('ErrorBoundary', () => {
  it('shows its fallback instead of the page that failed', async () => {
    render(PAGE);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on this page');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the home page' })).toHaveAttribute('href', '/');
  });

  it('renders its children untouched when nothing fails', () => {
    render(
      <MemoryRouter>
        <ErrorBoundary>
          <Calm />
        </ErrorBoundary>
      </MemoryRouter>
    );
    expect(screen.getByText('All good')).toBeInTheDocument();
    expect(reported).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('keeps its line in the log as it always was', async () => {
    render(PAGE);
    await screen.findByRole('alert');
    expect(errorLog).toHaveBeenCalledWith('The page failed to render', expect.objectContaining({ message: 'the shelf has no geometry' }), expect.stringContaining('Boom'));
  });

  it('reports the error once, naming the component that was rendering when it broke, with the tree around it', async () => {
    render(PAGE);
    await screen.findByRole('alert');
    await waitFor(() => expect(reported).toHaveBeenCalledTimes(1));
    const [err, info] = reported.mock.calls[0];
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('the shelf has no geometry');
    expect(info).toMatchObject({ component: 'Boom', tags: { source: 'error-boundary' } });
    expect(info?.componentStack).toContain('Boom');
    expect(info?.componentStack).toContain('ErrorBoundary');
  });

  it('is reported by the boundary alone: an error it caught never reaches the window', async () => {
    const uninstall = installGlobalReporter();
    try {
      render(PAGE);
      await screen.findByRole('alert');
      // let anything React might still raise arrive
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(reported).toHaveBeenCalledTimes(1);
      expect(reported.mock.calls[0][1]?.tags).toEqual({ source: 'error-boundary' });
    } finally {
      uninstall();
    }
  });
});
