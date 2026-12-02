/**
 * Cloudflare Turnstile, loaded on demand. The widget script (~30 kB) is only
 * fetched the first time a report modal opens; nothing is loaded for shoppers
 * who never report. A configured site key comes from the server (`providers`);
 * without one, reports rely on the signed-in account alone and no widget shows.
 */

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<void> | null = null;

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/** Resolves once `window.turnstile` exists. */
export function loadTurnstile(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.turnstile) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.turnstile ? resolve() : reject(new Error('Turnstile did not initialise')));
    s.onerror = () => reject(new Error('Could not load the bot check'));
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * Render a widget into `el`, calling `onToken` whenever a token is issued.
 * Returns a cleanup that removes the widget. A load failure calls `onError`
 * once — the caller shows the message and still allows a submit attempt (the
 * server makes the final call).
 */
export function mountTurnstile(
  el: HTMLElement,
  siteKey: string,
  { onToken, onError }: { onToken: (token: string) => void; onError: (message: string) => void }
): () => void {
  let widgetId: string | null = null;
  let disposed = false;
  loadTurnstile()
    .then(() => {
      if (disposed) return;
      widgetId = window.turnstile!.render(el, {
        sitekey: siteKey,
        callback: onToken,
        'expired-callback': () => onToken(''),
        'error-callback': () => onError('The bot check could not run. Please try again.'),
      });
    })
    .catch((err) => onError(err instanceof Error ? err.message : 'Could not load the bot check'));
  return () => {
    disposed = true;
    if (widgetId !== null) {
      try {
        window.turnstile?.remove(widgetId);
      } catch {
        /* already gone */
      }
    }
  };
}
