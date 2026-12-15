/**
 * BarcodeScanner — the phone's camera, reading the barcode on the pack in a
 * shopper's hand. The decoder (@zxing, Apache-2.0 and MIT) is loaded only
 * when someone presses Scan: a shopper who never does never downloads it.
 *
 * Where there is no camera to use — none on the device, none allowed, a page
 * that is not on https — the digits can be typed instead: they are printed
 * under every barcode.
 */
// A9: the camera on a barcode, and one code handed on per dialog
import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui';

/** What became of the camera: being opened, reading, or not to be had. */
export type ScanState = 'opening' | 'reading' | 'unavailable';

/** Why there is no camera, in a sentence a shopper can act on. */
export function cameraWhy(err: unknown): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'The camera was not allowed. Allow it for this page in the browser’s address bar — or type the digits below.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'This device has no camera to use. Type the digits below.';
  if (name === 'SecurityError') return 'The camera needs a secure page (https). Type the digits below.';
  return 'The camera could not be opened. Type the digits below.';
}

/** Whether a code is a link (the shop’s own QR by the door) rather than an item’s barcode. */
export const isLinkCode = (text: string) => /^(https?:|www\.)/i.test(text.trim());

/** The digits as typed, as a barcode reads them: spaces and dashes out. */
export const tidyCode = (typed: string) => typed.replace(/[\s-]/g, '');

export default function BarcodeScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<ScanState>('opening');
  const [why, setWhy] = useState('');
  const [typed, setTyped] = useState('');
  const digitsRef = useRef<HTMLInputElement>(null);
  // the camera is let go of when the dialog closes, or a code is found
  const stopRef = useRef<(() => void) | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const handedOn = useRef(false);
  // where there is no camera the digits are the way: the box is waiting for them
  useEffect(() => {
    if (state === 'unavailable') digitsRef.current?.focus();
  }, [state]);

  /** One item per dialog: what the camera still has in hand after the first code is let go. */
  const finish = (code: string) => {
    if (handedOn.current) return;
    handedOn.current = true;
    stopRef.current?.();
    stopRef.current = null;
    onCodeRef.current(code);
  };

  useEffect(() => {
    let live = true;
    setState('opening');
    (async () => {
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'),
          import('@zxing/library'),
        ]);
        if (!live) return;
        // what is printed on packs: the EAN and UPC of retail, and the code-128 and code-39 of labels
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39,
        ]);
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });
        const controls = await reader.decodeFromVideoDevice(undefined, videoRef.current ?? undefined, (result) => {
          if (!result) return;
          const text = result.getText();
          // the shop's own code by the door is a link, not an item: keep looking
          if (isLinkCode(text)) return;
          finish(text);
        });
        if (!live) {
          controls.stop();
          return;
        }
        stopRef.current = () => controls.stop();
        setState('reading');
      } catch (err) {
        if (!live) return;
        setState('unavailable');
        setWhy(cameraWhy(err));
      }
    })();
    return () => {
      live = false;
      stopRef.current?.();
      stopRef.current = null;
    };
    // opened once per dialog: the code found is handed on through a ref
  }, []);

  return (
    <Modal title="Scan the barcode" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        Point the camera at the barcode on the pack — the numbers underneath it.
      </p>
      <div className={`scan-stage is-${state}`}>
        <video ref={videoRef} className="scan-video" autoPlay playsInline muted />
        <span className="scan-frame" aria-hidden />
        {state === 'reading' && <span className="scan-line" aria-hidden />}
        {state !== 'reading' && (
          <div className="scan-note" role="status">
            {state === 'opening' ? 'Opening the camera…' : why}
          </div>
        )}
      </div>
      <form
        className="scan-type"
        onSubmit={(e) => {
          e.preventDefault();
          const code = tidyCode(typed);
          if (code) finish(code);
        }}
      >
        <label htmlFor="scan-digits">Or type the digits under it</label>
        <span className="scan-type-row">
          <input
            ref={digitsRef}
            id="scan-digits"
            className="input"
            inputMode="numeric"
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <button type="submit" className="btn primary" disabled={!tidyCode(typed)}>Find it</button>
        </span>
      </form>
    </Modal>
  );
}
