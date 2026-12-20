/** The editor page in its sandbox form (no account — the map is kept on this
 *  device): what the page does with the parts under it. The hooks have their
 *  own tests; this is the wiring — the tools, the way back, the preview, and a
 *  floor plan as a photo. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import EditorPage from './EditorPage';
import { api } from '../api';
import { LocalSession } from '../localStore';
import type { MapElementRow, Product, PublicStorePayload } from '../types';
import { fitViewport } from '../lib/geometry';
import { fakeCanvas, fileAddresses, photoFile } from '../test/canvas';
import { choosePhoto, planOnADesk } from '../test/planPhoto';

const product = (id: string, name: string): Product => ({
  id, store_id: 'sandbox', category_id: null, name, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '',
});
/** A shelf 4 m long and 1 m deep with its corner at (x, 2). */
const row = (id: string, x: number, label: string): MapElementRow => ({
  id, floor_id: 'f1', type: 'shelf', shape: 'rect', label, color: '', meta: '{}', z_index: 0, geometry: JSON.stringify({ x, y: 2, w: 4, h: 1, rot: 0 }),
});

/** A corner shop: Dairy and Bread on its one floor, and Milk on Dairy. */
const shop = (): PublicStorePayload => ({
  store: {
    id: 's1', name: 'Corner Shop', slug: 'corner-shop', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 's1', name: 'Ground floor', level: 0, width_m: 20, height_m: 10, background_url: '' }],
  elements: [row('dairy', 0, 'Dairy'), row('bread', 6, 'Bread')],
  categories: [],
  products: [product('milk', 'Milk')],
  locations: [{ id: 'milk-pin', product_id: 'milk', floor_id: 'f1', x: 1, y: 2.5, rot: 0, meta: '{}' }],
});

/** The sandbox editor on a fresh copy of `from` — the shop above, unless another is given. */
async function open(from: PublicStorePayload = shop()) {
  const session = LocalSession.fromPublic(from);
  const view = render(
    <MemoryRouter>
      <EditorPage tryMode session={session} />
    </MemoryRouter>
  );
  await screen.findByRole('toolbar', { name: 'Map editing tools' });
  // The tools come up with the store, a moment before the map fits its floor: the fit is an effect of the
  // map's own and can still be pending here — under load it lands with the next event instead, and a test
  // that had read the view by then reads the unfitted one and draws somewhere else. Flush it first.
  await act(async () => {});
  return { session, ...view };
}

