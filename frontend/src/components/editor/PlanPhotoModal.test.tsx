/** The tracing dialog (B11): a photo of a floor plan in, the plan alone out —
 *  with the floor it makes. The maths is lib/planPhoto's own; this is what the
 *  dialog does with it. */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PlanPhotoModal } from './PlanPhotoModal';
import { fakeCanvas, fileAddresses, photoFile } from '../../test/canvas';
import { choosePhoto as choose, corner, dragCorner as drag, planOnADesk } from '../../test/planPhoto';

const floor = { width_m: 24, height_m: 16 };
const RED: [number, number, number, number] = [255, 0, 0, 255];
const BLUE: [number, number, number, number] = [0, 0, 255, 255];

let canvas: ReturnType<typeof fakeCanvas>;
let addresses: ReturnType<typeof fileAddresses>;

beforeEach(() => {
  canvas = fakeCanvas();
  addresses = fileAddresses();
});
afterEach(() => {
  cleanup();
  canvas.restore();
  vi.restoreAllMocks();
});

type Props = Partial<Parameters<typeof PlanPhotoModal>[0]>;
/** What the map does with a traced photo: every one a test hands over is a spy. */
type Trace = (photo: File, size: { width_m: number; height_m: number } | null) => Promise<void>;

/** The dialog, with what it hands the floor and the map at hand to read back. */
function open(over: Props = {}) {
  const onTrace = (over.onTrace ?? vi.fn<Trace>(async () => {})) as Mock<Trace>;
  const onClose = (over.onClose ?? vi.fn()) as Mock<() => void>;
  render(<PlanPhotoModal floor={floor} floorIsDrawn={false} {...over} onTrace={onTrace} onClose={onClose} />);
  return { onTrace, onClose };
}
/** The question of how wide the space is, as its number field is named. */
const widthField = () => screen.getByRole('spinbutton', { name: 'How wide is this space?' });
/** Where a corner is, as a share of the photo: across, then down. */
const at = (i: number) => [parseFloat(corner(i).style.left), parseFloat(corner(i).style.top)];
const pixel = (painted: { width: number; data: Uint8ClampedArray }, x: number, y: number) =>
  Array.from(painted.data.slice((y * painted.width + x) * 4, (y * painted.width + x) * 4 + 4));
/** The dialog's "button" is a label round the file input: it asks for a photo when pressed. */
const chooseButton = () => screen.getByText('Choose a photo');
const traceButton = () => screen.getByRole('button', { name: 'Trace over it' });

