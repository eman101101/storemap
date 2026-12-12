/**
 * The tracing dialog's parts, as its tests drive them (B11): a photo chosen
 * and "loaded", its corners dragged, the plan on a desk in the middle of it.
 * The photo is 1600 × 1200 and the dialog shows it 400 × 300, so a place on
 * the photo as it is shown is a quarter of the photo's own pixels.
 */
import { fireEvent, screen } from '@testing-library/react';
import { loadPhoto, photoFile } from './canvas';

export const PHOTO = { width: 1600, height: 1200 };
const SHOWN = { width: 400, height: 300 };
export const CORNERS = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

/** A photo chosen in the dialog, as the browser would have decoded it: `size` is its own, in pixels. */
export function choosePhoto(file = photoFile(), size = PHOTO) {
  fireEvent.change(screen.getByLabelText('A photo of your floor plan'), { target: { files: [file] } });
  const img = screen.getByAltText('Your floor plan') as HTMLImageElement;
  img.getBoundingClientRect = () => ({ left: 0, top: 0, ...SHOWN, right: SHOWN.width, bottom: SHOWN.height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  return loadPhoto(img, size.width, size.height);
}

export const corner = (i: number) => screen.getByRole('button', { name: `${CORNERS[i]} corner of the plan` }) as HTMLElement;

/** A corner dragged to a place on the photo as it is shown. */
export function dragCorner(i: number, x: number, y: number) {
  fireEvent.pointerDown(corner(i), { pointerId: 1, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(corner(i), { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(corner(i), { pointerId: 1 });
}

/** The four corners on the middle half of the photo: a plan 800 × 600 px — four parts wide to three — on a desk. */
export function planOnADesk() {
  dragCorner(0, 100, 75);
  dragCorner(1, 300, 75);
  dragCorner(2, 300, 225);
  dragCorner(3, 100, 225);
}
