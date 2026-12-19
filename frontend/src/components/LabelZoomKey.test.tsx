/** A16: the labels-by-zoom key — which sections it lists, which it marks, and
 *  where a tap takes the map. */
import { describe, it, expect, vi } from 'vitest';
import { useEffect, useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import LabelZoomKey, { sectionsOfFloor, useReportedZoom } from './LabelZoomKey';
import { LABEL_ZOOM } from '../lib/labelZoom';
import type { LabelSection } from '../lib/labelZoom';

const key = (over: Partial<Parameters<typeof LabelZoomKey>[0]> = {}) => {
  const props = {
    current: 'aisles' as LabelSection,
    sections: ['departments', 'aisles', 'sections', 'items'] as LabelSection[],
    onZoomTo: vi.fn(),
    onFit: vi.fn(),
    ...over,
  };
  const view = render(<LabelZoomKey {...props} />);
  const open = () => fireEvent.click(view.getByRole('button', { name: 'Labels by zoom' }));
  const row = (name: string) => view.getByRole('button', { name: new RegExp(`^${name}`) });
  return { ...view, ...props, open, row };
};

describe('sectionsOfFloor — the sections a floor has', () => {
  it('always has the departments, and the others only where the floor has them', () => {
    expect(sectionsOfFloor({ aisles: true, sections: true, items: true })).toEqual(['departments', 'aisles', 'sections', 'items']);
    expect(sectionsOfFloor({ aisles: false, sections: true, items: true })).toEqual(['departments', 'sections', 'items']); // a corner shop
    expect(sectionsOfFloor({ aisles: true, sections: true, items: false })).toEqual(['departments', 'aisles', 'sections']); // no groups pinned yet
    expect(sectionsOfFloor({ aisles: false, sections: false, items: false })).toEqual(['departments']);
  });
});

describe('LabelZoomKey', () => {
  it('is one button, and its card is shut until it is tapped', () => {
    const k = key();
    expect(k.queryByRole('group', { name: 'Labels by zoom' })).toBeNull();
    expect(k.getByRole('button', { name: 'Labels by zoom' }).getAttribute('aria-expanded')).toBe('false');
    k.open();
    expect(k.getByRole('group', { name: 'Labels by zoom' })).toBeTruthy();
    expect(k.getByRole('button', { name: 'Labels by zoom' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('lists the sections the floor has, and only those', () => {
    const k = key({ sections: ['departments', 'sections', 'items'] });
    k.open();
    expect(k.row('Departments')).toBeTruthy();
    expect(k.row('Sections')).toBeTruthy();
    expect(k.row('Items')).toBeTruthy();
    expect(k.queryByText('Aisles')).toBeNull();
  });

  it('marks the section the view is in, and says which way each of the others lies', () => {
    const k = key({ current: 'aisles' });
    k.open();
    expect(k.row('Departments').getAttribute('aria-current')).toBeNull();
    expect(k.row('Aisles').getAttribute('aria-current')).toBe('true');
    expect(k.row('Sections').getAttribute('aria-current')).toBeNull();
    expect(k.row('Departments').textContent).toContain('zoom out');
    expect(k.row('Aisles').textContent).toContain('here');
    expect(k.row('Sections').textContent).toContain('zoom in');
    expect(k.row('Items').textContent).toContain('zoom in');
    // what each one shows
    expect(k.row('Aisles').textContent).toContain('Each aisle’s number, and what it holds');
  });

  it('takes the map to a section’s zoom when its row is tapped, and shuts', () => {
    const k = key({ current: 'aisles' });
    k.open();
    fireEvent.click(k.row('Sections'));
    expect(k.onZoomTo).toHaveBeenCalledTimes(1);
    expect(k.onZoomTo).toHaveBeenCalledWith(LABEL_ZOOM.sections * 1.2);
    expect(k.queryByRole('group', { name: 'Labels by zoom' })).toBeNull();
    k.open();
    fireEvent.click(k.row('Items'));
    expect(k.onZoomTo).toHaveBeenLastCalledWith(LABEL_ZOOM.items * 1.2);
  });

  it('takes the map to its fitted view for the departments, which are always open', () => {
    const k = key({ current: 'items' });
    k.open();
    fireEvent.click(k.row('Departments'));
    expect(k.onFit).toHaveBeenCalledTimes(1);
    expect(k.onZoomTo).not.toHaveBeenCalled();
  });

  it('puts the card away on Escape, or on a press anywhere else', () => {
    const k = key();
    k.open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(k.queryByRole('group', { name: 'Labels by zoom' })).toBeNull();
    k.open();
    fireEvent.pointerDown(document.body);
    expect(k.queryByRole('group', { name: 'Labels by zoom' })).toBeNull();
    // …but not on a press inside it
    k.open();
    fireEvent.pointerDown(k.getByRole('group', { name: 'Labels by zoom' }));
    expect(k.getByRole('group', { name: 'Labels by zoom' })).toBeTruthy();
  });
});

describe('useReportedZoom — the zoom a 3D map reports', () => {
  // what the probe commits: a report that changes nothing commits nothing
  let commits = 0;
  function Probe() {
    const { section, report, zoom } = useReportedZoom();
    const [shown, setShown] = useState(0);
    useEffect(() => { commits++; });
    return (
      <>
        <output data-testid="section">{section}</output>
        <output data-testid="zoom">{shown}</output>
        <button type="button" onClick={() => report(Number((document.querySelector('[data-testid=in]') as HTMLInputElement).value))}>report</button>
        <button type="button" onClick={() => setShown(zoom.current)}>read</button>
        <input data-testid="in" defaultValue="10" />
      </>
    );
  }

  it('keeps the latest zoom, and holds only the section — committing again only when that changes', async () => {
    const view = render(<Probe />);
    const section = () => view.getByTestId('section').textContent;
    const send = async (value: number) => {
      fireEvent.change(view.getByTestId('in'), { target: { value: String(value) } });
      await act(async () => { fireEvent.click(view.getByText('report')); });
    };
    const read = async () => {
      await act(async () => { fireEvent.click(view.getByText('read')); });
      return view.getByTestId('zoom').textContent;
    };
    expect(section()).toBe('departments');
    const first = commits;
    // under three pixels to a metre: the section is the same, and nothing is committed
    await send(2.9);
    expect(commits).toBe(first);
    expect(await read()).toBe('2.9');
    const afterRead = commits;
    // three: the aisles open, and the one commit that says so
    await send(LABEL_ZOOM.aisles);
    expect(section()).toBe('aisles');
    expect(commits).toBe(afterRead + 1);
    // the sign is the aisles’ nearer step, not a section of its own
    await send(LABEL_ZOOM.signs);
    expect(section()).toBe('aisles');
    expect(commits).toBe(afterRead + 1);
    for (const [zoom, at] of [[LABEL_ZOOM.sections, 'sections'], [LABEL_ZOOM.items, 'items']] as const) {
      await send(zoom);
      expect(section()).toBe(at);
    }
    expect(commits).toBe(afterRead + 3);
    expect(await read()).toBe(String(LABEL_ZOOM.items));
  });
});