describe('before there is a photo', () => {
  it('asks for one', () => {
    open();
    expect(chooseButton().closest('label')).toContainElement(screen.getByLabelText('A photo of your floor plan'));
  });

  it("refuses what is not a picture, and keeps asking", () => {
    open();
    fireEvent.change(screen.getByLabelText('A photo of your floor plan'), {
      target: { files: [photoFile('notes.txt', 'text/plain')] },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('“notes.txt” isn\'t a picture.');
    expect(chooseButton()).toBeInTheDocument();
  });

  it('Escape closes it', () => {
    const { onClose } = open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('a photo chosen', () => {
  it('has its four corners a little in from its edges, and makes a floor: as wide as the floor, as deep as the photo', () => {
    open();
    choose();
    expect(at(0).map(Math.round)).toEqual([4, 4]);
    expect(at(1).map(Math.round)).toEqual([96, 4]);
    expect(at(2).map(Math.round)).toEqual([96, 96]);
    expect(at(3).map(Math.round)).toEqual([4, 96]);
    expect(screen.getByText(/The floor takes the photo's shape/)).toHaveTextContent('24 m × 18 m');
    expect(traceButton()).toBeEnabled();
  });

  it("takes the width it is given: a space 12 m wide is 9 m deep", () => {
    open();
    choose();
    fireEvent.change(widthField(), { target: { value: '12' } });
    expect(screen.getByText(/The floor takes the photo's shape/)).toHaveTextContent('12 m × 9 m');
  });

  it('a corner follows the pointer, and the floor follows the corner', () => {
    open();
    choose();
    drag(0, 100, 12); // a quarter of the way across, as far down as it was
    expect(at(0)[0]).toBeCloseTo(25, 5);
    expect(at(0)[1]).toBeCloseTo(4, 5);
    // the plan is wider than it was — from a quarter of the way across to 96% — and a little deeper, its
    // left side now on the slant: each side is read as the average of the two that run the same way
    expect(screen.getByText(/The floor takes the photo's shape/)).toHaveTextContent('24 m × 20.8 m');
  });

  it('moves a corner with the arrow keys: a pixel as the photo is shown, ten with Shift', () => {
    open();
    choose();
    fireEvent.keyDown(corner(0), { key: 'ArrowRight' });
    expect(at(0)[0]).toBeCloseTo(4.25, 5); // 64 px + 4 of the photo's
    fireEvent.keyDown(corner(0), { key: 'ArrowDown', shiftKey: true });
    expect(at(0)[1]).toBeCloseTo(7.33, 2); // 48 px + 40
    // and no further than the photo's edge
    fireEvent.keyDown(corner(3), { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(corner(3), { key: 'ArrowLeft', shiftKey: true });
    expect(at(3)[0]).toBe(0);
  });

  it('puts the corners on the photo’s edges for “Whole photo”', () => {
    open();
    choose();
    fireEvent.click(screen.getByRole('button', { name: 'Whole photo' }));
    expect([at(0), at(2)].map((c) => c.map(Math.round))).toEqual([[0, 0], [100, 100]]);
  });

  it('says when two corners are too close together, and will not trace until they are apart', () => {
    open();
    choose();
    drag(2, 385, 5); // bottom right dragged up beside top right
    expect(screen.getByRole('alert')).toHaveTextContent('two of them are too close together.');
    expect(traceButton()).toBeDisabled();
    drag(2, 385, 290);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(traceButton()).toBeEnabled();
  });

  it('says when the corners cross each other', () => {
    open();
    choose();
    drag(2, 100, 290); // bottom right over to the bottom left…
    drag(3, 385, 290); // …and bottom left over to the bottom right
    expect(screen.getByRole('alert')).toHaveTextContent('The corners cross each other');
    expect(traceButton()).toBeDisabled();
  });

  it('a photo the browser cannot open says so', () => {
    open();
    const img = choose();
    fireEvent.error(img);
    expect(screen.getByRole('alert')).toHaveTextContent('That photo could not be opened.');
  });

  it('“Choose another” goes back to asking, with nothing of the first kept', () => {
    open();
    choose();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another' }));
    expect(chooseButton()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /corner of the plan/ })).toBeNull();
  });
});

describe('traced', () => {
  it('the plan alone goes to the map as a PNG, with the floor it makes', async () => {
    canvas.picture((x) => (x < 800 ? RED : BLUE)); // red on the left of the photo, blue on the right
    const { onTrace } = open();
    choose();
    planOnADesk();
    fireEvent.click(traceButton());
    await waitFor(() => expect(onTrace).toHaveBeenCalledTimes(1));
    const [file, size] = onTrace.mock.calls[0];
    expect([file.name, file.type]).toEqual(['floor-plan.png', 'image/png']);
    expect(size).toEqual({ width_m: 24, height_m: 18 });
    // only what lies between the corners, straight: the photo's left half in the plan's left half
    expect(canvas.painted.map((p) => [p.width, p.height])).toEqual([[800, 600]]);
    expect(pixel(canvas.painted[0], 100, 300)).toEqual(RED);
    expect(pixel(canvas.painted[0], 700, 300)).toEqual(BLUE);
    expect(file.size).toBe(800 * 600 * 4); // every pixel of it: RGBA, rows from the top
  });

  it('a photo larger than an upload keeps is read at the size it is kept, and traced the same', async () => {
    canvas.picture((x) => (x < 1024 ? RED : BLUE)); // red on the left of the photo as it is kept, blue on the right
    const { onTrace } = open();
    choose(photoFile('big.jpg', 'image/jpeg'), { width: 4000, height: 3000 }); // shown at a tenth of itself
    planOnADesk();
    fireEvent.click(traceButton());
    await waitFor(() => expect(onTrace).toHaveBeenCalledTimes(1));
    // the plan, 2000 × 1500 px in the photo, at the 2048 the upload keeps the photo's long side to
    expect(canvas.painted.map((p) => [p.width, p.height])).toEqual([[1024, 768]]);
    expect(pixel(canvas.painted[0], 100, 400)).toEqual(RED);
    expect(pixel(canvas.painted[0], 900, 400)).toEqual(BLUE);
  });

  it('a floor with things on it keeps its size: the width is not asked, and no size is given', async () => {
    canvas.picture(() => RED);
    const { onTrace } = open({ floorIsDrawn: true });
    choose();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getByText(/keeps its size/)).toHaveTextContent('24 m × 16 m');
    fireEvent.click(traceButton());
    await waitFor(() => expect(onTrace).toHaveBeenCalledTimes(1));
    expect(onTrace.mock.calls[0][1]).toBeNull();
  });

  it('while it works the dialog stays put; done, closing is left to the map', async () => {
    canvas.picture(() => RED);
    let finish!: () => void;
    const { onTrace, onClose } = open({ onTrace: vi.fn(() => new Promise<void>((done) => { finish = done; })) });
    choose();
    fireEvent.click(traceButton());
    await waitFor(() => expect(onTrace).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    finish();
  });

  it('a photo that could not be put under the floor is said, and the dialog can be used again', async () => {
    canvas.picture(() => RED);
    const { onClose } = open({ onTrace: vi.fn(async () => { throw new Error('The upload was refused.'); }) });
    choose();
    fireEvent.click(traceButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The upload was refused.'));
    expect(traceButton()).toBeEnabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lets the photo's address go: the one before it when another is chosen, the last one when it closes", () => {
    const { unmount } = render(<PlanPhotoModal floor={floor} floorIsDrawn={false} onTrace={async () => {}} onClose={() => {}} />);
    choose();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another' }));
    choose(photoFile('second.jpg'));
    expect(addresses.made).toHaveLength(2);
    expect(addresses.gone).toEqual(addresses.made.slice(0, 1));
    unmount();
    expect(addresses.gone).toEqual(addresses.made);
  });
});