/** Narrow the outline's list to the elements matching `text`. */
const findInOutline = (text: string) => fireEvent.change(screen.getByPlaceholderText('Find elements…'), { target: { value: text } });
/** An element's row in the narrowed outline: its label, then its type. */
const outlineItem = (name: string) => screen.queryByRole('button', { name });
/** How many elements the outline says the floor has. */
const outlineCount = () => screen.getByRole('heading', { name: /^Outline ·/ }).textContent;
const undoButton = () => screen.getByRole('button', { name: /Undo/ });
const redoButton = () => screen.getByRole('button', { name: /Redo/ });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('storemap.tour.seen', '1'); // the tour has its own test below
  localStorage.setItem('storemap.view', '2d'); // the canvas map: jsdom has no WebGL
  // jsdom has no ResizeObserver, which the map sizes itself with
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // …and no canvas to draw on: the map is given no context, quietly
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as unknown as HTMLCanvasElement['getContext'];
});
/** The side panel asks the window whether this is a phone (a drawer there) — jsdom has no matchMedia. */
function aDesktop() {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: false, media: query, onchange: null })));
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the editor page', () => {
  it('opens on its map: the tools, the floor, and nothing yet to go back to', async () => {
    await open();
    expect(screen.getByRole('button', { name: 'Ground floor' })).toBeInTheDocument();
    expect(undoButton()).toBeDisabled();
    expect(redoButton()).toBeDisabled();
    expect(screen.getByText('sandbox', { selector: '.try-chip' })).toBeInTheDocument();
    expect(outlineCount()).toBe('Outline · 2 elements');
  });

  it('Delete takes the selected element off the map; Undo brings it back and Redo takes it off again', async () => {
    await open();
    findInOutline('Dair');
    fireEvent.click(outlineItem('Dairy shelf')!);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the selected element' }));
    // nothing is selected any more, so the outline is back in the Map tab
    expect(outlineCount()).toBe('Outline · 1 elements');
    expect(undoButton()).toBeEnabled();
    expect(undoButton()).toHaveTextContent('Undo: edit');
    fireEvent.click(undoButton());
    expect(outlineCount()).toBe('Outline · 2 elements');
    expect(redoButton()).toBeEnabled();
    fireEvent.click(redoButton());
    expect(outlineCount()).toBe('Outline · 1 elements');
    findInOutline('Bread');
    expect(outlineItem('Bread shelf')).toBeInTheDocument();
    expect(outlineItem('Dairy shelf')).toBeNull();
  });

  it('B17: a box over both shelves takes them together; Delete takes them all off, and one Undo brings them back', async () => {
    aDesktop();
    await open();
    const svg = document.querySelector('.map-wrap > svg')!;
    // where a point of the floor is on the canvas — read from the view the editor has fitted (it keeps edges
    // clear for its controls, so the plain fit is not it)
    const view = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(svg.querySelector('g[transform]')!.getAttribute('transform')!)!;
    const at = (x: number, y: number) => ({ clientX: Number(view![1]) + x * Number(view![3]), clientY: Number(view![2]) + y * Number(view![3]), pointerId: 1, button: 0, shiftKey: true });
    // a Shift-drag across the front of both shelves
    fireEvent.pointerDown(svg, at(-1, 1));
    fireEvent.pointerMove(svg, at(5, 3.5));
    fireEvent.pointerMove(svg, at(11, 3.5));
    expect(svg.querySelector('[data-marquee]')).not.toBeNull(); // the box is on the map while the pointer is down
    fireEvent.pointerUp(svg, at(11, 3.5));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' })); // the card's — the rail's is named in full
    expect(outlineCount()).toBe('Outline · 0 elements');
    expect(screen.queryByText('2 selected')).toBeNull();
    fireEvent.click(undoButton());
    expect(outlineCount()).toBe('Outline · 2 elements');
    findInOutline('Dair');
    expect(outlineItem('Dairy shelf')).toBeInTheDocument();
  });

  it('B17: the Select-multiple switch is a finger’s Shift — offered under Select alone, and off again when another tool is taken up', async () => {
    aDesktop();
    await open();
    const toggle = () => screen.getByRole('button', { name: 'Select multiple' });
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Add label' }));
    expect(screen.queryByRole('button', { name: 'Select multiple' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('Duplicate adds a copy beside the selected element and lands on the copy', async () => {
    await open();
    findInOutline('Bread');
    fireEvent.click(outlineItem('Bread shelf')!);
    expect(screen.getByLabelText('X (m)')).toHaveValue(6);
    fireEvent.click(screen.getByRole('button', { name: '⧉ Duplicate' }));
    // the copy stands half a metre down and right, and is the one selected now
    expect(screen.getByLabelText('X (m)')).toHaveValue(6.5);
    expect(undoButton()).toHaveTextContent('Undo: duplicate');
    fireEvent.click(screen.getByRole('button', { name: 'Delete element' })); // the panel's own delete: the copy's
    expect(outlineCount()).toBe('Outline · 2 elements');
    findInOutline('Bread');
    expect(outlineItem('Bread shelf')).toBeInTheDocument();
  });

  it('Ctrl+Z takes the last change back from the keyboard, and Ctrl+Shift+Z makes it again', async () => {
    await open();
    findInOutline('Dair');
    fireEvent.click(outlineItem('Dairy shelf')!);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the selected element' }));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(outlineCount()).toBe('Outline · 2 elements');
    fireEvent.keyDown(window, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(outlineCount()).toBe('Outline · 1 elements');
  });

  it("the sandbox's save log names each change", async () => {
    const { session } = await open();
    findInOutline('Bread');
    fireEvent.click(outlineItem('Bread shelf')!);
    fireEvent.click(screen.getByRole('button', { name: '⧉ Duplicate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete element' }));
    expect(session.log.map((entry) => entry.label)).toEqual(['duplicate', 'edit']);
  });

  it('a drag of the planogram’s Length slider is one step in the history: one entry to Undo, and Undo takes the whole drag back', async () => {
    const { session } = await open();
    // Milk is on Dairy: its pin's panel, in the Map tab, opens Dairy's planogram
    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    fireEvent.click(within(screen.getByRole('complementary')).getByTitle('Select — shows the group this item is in'));
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    fireEvent.click(screen.getByRole('button', { name: '▦ Edit planogram' }));
    const slider = screen.getByRole('dialog', { name: 'Dairy — planogram' }).querySelector('input[type="range"][min="0.5"]') as HTMLInputElement;
    const before = slider.value;
    fireEvent.change(slider, { target: { value: '5.0' } });
    fireEvent.change(slider, { target: { value: '6.0' } });
    fireEvent.change(slider, { target: { value: '7.0' } });
    fireEvent.pointerUp(window);
    expect(slider.value).toBe('7');
    expect(undoButton()).toHaveTextContent('Undo: set planogram length');
    // filed once for the whole drag — not once a tick
    expect(session.log.filter((entry) => entry.label === 'set planogram length')).toHaveLength(1);
    fireEvent.click(undoButton());
    expect(slider.value).toBe(before);
    expect(redoButton()).toBeEnabled();
    fireEvent.click(redoButton());
    expect(slider.value).toBe('7');
  });

  it('the shelf of a selected item group keeps the outline a hover gives it, until the group is no longer selected', async () => {
    const { container } = await open();
    /** the floor's fixtures drawn with the hover outline */
    const outlined = () => [...container.querySelectorAll('.map-wrap svg g > rect')].filter((r) => r.getAttribute('stroke') === '#e4572e').length;
    expect(outlined()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    fireEvent.click(within(screen.getByRole('complementary')).getByTitle('Select — shows the group this item is in'));
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(screen.getByRole('button', { name: 'Close pin panel' })).toBeInTheDocument();
    expect(outlined()).toBe(1); // Dairy — the shelf Milk's group is on
    fireEvent.click(screen.getByRole('button', { name: 'Close pin panel' }));
    expect(outlined()).toBe(0);
  });

  /** The shop with Cheddar beside the Milk on Dairy — a facing of Milk's group, not a pin of its own — and
   *  a loaf among the store's items that is on no shelf. */
  const withCheddar = (): PublicStorePayload => {
    const s = shop();
    s.products.push(product('cheese', 'Cheddar'), product('loaf', 'Bread Loaf'));
    s.locations = [
      { ...s.locations[0]!, meta: JSON.stringify({ shelfId: 'dairy', groupPin: true, pinW: 3, pinH: 0.3 }) },
      { id: 'cheese-facing', product_id: 'cheese', floor_id: 'f1', x: 2, y: 2.5, rot: 0, meta: JSON.stringify({ shelfId: 'dairy', groupOnly: true }) },
    ];
    return s;
  };
  /** Milk's group in hand on the Map tab, its panel open. */
  const openGroup = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    fireEvent.click(within(screen.getByRole('complementary')).getAllByTitle('Select — shows the group this item is in')[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    return screen.findByRole('listbox', { name: 'Items on this shelf' });
  };
  const groupRows = () => within(screen.getByRole('listbox', { name: 'Items on this shelf' })).getAllByRole('option').map((o) => o.textContent);

  it('B18: an item is taken off its shelf from the group panel — its facings there go, it stays an item of the store, and the group’s pin goes on to another member', async () => {
    aDesktop();
    const { session } = await open(withCheddar());
    await openGroup();
    expect(groupRows()).toEqual(['Milk◎', 'Cheddar◎']);
    fireEvent.click(screen.getByRole('button', { name: 'Take Milk off this shelf' }));
    await waitFor(async () => {
      const { products, locations } = await session.storeFull();
      expect(locations.map((l) => l.product_id)).toEqual(['cheese']);
      expect(products.map((p) => p.name).sort()).toEqual(['Bread Loaf', 'Cheddar', 'Milk']); // Milk is still an item of the store
    });
    // the panel stays on the group, by its other member now: the pin went on to Cheddar
    expect(screen.getByRole('button', { name: 'Close pin panel' })).toBeInTheDocument();
    await waitFor(() => expect(groupRows()).toEqual(['Cheddar◎']));
    fireEvent.click(screen.getByRole('button', { name: 'Take Cheddar off this shelf' }));
    await waitFor(async () => expect((await session.storeFull()).locations).toEqual([]));
    expect(screen.queryByRole('button', { name: 'Close pin panel' })).toBeNull(); // the group went with its last item
    expect((await session.storeFull()).products.map((p) => p.name).sort()).toEqual(['Bread Loaf', 'Cheddar', 'Milk']); // the items all remain
  });

  it('B18: a facing the server keeps stays on the shelf — the panel does not lose what is still there', async () => {
    aDesktop();
    const { session } = await open(withCheddar());
    vi.spyOn(session, 'deleteLocation').mockRejectedValue(new Error('Location not found'));
    await openGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Take Cheddar off this shelf' }));
    await waitFor(() => expect(session.deleteLocation).toHaveBeenCalledWith('cheese-facing'));
    expect(groupRows()).toEqual(['Milk◎', 'Cheddar◎']);
  });

  it('B18: on a shelf whose facings carry no group pin, the panel still stays on the shelf — by its other item', async () => {
    aDesktop();
    const plain = withCheddar();
    // neither facing is flagged as the group's pin: they are two facings that share a shelf
    plain.locations = plain.locations.map((l) => ({ ...l, meta: JSON.stringify({ shelfId: 'dairy' }) }));
    const { session } = await open(plain);
    await openGroup();
    expect(groupRows()).toEqual(['Milk◎', 'Cheddar◎']);
    fireEvent.click(screen.getByRole('button', { name: 'Take Milk off this shelf' }));
    await waitFor(async () => expect((await session.storeFull()).locations.map((l) => l.product_id)).toEqual(['cheese']));
    await waitFor(() => expect(groupRows()).toEqual(['Cheddar◎']));
    expect(screen.getByRole('heading', { name: /Cheddar/ })).toBeInTheDocument(); // the panel is on the shelf's other item now
  });

  it('B18: “Item already in this store” puts one of the store’s own items on the shelf, through the picker the planogram uses', async () => {
    aDesktop();
    const { session } = await open(withCheddar());
    await openGroup();
    fireEvent.click(screen.getByRole('button', { name: '＋ Item already in this store' }));
    const picker = within(await screen.findByRole('dialog', { name: 'Add item to this shelf' }));
    expect(picker.queryByRole('option', { name: 'Milk' })).toBeNull(); // what the shelf already holds is not offered again
    fireEvent.click(picker.getByRole('option', { name: 'Bread Loaf' }));
    await waitFor(async () => {
      const { locations } = await session.storeFull();
      expect(locations.map((l) => l.product_id).sort()).toEqual(['cheese', 'loaf', 'milk']);
    });
    expect(screen.queryByRole('dialog', { name: 'Add item to this shelf' })).toBeNull();
    // the group stays in hand, the item now among those it lists
    await waitFor(() => expect(groupRows()).toEqual(['Milk◎', 'Cheddar◎', 'Bread Loaf◎']));
  });

  it('B18: editing an item from the group panel opens that item’s own form in the Items tab', async () => {
    aDesktop();
    await open(withCheddar());
    await openGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cheddar' }));
    expect(await screen.findByRole('dialog', { name: 'Edit product' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Organic Whole Milk 1L')).toHaveValue('Cheddar'); // the item itself, not a new one
  });

  it('Add label puts words on the map: the label lands selected, its text field ready for them, and it is listed under Labels', async () => {
    aDesktop();
    const { session, container } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Add label' }));
    // a press on the floor at (5, 5) — where the editor's own fit puts it on the canvas
    const { scale, tx, ty } = fitViewport(20, 10, 800, 600);
    const svg = container.querySelector('.map-wrap > svg')!;
    const press = (x: number, y: number) => {
      fireEvent.pointerDown(svg, { clientX: tx + x * scale, clientY: ty + y * scale, pointerId: 1, button: 0 });
      fireEvent.pointerUp(svg, { clientX: tx + x * scale, clientY: ty + y * scale, pointerId: 1, button: 0 });
    };
    press(5, 5);
    const field = screen.getByLabelText('Text') as HTMLInputElement;
    // nothing to do with a label until it is named: its field takes the keyboard.
    // The press that placed it has a default of its own that a browser runs
    // after this (the focus goes to the map), so the field waits a frame
    await waitFor(() => expect(field).toHaveFocus());
    // a finger's tap goes on after its pointer is up: the mouse-down of the
    // click it makes takes the focus — the field takes it back once it has
    field.blur();
    fireEvent.click(window);
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'Selected Label' })).toBeInTheDocument();
    expect(svg.textContent).toContain('Label'); // its placeholder, where it stands
    expect(screen.queryByRole('heading', { name: /^Outline ·/ })).toBeNull(); // the panel shows the label, not the outline
    fireEvent.change(field, { target: { value: 'Cafe seating' } });
    expect(svg.textContent).toContain('Cafe seating');
    // the tool stays in hand: a second label can go straight down
    expect(screen.getByRole('button', { name: 'Add label' })).toHaveClass('active');
    // back in Select, a click on empty floor puts the selection down: the outline lists it with the labels
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    press(16, 8);
    expect(outlineCount()).toBe('Outline · 3 elements');
    expect(outlineItem('Cafe seating label')).toBeNull(); // the group is shut until asked for
    // the outline's own group, "Labels" with its count (not the map's key, "Labels by zoom" — A16)
    fireEvent.click(screen.getByRole('button', { name: /^Labels(?! by zoom)/ }));
    expect(outlineItem('Cafe seating label')).toBeInTheDocument();
    expect(session.log.map((entry) => entry.label)).toEqual(['edit', 'edit']);
  });

  it('Ctrl+Z while the planogram’s Length slider still holds the focus is the editor’s undo: the drag goes back at once', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    fireEvent.click(within(screen.getByRole('complementary')).getByTitle('Select — shows the group this item is in'));
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    fireEvent.click(screen.getByRole('button', { name: '▦ Edit planogram' }));
    const slider = screen.getByRole('dialog', { name: 'Dairy — planogram' }).querySelector('input[type="range"][min="0.5"]') as HTMLInputElement;
    const before = slider.value;
    fireEvent.change(slider, { target: { value: '9.5' } });
    fireEvent.pointerUp(window);
    expect(slider.value).toBe('9.5');
    // a slider has no text of its own to undo: the key is not kept from the editor
    fireEvent.keyDown(slider, { key: 'z', ctrlKey: true });
    expect(slider.value).toBe(before);
    // …and so is the way on again
    fireEvent.keyDown(slider, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(slider.value).toBe('9.5');
    // a field being typed in keeps its keys: nothing of the editor's goes back from one
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Dairy — planogram' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close pin panel' }));
    const find = screen.getByPlaceholderText('Find elements…');
    fireEvent.change(find, { target: { value: 'Dai' } });
    fireEvent.keyDown(find, { key: 'z', ctrlKey: true });
    expect(find).toHaveValue('Dai');
    expect(undoButton()).toHaveTextContent('Undo: set planogram length');
  });

  it('the controls card opens over the map and closes — from the button beside the view switch, or from the map tools menu, where a phone has it', async () => {
    await open();
    // the map's own button, and the tools menu's for a phone: the stylesheet shows one of them
    const [inMenu, overMap] = screen.getAllByRole('button', { name: '⌨ Controls' }) as [HTMLElement, HTMLElement];
    expect(inMenu.closest('.map-tools')).not.toBeNull();
    expect(overMap.closest('.map-tools')).toBeNull();
    fireEvent.click(overMap);
    expect(screen.getByRole('dialog', { name: 'Editor controls' })).toHaveTextContent('2D controls');
    fireEvent.click(screen.getByRole('button', { name: 'Close controls' }));
    expect(screen.queryByRole('dialog', { name: 'Editor controls' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show map tools' }));
    fireEvent.click(inMenu);
    expect(screen.getByRole('dialog', { name: 'Editor controls' })).toHaveTextContent('2D controls');
  });

  it("the tour offers itself on a device's first visit, and not again once skipped", async () => {
    localStorage.removeItem('storemap.tour.seen');
    const first = render(
      <MemoryRouter>
        <EditorPage tryMode session={LocalSession.fromPublic(shop())} />
      </MemoryRouter>
    );
    await screen.findByRole('dialog', { name: 'Editor tour' });
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(localStorage.getItem('storemap.tour.seen')).toBe('1');
    first.unmount();
    await open();
    expect(screen.queryByRole('dialog', { name: 'Editor tour' })).toBeNull();
  });
});

describe('the editor page — the shopper view in its place', () => {
  it('Preview stands the shopper view in for the editor, and Back to editor returns to it', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: '▶ Preview' }));
    expect(await screen.findByText(/Preview — this is exactly what shoppers see/)).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toBeInTheDocument(); // the shopper's search
    fireEvent.click(screen.getByRole('button', { name: '◀ Back to editor' }));
    expect(screen.getByRole('toolbar', { name: 'Map editing tools' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('a store that cannot be opened says so, and offers the way back', async () => {
    vi.spyOn(api, 'storeFull').mockRejectedValue(new Error('You do not have access to this store'));
    render(
      <MemoryRouter initialEntries={['/stores/s1']}>
        <Routes>
          <Route path="/stores/:storeId" element={<EditorPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Could not open this store')).toBeInTheDocument();
    expect(screen.getByText('You do not have access to this store')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute('href', '/dashboard');
  });
});

describe('the editor page — a floor plan as a photo (B11)', () => {
  // the photo small (the plan on the desk 200 × 150 px): these tests are about where it goes, not its pixels —
  // and a photo of real size takes long enough to encode that the map's answer can be late
  const small = { width: 400, height: 300 };
  let canvas: ReturnType<typeof fakeCanvas>;
  beforeEach(() => {
    // the dialog straightens the photo on a canvas, and shows it from an address
    canvas = fakeCanvas();
    fileAddresses();
  });
  afterEach(() => {
    canvas.restore();
    vi.unstubAllGlobals();
  });

  /** A blank map: one empty floor, 24 m × 16 m. */
  async function openBlank(askForPhoto = false) {
    const session = LocalSession.blank();
    const view = render(
      <MemoryRouter>
        <EditorPage tryMode session={session} askForPhoto={askForPhoto} />
      </MemoryRouter>
    );
    await screen.findByRole('toolbar', { name: 'Map editing tools' });
    return { session, ...view };
  }
  /** The photo as the map draws it: under the grid, stretched to the floor. */
  const photoOnMap = (container: HTMLElement) => container.querySelector('.map-wrap > svg image');
  const traceBar = () => screen.getByRole('group', { name: 'Floor plan photo' });
  /** The plan on a desk traced through the dialog, from the empty floor's offer. */
  async function trace() {
    fireEvent.click(screen.getByRole('button', { name: 'Trace a photo' }));
    await screen.findByRole('dialog', { name: 'Trace a photo' });
    choosePhoto(photoFile(), small);
    planOnADesk();
    fireEvent.click(screen.getByRole('button', { name: 'Trace over it' }));
    return screen.findByRole('group', { name: 'Floor plan photo' });
  }

  it('an empty floor offers the two ways to begin; “Start drawing” picks up the shelf tool and puts the offer away', async () => {
    await openBlank();
    expect(screen.getByRole('group', { name: 'Begin your map' })).toHaveTextContent(/Start drawing.*Trace a photo/);
    fireEvent.click(screen.getByRole('button', { name: 'Start drawing' }));
    expect(screen.queryByRole('group', { name: 'Begin your map' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Shelf' })).toHaveClass('active');
  });

  it('a floor with things on it has nothing to begin', async () => {
    await open();
    expect(screen.queryByRole('group', { name: 'Begin your map' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Floor plan photo' })).toBeNull();
  });

  it('traced, the photo lies under the grid and the floor takes the plan’s shape, with the shelf tool in hand to draw over it', async () => {
    const { session, container } = await openBlank();
    await trace();
    expect(screen.queryByRole('dialog', { name: 'Trace a photo' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Begin your map' })).toBeNull();
    const { floors } = await session.storeFull();
    expect([floors[0].width_m, floors[0].height_m]).toEqual([24, 18]); // the plan was four parts wide to three
    expect(floors[0].background_url).toMatch(/^data:image\/png;base64,/); // the plan alone, straightened
    const photo = photoOnMap(container)!;
    expect(photo.getAttribute('href')).toBe(floors[0].background_url);
    expect([photo.getAttribute('width'), photo.getAttribute('height')]).toEqual(['24', '18']);
    expect(screen.getByRole('button', { name: 'Shelf' })).toHaveClass('active');
    // a floor of a new shape is brought back into view, whole — on the render after it changes (the canvas is
    // the 800 × 600 a map starts as)
    const view = fitViewport(24, 18, 800, 600);
    await waitFor(() =>
      expect(photo.parentElement).toHaveAttribute('transform', `translate(${view.tx} ${view.ty}) scale(${view.scale})`)
    );
  });

  it('over the photo: how much of it shows, hidden and shown again as it was, and taken off for good', async () => {
    const { session, container } = await openBlank();
    await trace();
    fireEvent.change(within(traceBar()).getByLabelText('How much of the photo shows'), { target: { value: '0.5' } });
    expect(photoOnMap(container)).toHaveAttribute('opacity', '0.5');
    fireEvent.click(within(traceBar()).getByRole('button', { name: 'Hide' }));
    // not drawn at all: the floor is its own surface again
    expect(photoOnMap(container)).toBeNull();
    expect(container.querySelector('.map-wrap > svg rect')).toHaveAttribute('fill', 'var(--map-floor)');
    fireEvent.click(within(traceBar()).getByRole('button', { name: 'Show' }));
    expect(photoOnMap(container)).toHaveAttribute('opacity', '0.5');
    // off for good — asked first. What was drawn over it is the floor's own and stays
    vi.stubGlobal('confirm', vi.fn(() => false));
    fireEvent.click(within(traceBar()).getByRole('button', { name: 'Remove' }));
    expect(traceBar()).toBeInTheDocument();
    vi.mocked(confirm).mockReturnValue(true);
    fireEvent.click(within(traceBar()).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Floor plan photo' })).toBeNull());
    expect(photoOnMap(container)).toBeNull();
    expect((await session.storeFull()).floors[0].background_url).toBe('');
  });

  it('a photo put in the place of another shows at full strength, whatever the one before was set to', async () => {
    const { container } = await openBlank();
    await trace();
    fireEvent.click(within(traceBar()).getByRole('button', { name: 'Hide' }));
    expect(photoOnMap(container)).toBeNull();
    // another photo, from the floor’s own section
    fireEvent.click(screen.getByRole('button', { name: 'Replace photo' }));
    await screen.findByRole('dialog', { name: 'Trace a photo' });
    choosePhoto(photoFile('second.jpg'), small);
    fireEvent.click(screen.getByRole('button', { name: 'Trace over it' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Trace a photo' })).toBeNull());
    expect(photoOnMap(container)).toHaveAttribute('opacity', '0.95');
  });

  it('a floor with things on it keeps its size — the photo is stretched to it — and its photo is changed from the floor’s own section', async () => {
    const { session } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Trace a photo…' })); // the Map tab, the floor's section
    await screen.findByRole('dialog', { name: 'Trace a photo' });
    choosePhoto(photoFile(), small);
    expect(screen.getByText(/keeps its size/)).toHaveTextContent('20 m × 10 m');
    planOnADesk();
    fireEvent.click(screen.getByRole('button', { name: 'Trace over it' }));
    await screen.findByRole('group', { name: 'Floor plan photo' });
    const { floors } = await session.storeFull();
    expect([floors[0].width_m, floors[0].height_m]).toEqual([20, 10]);
    expect(floors[0].background_url).toMatch(/^data:image\/png;base64,/);
    // the section now offers another photo in its place, or none
    fireEvent.click(screen.getByRole('button', { name: 'Replace photo' }));
    expect(screen.getByRole('dialog', { name: 'Trace a photo' })).toBeInTheDocument();
  });

  it("sent by the start screen, the dialog is open already; the tour keeps out of its way for that visit, and is not marked seen", async () => {
    localStorage.removeItem('storemap.tour.seen');
    await openBlank(true);
    expect(screen.getByRole('dialog', { name: 'Trace a photo' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Editor tour' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Begin your map' })).toBeNull(); // the dialog is the way in, for now
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Trace a photo' })).toBeNull();
    expect(localStorage.getItem('storemap.tour.seen')).toBeNull();
    expect(screen.getByRole('group', { name: 'Begin your map' })).toBeInTheDocument();
  });

  it('on a first visit the tour goes first: the offer waits until it is done', async () => {
    localStorage.removeItem('storemap.tour.seen');
    await openBlank();
    await screen.findByRole('dialog', { name: 'Editor tour' });
    expect(screen.queryByRole('group', { name: 'Begin your map' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(screen.getByRole('group', { name: 'Begin your map' })).toBeInTheDocument();
  });
});
