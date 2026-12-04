/** Per-device preference: which engine draws the 3D map. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getEnginePref, setEnginePref, ENGINE_EVENT } from './prefs';

describe('engine preference', () => {
  beforeEach(() => localStorage.clear());

  it('is WebGL until this device chooses the classic engine', () => {
    expect(getEnginePref()).toBe('webgl');
    setEnginePref('classic');
    expect(getEnginePref()).toBe('classic');
    setEnginePref('webgl');
    expect(getEnginePref()).toBe('webgl');
  });

  it('announces a change, so a 3D map that is open switches at once', () => {
    const heard = vi.fn();
    window.addEventListener(ENGINE_EVENT, heard);
    try {
      setEnginePref('classic');
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(ENGINE_EVENT, heard);
    }
  });
});
