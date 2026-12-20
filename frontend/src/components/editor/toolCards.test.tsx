/** The editor's tool rail and the two cards beside the map: what each offers, and when. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapElement, RectElement, Store } from '../../types';
import { EditorControlsCard } from './ControlsCard';
import { EditorTopBar } from './EditorTopBar';
import { EditorToolRail } from './ToolRail';
import { Transform3DCard } from './Transform3DCard';
import type { Floor } from '../../types';

const store: Store = {
  id: 's1', owner_id: 'u1', name: 'Shop', slug: 'shop', address: '', description: '', phone: '', website: '', hours: '', logo_url: '',
  is_public: false, plan: 'free', created_at: '', updated_at: '',
};

type RailProps = Parameters<typeof EditorToolRail>[0];

/** The rail as the editor stands in 2D with nothing selected, `over` on top of that. */
function rail(over: Partial<RailProps> = {}) {
  const calls = { onTool: vi.fn(), onTransform3d: vi.fn(), onLocked: vi.fn(), onPickFilter: vi.fn(), onDelete: vi.fn(), onMultiSelect: vi.fn(), multiSelect: false };
  const view = render(<EditorToolRail
    store={store} tool="select" view3d={false} canMap hasSelection={false} transform3d={false}
    locked={false} pickFilter="all" {...calls} {...over}
  />);
  return { ...calls, ...view };
}

afterEach(() => {
  cleanup();
});

