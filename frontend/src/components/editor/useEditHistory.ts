/** The editor's undo history for one floor. An entry is the floor's elements
 *  and its pins as they stood before a change, and what the change was
 *  called. Going back and going on are the one move — the state being left
 *  is what the other way returns to — so the two cannot drift apart. */
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Floor, MapElement, ProductLocation } from '../../types';
import { HISTORY_CAP } from './shared';
import type { PinStore } from './usePinStore';

/** The floor's elements and its pins as they stood before a change, and the change's name. */
export interface HistoryEntry {
  els: MapElement[];
  pins: ProductLocation[];
  label: string;
}

/** How many steps there are back and on — what the Undo and Redo buttons go by. */
export interface HistoryCount {
  past: number;
  future: number;
}

export function useEditHistory({ floor, elements, locations, setElements, pins, markDirty }: {
  floor: Floor | null;
  /** every floor's elements; only this floor's are ever swapped */
  elements: MapElement[];
  locations: ProductLocation[];
  setElements: Dispatch<SetStateAction<MapElement[]>>;
  pins: PinStore;
  markDirty: () => void;
}) {
  const past = useRef<HistoryEntry[]>([]);
  const future = useRef<HistoryEntry[]>([]);
  const [count, setCount] = useState<HistoryCount>({ past: 0, future: 0 });
  /** the name of the change Undo will take back, shown on its button */
  const [undoLabel, setUndoLabel] = useState('');
  const { setLocations, deriveOwners, metaOwnerOf, schedulePinSaves, pinSaveFrom } = pins;

  /** A change was made: keep what the floor and its pins were before it, and
   *  drop the way on — it no longer leads anywhere from here. */
  const record = useCallback((label: string, els: MapElement[], pinsBefore: ProductLocation[]) => {
    past.current.push({ els, pins: pinsBefore, label });
    if (past.current.length > HISTORY_CAP) past.current.shift();
    future.current = [];
    setCount({ past: past.current.length, future: 0 });
    setUndoLabel(label);
  }, []);

  /** The floor's history is gone with it — a floor switched away from, or deleted. */
  const clear = useCallback(() => {
    past.current = [];
    future.current = [];
    setCount({ past: 0, future: 0 });
    setUndoLabel('');
  }, []);

  const travel = useCallback((dir: 'back' | 'on') => {
    // back takes the last step off the past; on takes the first back off the future
    const from = dir === 'back' ? past.current : future.current;
    const to = dir === 'back' ? future.current : past.current;
    const entry = from.pop();
    if (!entry || !floor) return;
    // the state being left is what the other way returns to
    const others = elements.filter((e) => e.floor_id !== floor.id);
    to.push({ els: elements.filter((e) => e.floor_id === floor.id), pins: locations, label: entry.label });
    if (to.length > HISTORY_CAP) to.shift();
    // going back, the button names the step before that; going on, the one just made again
    setUndoLabel(dir === 'back' ? from[from.length - 1]?.label ?? '' : entry.label);
    const nextEls = [...others, ...entry.els];
    // pins made after the entry was taken were never part of it — keep them
    // (they were only dropped locally, never deleted server-side)
    const entryPins = new Set(entry.pins.map((p) => p.id));
    const restored = [...entry.pins, ...locations.filter((l) => !entryPins.has(l.id))];
    setElements(nextEls);
    setLocations(restored);
    // ownership follows the restored pins — the live map still holds the
    // owners of the change being taken back
    deriveOwners(restored, nextEls);
    setCount({ past: past.current.length, future: future.current.length });
    // persist the restored places — only the pins that actually changed
    const now = new Map(locations.map((l) => [l.id, l]));
    schedulePinSaves(
      entry.pins
        .filter((pl) => {
          const cur = now.get(pl.id);
          return !cur || Math.abs(cur.x - pl.x) > 0.001 || Math.abs(cur.y - pl.y) > 0.001;
        })
        .map((pl) => pinSaveFrom(pl, pl.x, pl.y, metaOwnerOf(pl) ?? undefined))
    );
    markDirty();
  }, [floor, elements, locations, setElements, setLocations, deriveOwners, metaOwnerOf, schedulePinSaves, pinSaveFrom, markDirty]);

  const undo = useCallback(() => travel('back'), [travel]);
  const redo = useCallback(() => travel('on'), [travel]);

  return { count, undoLabel, record, clear, undo, redo };
}

export type EditHistory = ReturnType<typeof useEditHistory>;
