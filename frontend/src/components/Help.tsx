/**
 * FAQ and Settings — the two dialogs behind the Account menu (AccountMenu.tsx).
 * Both are plain modals over whatever page is open. Settings exposes the
 * preferences the app keeps per device (appearance, and the view a store opens
 * in — neither needs an account) and, once signed in, every session of the
 * account at once.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Modal } from './ui';
import { useTheme } from '../theme';
import { getViewPref, setViewPref, getEnginePref, setEnginePref, getEngineGuard, type MapView, type EnginePref, type EngineGuard } from '../lib/prefs';
import { getFrameStats, subscribeFrameStats, type FrameStats } from '../lib/frameGuard';
import { MOON_ICON, SUN_ICON } from './ThemeSettings';
import { useAuth } from '../contexts';
import { api } from '../api';
import { logoutHanko } from '../lib/hankoSession';

const K = ({ children }: { children: string }) => <kbd>{children}</kbd>;

const QUESTIONS: { q: string; a: ReactNode }[] = [
  {
    q: 'Do I need an account to look around a store?',
    a: (
      <p>
        No. Every published store has a public page at <code>/s/the-store</code> — open the link or scan the
        QR code the store displays. An account is only for creating and editing maps.
      </p>
    ),
  },
  {
    q: 'How do I find a product?',
    a: (
      <p>
        Type in the search box: a name, brand, SKU or category all match. Pick a result and the map draws the
        walking route to it. <K>/</K> jumps to the search, <K>↑</K> <K>↓</K> and <K>Enter</K> pick a result,
        <K>Esc</K> clears it.
      </p>
    ),
  },
  {
    q: 'Where does the route start and end?',
    a: (
      <p>
        It starts at the entrance nearest your item and ends in the aisle directly in front of the shelf — the
        line never runs through the shelving itself. The time shown assumes a brisk walk (about 80 m a minute).
      </p>
    ),
  },
  {
    q: "What does 'out of stock' mean in the results?",
    a: (
      <p>
        The store's map doesn't place that item on any shelf right now. It comes from the map rather than a
        live stock feed, so it's still worth asking a staff member.
      </p>
    ),
  },
  {
    q: 'Can I plan a trip with several items?',
    a: (
      <p>
        Yes — <b>＋ Add to list</b> on any item. The map numbers the stops and routes them nearest-first, and
        the list shows the total distance and walking time.
      </p>
    ),
  },
  {
    q: 'What do I see when I tap a shelf?',
    a: <p>That shelf's planogram: its bays and rows, and where each product faces on them.</p>,
  },
  {
    q: '2D or 3D?',
    a: (
      <p>
        Both show the same route. 2D is the classic top-down floor plan; 3D can be orbited by dragging and
        zoomed by scrolling or pinching. <K>2</K> and <K>3</K> switch between them; which one a store opens
        in is under <b>Account → Settings</b>.
      </p>
    ),
  },
  {
    q: 'Does it work without a signal?',
    a: <p>After you've opened a store once, its map is saved on your device — search and routes keep working offline.</p>,
  },
  {
    q: 'How do I make a map for my own store?',
    a: (
      <p>
        <b>Create a Map</b> opens the editor straight away, and you can try it without an account (nothing is
        saved until you sign in). Draw the shelves — or start from the shelf template — add item groups, then
        publish to get a public link and a printable QR code.
      </p>
    ),
  },
  {
    q: 'Can my colleagues edit the map too?',
    a: (
      <p>
        Yes. Invite them by email from the dashboard with a role: <b>manager</b> edits maps, the catalogue and
        settings; <b>stock</b> adjusts stock and edits products; <b>viewer</b> is read-only.
      </p>
    ),
  },
  {
    q: 'What does the Photo plan add?',
    a: (
      <p>
        Every account comes with 200 MB of photo storage — about 1,000 product photos. The Photo plan is{' '}
        <b>$2 a month</b> for <b>10 GB</b> for as long as you're subscribed; cancel any time and it runs to the
        end of the month you've paid for. Nothing is deleted when it ends: the account simply goes back to
        200 MB for new photos. It's under <b>Account → Photo plan</b>.
      </p>
    ),
  },
];

export function FaqModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="FAQ" onClose={onClose} wide>
      <div className="faq">
        {QUESTIONS.map(({ q, a }) => (
          <details key={q} className="faq-item">
            <summary>{q}</summary>
            <div>{a}</div>
          </details>
        ))}
      </div>
    </Modal>
  );
}

/** A two/three-way switch. */
function Segmented<T extends string>({
  label, options, value, onPick,
}: {
  label: string;
  options: { value: T; label: string; icon?: ReactNode }[];
  value: T;
  onPick: (v: T) => void;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'active' : ''}
          onClick={() => onPick(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The line under the renderer switch: this device's engine, and what its WebGL has shown of itself. */
function engineReadout(engine: EnginePref, stats: FrameStats, guard: EngineGuard): string {
  const ms = stats.avgMs === null ? null : Math.round(stats.avgMs);
  if (engine === 'webgl') return ms === null ? 'WebGL · not measured yet' : `WebGL · ${ms} ms per frame`;
  // the figure is this visit's only; why this device is on Classic is written down for good
  if (stats.tripped && ms !== null) return `Classic · WebGL averaged ${ms} ms per frame on this device, so the map switched to Classic`;
  if (guard === 'auto') return 'Classic · WebGL ran slowly on this device, so the map switched to Classic';
  return 'Classic · WebGL not measured on this device';
}

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const { mode, setMode } = useTheme();
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const [view, setView] = useState<MapView>(getViewPref);
  const [engine, setEngine] = useState<EnginePref>(getEnginePref);
  // the frame guard's figure for this device's WebGL, kept current as it is
  // measured — read from the guard itself, not passed down from the map:
  // Settings opens from the site's own menu, where no map is in sight
  const [frameStats, setFrameStats] = useState(getFrameStats);
  useEffect(() => subscribeFrameStats(() => setFrameStats(getFrameStats())), []);
  const [signingOut, setSigningOut] = useState(false);

  /** End this account's sessions on every device, and leave as signed out. */
  const signOutEverywhere = async () => {
    setSigningOut(true);
    try {
      // the Hanko session goes too, or the widget signs straight back in
      await Promise.all([api.logoutEverywhere(), logoutHanko()]);
    } catch {
      /* shown as still signed in by refresh() */
    } finally {
      await refresh();
      navigate('/');
    }
  };

  return (
    <Modal title="Settings" onClose={onClose}>
      <section className="settings-group">
        <h4>Appearance</h4>
        <Segmented
          label="Appearance"
          value={mode}
          onPick={setMode}
          options={[
            { value: 'light', label: 'Light', icon: SUN_ICON },
            { value: 'dark', label: 'Dark', icon: MOON_ICON },
            { value: 'system', label: 'System' },
          ]}
        />
        <p className="muted">System follows your device's light or dark setting.</p>
      </section>
      <section className="settings-group">
        <h4>Map view</h4>
        <Segmented
          label="Map view"
          value={view}
          onPick={(v) => { setView(v); setViewPref(v); }}
          options={[
            { value: '3d', label: '3D' },
            { value: '2d', label: '2D' },
          ]}
        />
        <p className="muted">The view a store opens in. You can still switch with the 2D / 3D buttons.</p>
      </section>
      <section className="settings-group">
        <h4>3D renderer</h4>
        <Segmented
          label="3D renderer"
          value={engine}
          onPick={(v) => { setEngine(v); setEnginePref(v); }}
          options={[
            { value: 'webgl', label: 'WebGL' },
            { value: 'classic', label: 'Classic' },
          ]}
        />
        <p className="muted">{engineReadout(engine, frameStats, getEngineGuard())}</p>
        <p className="muted">
          How the 3D map is drawn. WebGL (three.js) hands the drawing to the GPU; Classic is the original canvas
          renderer. A device without WebGL2 uses Classic — and so does one where WebGL draws too slowly: the map
          switches by itself, once. The figure above is the average time between frames while you drag the map.
        </p>
      </section>
      {user && (
        <section className="settings-group">
          <h4>Sign-in</h4>
          <p className="muted">
            Signed in as {user.email}. “Sign out” in the Account menu ends this device's session only.
          </p>
          <button type="button" className="btn danger" disabled={signingOut} onClick={signOutEverywhere}>
            {signingOut ? 'Signing out…' : 'Sign out on every device'}
          </button>
        </section>
      )}
      <p className="muted settings-note">Appearance, map view and renderer are saved on this device — no account needed.</p>
    </Modal>
  );
}