describe('the tool rail', () => {
  it('in 2D it offers every tool, in the store\'s own words, and choosing one says which', () => {
    const { onTool } = rail({ store: { ...store, kind: 'library' } });
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Select', 'Stack', 'Wall', 'Aisle / Zone', 'Entrance', 'Interest points', 'Add label', expect.stringContaining('Add item group'), 'Delete the selected element', 'Lock', 'Select structures and labels', 'Select items', 'Select multiple']);
    fireEvent.click(screen.getByRole('button', { name: 'Stack' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add label' }));
    expect(onTool.mock.calls).toEqual([['shelf'], ['label']]);
  });

  it('B17: Select multiple is offered in 2D alone, under Select — and pressing it says which way it goes', () => {
    const off = rail();
    expect(screen.getByRole('button', { name: 'Select multiple' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Select multiple' }));
    expect(off.onMultiSelect).toHaveBeenCalledWith(true);
    cleanup();
    const on = rail({ multiSelect: true });
    fireEvent.click(screen.getByRole('button', { name: 'Select multiple' }));
    expect(on.onMultiSelect).toHaveBeenCalledWith(false);
    cleanup();
    rail({ view3d: true, multiSelect: true });
    expect(screen.queryByRole('button', { name: 'Select multiple' })).toBeNull();
    cleanup();
    rail({ tool: 'shelf' });
    expect(screen.queryByRole('button', { name: 'Select multiple' })).toBeNull();
  });

  it('the add-item tool says what it asks for: a click on a fixture of this kind of place', () => {
    rail({ store: { ...store, kind: 'warehouse' } });
    expect(screen.getByRole('button', { name: /Add item group — click a rack to add it/ })).toBeInTheDocument();
  });

  it('in 3D only Select stays — the drawing tools are 2D — and the transform toggle takes their place', () => {
    rail({ view3d: true, hasSelection: true });
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wall' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add label' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Transform — rotate and resize the selected fixture' })).toBeInTheDocument();
  });

  it('whoever may only look gets Select alone, in 2D as well', () => {
    rail({ canMap: false });
    expect(screen.queryByRole('button', { name: 'Wall' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Shelf' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add label' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument();
  });

  it('Delete needs a selection; so does the transform toggle', () => {
    rail({ view3d: true });
    expect(screen.getByRole('button', { name: 'Delete the selected element' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Transform — rotate and resize the selected fixture' })).toBeDisabled();
  });

  it('what a click picks up is asked only under Select, and each says what it picks up', () => {
    rail({ tool: 'shelf' });
    expect(screen.queryByRole('button', { name: 'Select items' })).toBeNull();
    cleanup();
    const { onPickFilter } = rail();
    const structures = screen.getByRole('button', { name: 'Select structures and labels' });
    expect(structures).toHaveAttribute('data-tip', 'Select: Structures + Labels');
    expect(screen.getByRole('button', { name: 'Select items' })).toHaveAttribute('data-tip', 'Select: Items');
    fireEvent.click(structures);
    expect(onPickFilter).toHaveBeenCalledWith('all');
  });

  it('the lock toggle says what it will do next — and the rail has no show/hide labels toggle', () => {
    const first = rail();
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(first.onLocked).toHaveBeenCalledTimes(1);
    first.unmount();
    rail({ locked: true });
    expect(screen.getByRole('button', { name: 'Unlock' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Hide labels' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show labels' })).toBeNull();
  });
});

describe('the editor’s top bar', () => {
  const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground floor', level: 0, width_m: 20, height_m: 10, background_url: '' };
  function bar(over: Partial<Parameters<typeof EditorTopBar>[0]> = {}) {
    const calls = {
      onSwitchFloor: vi.fn(), onFloorCreated: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onDuplicate: vi.fn(), onRecenter: vi.fn(),
      onTogglePreview: vi.fn(), onExport: vi.fn(), onImport: vi.fn(), onTour: vi.fn(), onGlossary: vi.fn(), onRetrySave: vi.fn(),
    };
    render(
      <EditorTopBar
        store={store} tryMode={false} floors={[floor]} floorId="f1"
        count={{ past: 1, future: 0 }} undoLabel="set planogram length" hasSelection preview={false}
        saveState="saved"
        {...calls}
        {...over}
      />
    );
    return calls;
  }
  const button = (name: string | RegExp) => screen.getByRole('button', { name });

  it('names what its glyph-only buttons do — on a phone they are glyphs alone, and the name is what is read', () => {
    bar();
    expect(button(/^Undo/)).toHaveAccessibleName('Undo: set planogram length');
    expect(button(/^Undo/)).toHaveTextContent('↩Undo: set planogram length');
    expect(button('Redo')).toBeDisabled();
    expect(button('Tutorial')).toHaveAccessibleName('Tutorial');
    expect(button('Glossary')).toHaveAccessibleName('Glossary');
    expect(button('Show map tools')).toHaveAttribute('aria-expanded', 'false');
  });

  it('carries the 2D / 3D switch when the page hands it one — it switches the view, and says when 3D is not to be had', () => {
    const onSwitch = vi.fn();
    bar({ view: { is3d: false, failed: false, onSwitch } });
    const view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('button', { name: '2D' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(view).getByRole('button', { name: '3D' }));
    expect(onSwitch).toHaveBeenCalledWith(true);
    cleanup();
    bar({ view: { is3d: true, failed: true, onSwitch: vi.fn() } });
    expect(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: '3D' })).toBeDisabled();
    expect(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: '3D' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('without one there is no switch in the bar; the controls card is the map tools menu’s to open, when the page offers it', () => {
    bar();
    expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
    expect(screen.queryByRole('button', { name: '⌨ Controls' })).toBeNull();
    cleanup();
    bar({ view: { is3d: false, failed: false, onSwitch: vi.fn() } });
    expect(screen.queryByRole('button', { name: '⌨ Controls' })).toBeNull();
    cleanup();
    const onControls = vi.fn();
    bar({ onControls });
    fireEvent.click(screen.getByRole('button', { name: '⌨ Controls' }));
    expect(onControls).toHaveBeenCalledTimes(1);
  });

  it('keeps its first line together — the store, its floors, Undo, Redo and the map tools — with the tools menu outside it, free to take a line of its own', () => {
    bar();
    const line = document.querySelector('.editor-top > .bar-line') as HTMLElement;
    expect(line.querySelector('.store-name')).toHaveTextContent(store.name);
    expect(within(line).getByRole('button', { name: 'Ground floor' })).toBeInTheDocument();
    expect(line.contains(button(/^Undo/))).toBe(true);
    expect(line.contains(button('Redo'))).toBe(true);
    expect(line.contains(button('Show map tools'))).toBe(true);
    // on a phone the line stays one line whatever the names; the menu opens below it
    expect(line.querySelector('.map-tools')).toBeNull();
    expect(document.querySelector('.editor-top > .bar-line + .map-tools')).not.toBeNull();
    // the way to one more floor is told apart from the floors it lists
    const add = line.querySelector('button.floor-add');
    expect(add).toHaveClass('floor-tab');
    expect(add).toHaveAttribute('title', 'Add floor');
  });
});

describe('the controls card', () => {
  it('lists what the mouse and keys do in the view that is open, and closes', () => {
    const onClose = vi.fn();
    const { rerender } = render(<EditorControlsCard view3d={false} onClose={onClose} />);
    const card = () => screen.getByRole('dialog', { name: 'Editor controls' });
    expect(card()).toHaveTextContent('2D controls');
    expect(card()).toHaveTextContent('Cmd/Ctrl+Z');
    expect(card()).not.toHaveTextContent('orbit');
    rerender(<EditorControlsCard view3d onClose={onClose} />);
    expect(card()).toHaveTextContent('3D controls');
    expect(card()).toHaveTextContent('Drag empty spaceorbit');
    fireEvent.click(screen.getByRole('button', { name: 'Close controls' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the 3D transform card', () => {
  /** a shelf 4 m by 1 m from (0, 0), turned 10° */
  const shelf = (rot = 10): RectElement => ({
    id: 's', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 0, y: 0, w: 4, h: 1, rot }, label: 'Dairy', color: '', meta: '{}', z_index: 1,
  });
  const card = (element: MapElement) => {
    const onRotate = vi.fn();
    const onResize = vi.fn();
    render(<Transform3DCard element={element as RectElement} onRotate={onRotate} onResize={onResize} />);
    return { onRotate, onResize };
  };

  it('names the fixture and shows its turn as the one turn round, 0–359°', () => {
    card(shelf(370));
    expect(screen.getByText('Transform · Dairy')).toBeInTheDocument();
    expect(screen.getByText('10°')).toBeInTheDocument();
  });

  it('the quarter-turn buttons turn the fixture — one change each', () => {
    const { onRotate } = card(shelf());
    fireEvent.click(screen.getByRole('button', { name: '↺' }));
    fireEvent.click(screen.getByRole('button', { name: '↻' }));
    expect(onRotate.mock.calls).toEqual([[-80], [100]]);
  });

  it('a drag of the slider is one turn in the history: it begins, streams, and is filed once when the pointer is let go of', () => {
    const { onRotate } = card(shelf());
    const slider = screen.getByRole('slider');
    fireEvent.change(slider, { target: { value: '45' } });
    fireEvent.change(slider, { target: { value: '50' } });
    fireEvent.pointerUp(window);
    expect(onRotate.mock.calls).toEqual([[45, 'begin'], [50, 'live'], [50, 'push']]);
  });

  it('a width or depth typed in is one resize, filed when the field is left; one too small or half-typed is ignored', () => {
    const { onResize } = card(shelf());
    const [width, depth] = screen.getAllByRole('spinbutton');
    fireEvent.change(width!, { target: { value: '6' } });
    fireEvent.keyUp(window); // a key goes up after every character: that is not leaving the field
    fireEvent.focusOut(window);
    fireEvent.change(depth!, { target: { value: '2' } });
    fireEvent.focusOut(window);
    fireEvent.change(width!, { target: { value: '0.05' } });
    fireEvent.change(depth!, { target: { value: '' } });
    expect(onResize.mock.calls).toEqual([[6, 1, 'begin'], [6, 1, 'push'], [4, 2, 'begin'], [4, 2, 'push']]);
  });
});
