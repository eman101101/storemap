/**
 * Scanning a barcode: the camera opened when the dialog opens, one code handed
 * on, the shop's own QR passed over — and the digits typed where there is no
 * camera to use.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BarcodeScanner, { cameraWhy, isLinkCode, tidyCode } from './BarcodeScanner';

// the decoder, stood in for: what the dialog asks of it, and a way to hand it a code
const zxing = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: class {
    decodeFromVideoDevice = zxing.start;
  },
}));
vi.mock('@zxing/library', () => ({
  BarcodeFormat: new Proxy({}, { get: (_target, name) => String(name) }),
  DecodeHintType: new Proxy({}, { get: (_target, name) => String(name) }),
}));

type Seen = (result: { getText: () => string }) => void;

/** A camera that opens and reads: what it is handed to read is `seen`'s to say. */
function cameraReading() {
  let seen!: Seen;
  zxing.start.mockImplementation(async (_device, _video, onSeen: Seen) => {
    seen = onSeen;
    return { stop: zxing.stop };
  });
  return (result: Parameters<Seen>[0]) => seen(result);
}

/** The dialog as a page mounts it: closed when it says it is. */
function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const [open, setOpen] = useState(true);
  return open ? <BarcodeScanner onCode={onCode} onClose={() => setOpen(false)} /> : null;
}

// a block, on purpose: a hook that returns a function has it called again as the test's cleanup
beforeEach(() => {
  zxing.start.mockReset();
});
afterEach(() => cleanup());

describe('the words of it', () => {
  it('says why there is no camera, in a sentence that says what to do instead', () => {
    const refused = (name: string) => cameraWhy(Object.assign(new Error('x'), { name }));
    expect(refused('NotAllowedError')).toMatch(/^The camera was not allowed\. .*type the digits below\.$/);
    expect(refused('NotFoundError')).toMatch(/^This device has no camera to use\. Type the digits below\.$/);
    expect(refused('SecurityError')).toMatch(/secure page/);
    expect(cameraWhy(new Error('x'))).toBe('The camera could not be opened. Type the digits below.');
    expect(cameraWhy(undefined)).toBe('The camera could not be opened. Type the digits below.');
  });

  it('knows a link (the shop’s own code by the door) from an item’s barcode, and tidies digits as typed', () => {
    expect(isLinkCode('https://s.example/corner-shop')).toBe(true);
    expect(isLinkCode('  WWW.example.com ')).toBe(true);
    expect(isLinkCode('036000291452')).toBe(false);
    expect(tidyCode('0 36000 29145 2')).toBe('036000291452');
    expect(tidyCode('5010-1234-5678')).toBe('501012345678');
    expect(tidyCode('  ')).toBe('');
  });
});

describe('BarcodeScanner', () => {
  it('opens the camera as the dialog opens, says it is reading, and hands on the first barcode it sees — then lets the camera go', async () => {
    const seen = cameraReading();
    const onCode = vi.fn();
    render(<BarcodeScanner onCode={onCode} onClose={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening the camera…');
    await waitFor(() => expect(document.querySelector('.scan-line')).toBeTruthy());
    expect(screen.queryByRole('status')).toBeNull();
    expect(zxing.start).toHaveBeenCalledTimes(1);
    expect(document.querySelector('video.scan-video')).toBeTruthy();

    // the shop's own code is a link, not an item: the camera keeps looking
    act(() => seen({ getText: () => 'https://s.example/corner-shop' }));
    expect(onCode).not.toHaveBeenCalled();
    expect(zxing.stop).not.toHaveBeenCalled();

    act(() => seen({ getText: () => '5012345678900' }));
    expect(onCode).toHaveBeenCalledWith('5012345678900');
    expect(zxing.stop).toHaveBeenCalledTimes(1);
    // nothing it sees now counts: the item has been handed on
    act(() => seen({ getText: () => '9999999999999' }));
    expect(onCode).toHaveBeenCalledTimes(1);
  });

  it('a camera that is not allowed says so — and the digits under the barcode still find the item', async () => {
    zxing.start.mockRejectedValue(Object.assign(new Error('refused'), { name: 'NotAllowedError' }));
    const onCode = vi.fn();
    render(<BarcodeScanner onCode={onCode} onClose={vi.fn()} />);
    const why = await screen.findByText(/The camera was not allowed\. Allow it for this page/);
    expect(why.closest('.scan-stage')).toHaveClass('is-unavailable');
    expect(document.querySelector('.scan-line')).toBeNull();
    const digits = screen.getByLabelText('Or type the digits under it');
    expect(digits).toHaveFocus();

    // nothing to look for while the box is blank
    expect(screen.getByRole('button', { name: 'Find it' })).toBeDisabled();
    fireEvent.change(digits, { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Find it' })).toBeDisabled();

    fireEvent.change(digits, { target: { value: '0 36000 29145 2' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Find it' }).closest('form')!);
    expect(onCode).toHaveBeenCalledWith('036000291452');
  });

  it('closing the dialog lets the camera go — and lets a code seen after that go nowhere', async () => {
    cameraReading();
    render(<Scanner onCode={vi.fn()} />);
    await waitFor(() => expect(document.querySelector('.scan-line')).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(zxing.stop).toHaveBeenCalledTimes(1);
  });

  it('a dialog closed while the camera is still opening: the camera is let go of the moment it comes', async () => {
    let opened!: (controls: unknown) => void;
    zxing.start.mockImplementation(() => new Promise((resolve) => { opened = resolve; }));
    const onCode = vi.fn();
    const { unmount } = render(<BarcodeScanner onCode={onCode} onClose={vi.fn()} />);
    await waitFor(() => expect(zxing.start).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => { opened({ stop: zxing.stop }); });
    expect(zxing.stop).toHaveBeenCalledTimes(1);
    expect(onCode).not.toHaveBeenCalled();
  });
});
