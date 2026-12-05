/**
 * The last line of defence: an exception while rendering any page lands here
 * instead of unmounting the whole app to a blank page. It is the one class
 * component in the codebase — React only offers this hook to classes.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { reportClientError } from '../lib/reporter';

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('The page failed to render', error, info.componentStack);
    // React has caught it, so the window's own listeners (installGlobalReporter)
    // never see it: this is its one report. The first name on React's stack is
    // the component that was rendering when it broke.
    const component = info.componentStack?.match(/^\s*at\s+([^\s(]+)/m)?.[1];
    void reportClientError(error, { component, componentStack: info.componentStack ?? undefined, tags: { source: 'error-boundary' } });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="container">
        <div className="empty-state card" role="alert">
          <div className="empty-art" aria-hidden>🧭</div>
          <h2 style={{ margin: '0 0 6px' }}>Something went wrong on this page</h2>
          <p style={{ margin: '0 0 16px' }}>
            The rest of the site is fine — reload to try this page again.
          </p>
          <div className="hero-actions" style={{ justifyContent: 'center' }}>
            <button className="btn primary" onClick={() => window.location.reload()}>Reload</button>
            <Link to="/" className="btn">Back to the home page</Link>
          </div>
        </div>
      </div>
    );
  }
}
