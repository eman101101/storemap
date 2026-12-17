/** The map panel for a selected place: what it shows a text label, and how a
 *  point of interest with a marker becomes one — and stops being one. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ElementPanel } from './ElementPanel';
import { parseElement, type Floor, type MapElement } from '../../types';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' };

/** A place at (5, 5): a point of interest, an entrance, or a text label (`textOnly`). */
const place = (type: MapElement['type'], label: string, meta: Record<string, unknown> = {}): MapElement =>
  parseElement({
    id: 'p', floor_id: 'f1', type, shape: 'point', geometry: JSON.stringify({ x: 5, y: 5 }), label, color: '', meta: JSON.stringify(meta), z_index: 0,
  });

/** The panel for `el`: what it handed back for each change. */
function panel(el: MapElement) {
  const onChange = vi.fn();
  render(<ElementPanel el={el} floor={floor} elements={[el]} onChange={onChange} onDelete={vi.fn()} onDuplicate={vi.fn()} />);
  /** the element as the panel's last change left it */
  const last = () => onChange.mock.lastCall![0][0] as MapElement;
  return { onChange, last };
}
const metaOf_ = (el: MapElement) => JSON.parse(el.meta) as Record<string, unknown>;

afterEach(() => cleanup());

describe('the element panel — a text label', () => {
  it('is "Selected Label": its words to edit, with no marker of its own to hide', () => {
    panel(place('poi', 'Cafe seating', { textOnly: true }));
    expect(screen.getByRole('heading', { name: 'Selected Label' })).toBeInTheDocument();
    expect(screen.getByLabelText('Text')).toHaveValue('Cafe seating');
    expect(screen.queryByRole('button', { name: 'Hide label' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Make it a label/ })).toBeNull();
  });

  it('turned into a marker — a door, say — keeps its words and loses the label', () => {
    const { last } = panel(place('poi', 'Cafe seating', { textOnly: true, labelScale: 1.4 }));
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'entrance' } });
    expect(last()).toMatchObject({ type: 'entrance', label: 'Cafe seating' });
    expect(metaOf_(last())).toEqual({ labelScale: 1.4 }); // the rest of its settings stay
  });

  it('typing its words changes nothing else about it', () => {
    const { last } = panel(place('poi', '', { textOnly: true }));
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Customer service' } });
    expect(last()).toMatchObject({ type: 'poi', label: 'Customer service' });
    expect(metaOf_(last())).toEqual({ textOnly: true });
  });
});

describe('the element panel — a point of interest with a marker', () => {
  it('can be made a label: the name stays, the marker goes', () => {
    const { last } = panel(place('poi', 'Photo desk'));
    fireEvent.click(screen.getByRole('button', { name: 'T Make it a label' }));
    expect(last()).toMatchObject({ type: 'poi', label: 'Photo desk' });
    expect(metaOf_(last())).toEqual({ textOnly: true });
    // its own label can be hidden — a marker stands without it
    expect(screen.getByRole('button', { name: 'Hide label' })).toBeInTheDocument();
  });

  it('a door is never offered it: shoppers are routed from its marker', () => {
    panel(place('entrance', 'Main Entrance'));
    expect(screen.getByRole('heading', { name: 'Selected Structure' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make it a label/ })).toBeNull();
  });
});
