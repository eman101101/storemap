/** Per-device preference: which engine draws the 3D map — and the frame
 *  guard's say in it. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getEnginePref, setEnginePref, autoDowngradeEngine, ENGINE_EVENT, isAutoEngineEvent,
  getEngineGuard, engineGuardEnabled,
  getStockingPref, setStockingPref, STOCKING_EVENT,
} from './prefs';

const ENGINE = 'storemap.engine';
const GUARD = 'storemap.engine.guard';
const STOCKING = 'storemap.stocking';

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

describe('the frame guard’s say in the engine', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('is armed on a first visit, and stays armed until this device says otherwise', () => {
    expect(getEngineGuard()).toBe('on');
    expect(engineGuardEnabled()).toBe(true);
    // anything else stored there is no instruction: still armed
    localStorage.setItem(GUARD, 'nonsense');
    expect(getEngineGuard()).toBe('on');
  });

  it('opts out when told to in storage before the page loads: "storemap.engine.guard" = "off"', () => {
    localStorage.setItem(GUARD, 'off');
    expect(getEngineGuard()).toBe('off');
    expect(engineGuardEnabled()).toBe(false);
  });

  it('autoDowngradeEngine switches this device to the classic engine, and marks it the guard’s doing', () => {
    setEnginePref('webgl');
    autoDowngradeEngine();
    expect(getEnginePref()).toBe('classic');
    expect(localStorage.getItem(ENGINE)).toBe('classic');
    expect(localStorage.getItem(GUARD)).toBe('auto');
    expect(engineGuardEnabled()).toBe(false); // a switched device is not watched again
  });

  it('…and every open map hears it, as the engine switching on its own — not as a choice', () => {
    const heard: Event[] = [];
    const listen = (e: Event) => heard.push(e);
    window.addEventListener(ENGINE_EVENT, listen);
    try {
      autoDowngradeEngine();
      setEnginePref('classic');
    } finally {
      window.removeEventListener(ENGINE_EVENT, listen);
    }
    expect(heard).toHaveLength(2);
    expect(isAutoEngineEvent(heard[0]!)).toBe(true);
    expect(isAutoEngineEvent(heard[1]!)).toBe(false);
  });

  it('an explicit choice always wins: choosing an engine retires the guard for good', () => {
    autoDowngradeEngine();
    // the person switches it back…
    setEnginePref('webgl');
    expect(getEnginePref()).toBe('webgl');
    expect(getEngineGuard()).toBe('off');
    expect(engineGuardEnabled()).toBe(false);
    // …and choosing the classic engine is a choice too, not the guard’s
    setEnginePref('classic');
    expect(getEngineGuard()).toBe('off');
    expect(localStorage.getItem(GUARD)).toBe('off');
  });

  it('where nothing can be stored (private mode) the switch is still announced, and nothing throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const heard = vi.fn();
    window.addEventListener(ENGINE_EVENT, heard);
    try {
      expect(() => autoDowngradeEngine()).not.toThrow();
      expect(heard).toHaveBeenCalledTimes(1);
      expect(getEngineGuard()).toBe('on'); // nothing was written
    } finally {
      window.removeEventListener(ENGINE_EVENT, heard);
    }
  });
});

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
