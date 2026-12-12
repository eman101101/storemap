/** Per-device preference: what a big store's 3D map stocks. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getStockingPref, setStockingPref, STOCKING_EVENT } from './prefs';

const STOCKING = 'storemap.stocking';

describe('what a big store’s 3D map stocks — the experimental switch', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('is the searched item’s neighbourhood until this device switches every shelf on', () => {
    expect(getStockingPref()).toBe('near');
    setStockingPref('all');
    expect(getStockingPref()).toBe('all');
    expect(localStorage.getItem(STOCKING)).toBe('all');
    setStockingPref('near');
    expect(getStockingPref()).toBe('near');
    expect(localStorage.getItem(STOCKING)).toBeNull();
  });

  it('announces a change, so a 3D map that is open redraws at once', () => {
    const heard = vi.fn();
    window.addEventListener(STOCKING_EVENT, heard);
    try {
      setStockingPref('all');
      expect(heard).toHaveBeenCalledTimes(1);
      setStockingPref('near');
      expect(heard).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(STOCKING_EVENT, heard);
    }
  });

  it('where nothing can be stored (private mode) the switch is still announced, and nothing throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const heard = vi.fn();
    window.addEventListener(STOCKING_EVENT, heard);
    try {
      expect(() => setStockingPref('all')).not.toThrow();
      expect(heard).toHaveBeenCalledTimes(1);
      expect(getStockingPref()).toBe('near'); // nothing was written
    } finally {
      window.removeEventListener(STOCKING_EVENT, heard);
    }
  });
});
