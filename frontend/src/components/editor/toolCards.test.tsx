/** The editor's tool rail and the two cards beside the map: what each offers, and when. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapElement, RectElement, Store } from '../../types';
import { EditorControlsCard } from './ControlsCard';
import { EditorToolRail } from './ToolRail';
import { Transform3DCard } from './Transform3DCard';

const store: Store = {
  id: 's1', owner_id: 'u1', name: 'Shop', slug: 'shop', address: '', description: '', phone: '', website: '', hours: '', logo_url: '',
  is_public: false, plan: 'free', created_at: '', updated_at: '',
};

type RailProps = Parameters<typeof EditorToolRail>[0];

/** The rail as the editor stands in 2D with nothing selected, `over` on top of that. */
function rail(over: Partial<RailProps> = {}) {
  const calls = { onTool: vi.fn(), onTransform3d: vi.fn(), onHideLabels: vi.fn(), onLocked: vi.fn(), onPickFilter: vi.fn(), onDelete: vi.fn() };
  const view = render(<EditorToolRail
    store={store} tool="select" view3d={false} canMap hasSelection={false} transform3d={false}
    hideLabels={false} locked={false} pickFilter="all" {...calls} {...over}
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
    expect(names).toEqual(['Select', 'Stack', 'Wall', 'Aisle / Zone', 'Entrance', 'Interest points', expect.stringContaining('Add item group'), 'Delete the selected element', 'Hide labels', 'Lock', 'Select structures', 'Select items']);
    fireEvent.click(screen.getByRole('button', { name: 'Stack' }));
    expect(onTool).toHaveBeenCalledWith('shelf');
  });

  it('the add-item tool says what it asks for: a click on a fixture of this kind of place', () => {
    rail({ store: { ...store, kind: 'warehouse' } });
    expect(screen.getByRole('button', { name: /Add item group — click a rack to add it/ })).toBeInTheDocument();
  });

  it('in 3D only Select stays — the drawing tools are 2D — and the transform toggle takes their place', () => {
    rail({ view3d: true, hasSelection: true });
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wall' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Transform — rotate and resize the selected fixture' })).toBeInTheDocument();
  });

  it('whoever may only look gets Select alone, in 2D as well', () => {
    rail({ canMap: false });
    expect(screen.queryByRole('button', { name: 'Wall' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Shelf' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument();
  });

  it('Delete needs a selection; so does the transform toggle', () => {
    rail({ view3d: true });
    expect(screen.getByRole('button', { name: 'Delete the selected element' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Transform — rotate and resize the selected fixture' })).toBeDisabled();
  });

  it('what a click picks up is asked only under Select', () => {
    rail({ tool: 'shelf' });
    expect(screen.queryByRole('button', { name: 'Select items' })).toBeNull();
  });

  it('the lock and label toggles say what they will do next', () => {
    const first = rail();
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide labels' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select items' }));
    expect(first.onLocked).toHaveBeenCalledTimes(1);
    expect(first.onHideLabels).toHaveBeenCalledTimes(1);
    expect(first.onPickFilter).toHaveBeenCalledWith('products');
    first.unmount();
    rail({ locked: true, hideLabels: true });
    expect(screen.getByRole('button', { name: 'Unlock' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Show labels' })).toHaveAttribute('aria-pressed', 'true');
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

  it('the slider and the quarter-turn buttons turn the fixture', () => {
    const { onRotate } = card(shelf());
    fireEvent.change(screen.getByRole('slider'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: '↺' }));
    fireEvent.click(screen.getByRole('button', { name: '↻' }));
    expect(onRotate.mock.calls).toEqual([[45], [-80], [100]]);
  });

  it('a width or depth typed in resizes the fixture; one too small or half-typed is ignored', () => {
    const { onResize } = card(shelf());
    const [width, depth] = screen.getAllByRole('spinbutton');
    fireEvent.change(width!, { target: { value: '6' } });
    fireEvent.change(depth!, { target: { value: '2' } });
    fireEvent.change(width!, { target: { value: '0.05' } });
    fireEvent.change(depth!, { target: { value: '' } });
    expect(onResize.mock.calls).toEqual([[6, 1], [4, 2]]);
  });
});
