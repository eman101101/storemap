import { useEffect, useRef, useState } from 'react';

export function Modal({
  title, onClose, children, wide, xwide, style, className,
}: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; xwide?: boolean; style?: React.CSSProperties; className?: string }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // Registered once: it reads the latest onClose through a ref. Swapping the
    // listener whenever onClose changes (a new function most renders) can land
    // while an Escape is being dispatched — the page's own key handlers run
    // first and commit a render before the next listener is called — and a
    // listener swapped mid-event is never called for it. On the store page that
    // left every dialog open: Escape cleared the route, and nothing else.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        // wide: forms with side-by-side fields · xwide: drawings (a planogram
        // is wider than it is tall — see .planogram-svg)
        className={`modal fade-in${xwide ? ' xwide' : ''}${className ? ` ${className}` : ''}`}
        style={style ?? (wide ? { maxWidth: 640 } : undefined)}
        role="dialog"
        aria-label={title}
      >
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function Field({
  label, children,
}: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/**
 * Copy text, falling back to a hidden textarea + execCommand when the async
 * clipboard API is unavailable or rejected (it needs a secure context, which
 * a plain-HTTP page is not). False = could not copy.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * In-app device camera: a live preview via getUserMedia and a Capture button
 * that hands back a PNG File (a lossless frame: the upload re-encodes it once,
 * in lib/image.ts). Works on desktop webcams and phone cameras alike (the old
 * `capture` file input opened a photo picker on desktops).
 */
export function CameraCaptureModal({
  onCapture, onClose,
}: {
  onCapture: (file: File) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((stream) => {
        if (!live) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      })
      .catch(() => {
        if (live) setError('No camera available in this browser — use Upload instead.');
      });
    return () => {
      live = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        onClose();
        if (blob) onCapture(new File([blob], 'camera.png', { type: 'image/png' }));
      },
      'image/png'
    );
  };

  return (
    <Modal title="Take a photo" onClose={onClose}>
      {error ? (
        <>
          <p className="muted">{error}</p>
          <div className="modal-actions">
            <button className="btn" onClick={onClose}>Close</button>
          </div>
        </>
      ) : (
        <>
          <video
            ref={videoRef}
            style={{ width: '100%', borderRadius: 10, background: '#000', minHeight: 200 }}
            playsInline
            muted
          />
          <div className="modal-actions">
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={capture}>◉ Capture</button>
          </div>
        </>
      )}
    </Modal>
  );
}


/** Compact video-camera glyph marking the camera pad. */
const CAMERA_ICON = (
  <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M23 7l-7 5 7 5V7z" />
    <rect x="1" y="5" width="15" height="14" rx="2" />
  </svg>
);

/** Camera with a slash through it — the "controls hidden" toggle state. */
const CAMERA_OFF_ICON = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M23 7l-7 5 7 5V7z" />
    <rect x="1" y="5" width="15" height="14" rx="2" />
    <line x1="2" y1="22" x2="22" y2="2" />
  </svg>
);

/**
 * The struck-through camera shown while the camera pad is hidden. One tap
 * reveals the pad (CameraPad with onClose); the pad's centre camera glyph
 * hides it again.
 */
export function CameraToggle({ onOpen, className = '' }: { onOpen: () => void; className?: string }) {
  return (
    <button
      type="button"
      className={`cam-toggle ${className}`}
      onClick={onOpen}
      title="Show camera controls"
      aria-label="Show camera controls"
      aria-pressed={false}
    >
      {CAMERA_OFF_ICON}
    </button>
  );
}

/** Triangular pan arrow for the camera pad (points up; rotated per direction). */
function PanArrow({ dir }: { dir: 'up' | 'down' | 'left' | 'right' }) {
  const rot = { up: 0, right: 90, down: 180, left: 270 }[dir];
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden
      style={{ transform: `rotate(${rot}deg)` }}>
      <path d="M12 4.5 L20 17.5 H4 Z" />
    </svg>
  );
}

