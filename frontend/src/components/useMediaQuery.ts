import { useEffect, useState } from 'react';

/** Whether a media query holds now, kept current as it changes (a window
 *  narrowed, a phone turned). Where there is no matchMedia — a test's
 *  document — it never does. */
export function useMediaQuery(query: string): boolean {
  const read = () => typeof matchMedia === 'function' && matchMedia(query).matches;
  const [holds, setHolds] = useState(read);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const changed = () => setHolds(mq.matches);
    changed();
    mq.addEventListener?.('change', changed);
    return () => mq.removeEventListener?.('change', changed);
  }, [query]);
  return holds;
}
