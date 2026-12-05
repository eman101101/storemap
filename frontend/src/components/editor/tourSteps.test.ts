/** The editor tour's steps: what they spotlight, and the two that change the
 *  editor (pull out the side panel, flip to 3D) put it back afterwards. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTourSteps } from './tourSteps';
import { useSidePanel } from './useSidePanel';

function mount() {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
  const panel = renderHook(() => useSidePanel());
  const enter3d = vi.fn();
  const steps = buildTourSteps({ tryMode: false, openPanel: panel.result.current.pullOutFor, enter3d });
  const step = (selector: string) => steps.find((s) => s.selector === selector)!;
  return { panel: () => panel.result.current, enter3d, steps, step };
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildTourSteps', () => {
  it('walks the editor in order: the rail, the hint line, the panel, the views, the camera, the zoom', () => {
    const { steps } = mount();
    // a card with no selector centres on nothing: the welcome, the saving note and the last
    expect(steps.map((s) => s.selector)).toEqual([
      undefined, '.tool-rail', '.tool-hint', '.side-handle', '.view-toggle', '.pan-pad', '.zoom-column', undefined, undefined,
    ]);
    expect(steps[steps.length - 1].title).toBe('Reopen anytime');
  });

  it('the panel step pulls the drawer out on the Products tab, and puts it back when it was shut', () => {
    const { panel, step } = mount();
    expect(panel().sideOpen).toBe(false);
    const { action, undo } = step('.side-handle');
    act(() => action!());
    expect(panel().sideOpen).toBe(true);
    expect(panel().sideTab).toBe('products');
    act(() => undo!());
    expect(panel().sideOpen).toBe(false);
    expect(panel().sideTab).toBe('products'); // the tab stays where the step left it
  });

  it('…but leaves the drawer alone when the editor already had it open', () => {
    const { panel, step } = mount();
    act(() => panel().switchSide(true));
    const { action, undo } = step('.side-handle');
    act(() => action!());
    act(() => undo!());
    expect(panel().sideOpen).toBe(true);
  });

  it('the 3D step flips the map to 3D and waits for it to settle', () => {
    const { enter3d, step } = mount();
    const s = step('.pan-pad');
    expect(s.action).toBeDefined();
    act(() => s.action!());
    expect(enter3d).toHaveBeenCalledTimes(1);
    expect(s.settleMs).toBeGreaterThanOrEqual(400);
  });

  it('the saving step says where the work goes: the device in the sandbox, automatically when signed in', () => {
    const openPanel = renderHook(() => useSidePanel()).result.current.pullOutFor;
    const sandbox = buildTourSteps({ tryMode: true, openPanel, enter3d: () => {} });
    const signedIn = buildTourSteps({ tryMode: false, openPanel, enter3d: () => {} });
    const saving = (steps: ReturnType<typeof buildTourSteps>) => steps[steps.length - 2];
    expect(saving(sandbox).title).toBe('The sandbox saves on this device');
    expect(saving(signedIn).title).toBe('Signed-in changes save automatically');
  });
});