/**
 * The 3D camera pad. Each tap glides the camera a set distance over ~0.45 s
 * (eased in and out — no hold needed, no jump), arrows pan along the view's
 * screen axes. Zoom lives in the vertical ＋/− column at the bottom-right
 * (ZoomPad), shared with the 2D map. The parent
 * applies the movement: onMove receives the eased progress chunk per frame
 * (its dt values sum to 1 over a tap), so its per-unit scale defines the
 * total distance of one tap.
 */
export function CameraPad({
  onMove, onClose, className = '',
}: {
  /** dirX/dirY pan direction (-1..1), zoom +1 in / -1 out; dt is the eased progress chunk for this frame. */
  onMove: (dirX: number, dirY: number, zoom: number, dt: number) => void;
  /** When set, the centre camera glyph becomes the hide-this-pad toggle. */
  onClose?: () => void;
  className?: string;
}) {
  const TAP_MS = 450;
  // {x,y}: pan direction · z: zoom direction · done: eased progress already sent
  const anim = useRef<{ x: number; y: number; z: number; start: number; done: number } | null>(null);
  const raf = useRef<number | null>(null);
  const move = useRef(onMove);
  move.current = onMove;

  const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

  const loop = (now: number) => {
    const a = anim.current;
    if (!a) {
      raf.current = null;
      return;
    }
    const t = Math.min(1, (now - a.start) / TAP_MS);
    const e = easeInOut(t);
    const chunk = e - a.done;
    a.done = e;
    if (chunk > 0) move.current(a.x, a.y, a.z, chunk);
    if (t >= 1) {
      anim.current = null;
      raf.current = null;
      return;
    }
    raf.current = requestAnimationFrame(loop);
  };

  /** One tap = one smooth glide; a new tap replaces the glide in progress. */
  const tap = (x: number, y: number, z: number) => {
    if (raf.current != null) cancelAnimationFrame(raf.current);
    anim.current = { x, y, z, start: performance.now(), done: 0 };
    raf.current = requestAnimationFrame(loop);
  };
  useEffect(
    () => () => {
      if (raf.current != null) cancelAnimationFrame(raf.current);
    },
    []
  );

  const btn = (label: string, glyph: React.ReactNode, onClick: () => void, key: string) => (
    <button key={key} type="button" title={label} aria-label={label} onClick={onClick}>
      {glyph}
    </button>
  );

  return (
    <div className={`pan-pad ${className}`} role="toolbar" aria-label="Camera controls">
      {/* 3×3 D-pad: filler spans keep the arrows in their columns; the
          camera glyph sits in the centre cell */}
      <span aria-hidden />
      {btn('Pan camera up', <PanArrow dir="up" />, () => tap(0, 1, 0), 'up')}
      <span aria-hidden />
      {btn('Pan camera left', <PanArrow dir="left" />, () => tap(-1, 0, 0), 'left')}
      {onClose ? (
        <button type="button" className="cam-mid" title="Hide camera controls" aria-label="Hide camera controls"
          aria-pressed={true} onClick={onClose}>
          {CAMERA_ICON}
        </button>
      ) : (
        <span className="cam-mid" aria-hidden>
          {CAMERA_ICON}
        </span>
      )}
      {btn('Pan camera right', <PanArrow dir="right" />, () => tap(1, 0, 0), 'right')}
      <span aria-hidden />
      {btn('Pan camera down', <PanArrow dir="down" />, () => tap(0, -1, 0), 'down')}
      <span aria-hidden />
    </div>
  );
}

/**
 * The zoom pad: a ＋/− column pinned to the bottom-right in BOTH the 2D and
 * 3D views. One call per tap — the glide animation lives in the consumer
 * (2D: MapCanvas's zoom command; 3D: Map3D's zoomCommand tween).
 */
export function ZoomPad({
  onZoom, className = '',
}: {
  /** +1 zooms in, -1 zooms out */
  onZoom: (dir: 1 | -1) => void;
  className?: string;
}) {
  return (
    <div className={`zoom-column ${className}`} role="toolbar" aria-label="Zoom controls">
      <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => onZoom(1)}>+</button>
      <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => onZoom(-1)}>&minus;</button>
    </div>
  );
}
