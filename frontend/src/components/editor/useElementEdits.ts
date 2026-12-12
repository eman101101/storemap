/** How the editor changes its floor's elements — the one door the map, the
 *  panels, the 3D view and the planogram file through (ChangeElements).
 *
 *  A gesture — a drag, a resize, a turn — files 'begin', then any number of
 *  'live' frames, then 'push'. While the frames stream the shelf moves
 *  alone: its owned pins hide (movingShelfIds) and are re-homed exactly once,
 *  when the gesture ends, against the shelf's footprint when it began. Moving
 *  them per frame left pins behind: after the first frame they sat outside
 *  the starting footprint and stopped following. Anything else (a delete, an
 *  add, a panel edit) files one 'push' on its own, taken from the state as it
 *  stands. Either way one history entry is kept per change, from before it. */
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { LocalSession } from '../../localStore';
import type { Floor, MapElement, ProductLocation } from '../../types';
import { movedShelves, pinsFollowingShelves } from './pinFollow';
import type { ChangeElements } from './shared';
import type { EditHistory } from './useEditHistory';
import type { PinStore } from './usePinStore';

export function useElementEdits({
  floor, elements, setElements, locations, setLocations, pins, record, markDirty, tryMode, session,
}: {
  floor: Floor | null;
  /** every floor's elements, of which this floor's are replaced */
  elements: MapElement[];
  setElements: Dispatch<SetStateAction<MapElement[]>>;
  locations: ProductLocation[];
  setLocations: Dispatch<SetStateAction<ProductLocation[]>>;
  pins: PinStore;
  /** the history's way of keeping a change (editor/useEditHistory) */
  record: EditHistory['record'];
  markDirty: () => void;
  tryMode: boolean;
  /** the sandbox, whose save log names each change */
  session?: LocalSession;
}) {
  const { ownerOf, schedulePinSaves, pinSaveFrom } = pins;
  /** every floor's elements as they stood when the gesture began; null outside one */
  const gestureStart = useRef<MapElement[] | null>(null);
  /** the shelves mid-gesture: their owned pins hide until the move settles
   *  and jump with the shelf at release — no pins floating mid-drag */
  const [movingShelfIds, setMovingShelfIds] = useState<Set<string>>(new Set());

  const changeElements = useCallback<ChangeElements>((nextFloorEls, mode, label = 'edit') => {
    if (!floor) return;
    if (mode === 'begin' && gestureStart.current === null) gestureStart.current = elements;
    const start = gestureStart.current;
    if (mode === 'push') {
      setMovingShelfIds(new Set());
    } else if (start) {
      setMovingShelfIds(movedShelves(start, nextFloorEls));
    }
    // with no gesture (a delete, an add, a panel edit) "before" is the state as it stands
    const before = start ?? elements;
    // the shelf moves alone until the gesture ends — its pins are re-homed once, here
    const follows = mode === 'push' ? pinsFollowingShelves(before, nextFloorEls, locations, floor.id, ownerOf) : [];
    if (mode === 'push') {
      // one history entry per change, captured from its start (pins included,
      // so undoing a shelf move brings its products back with it)
      record(label, before.filter((e) => e.floor_id === floor.id), locations);
      if (tryMode) session?.logAction(label);
      gestureStart.current = null; // the gesture is settled — the next one starts from a fresh baseline
    }
    // only this floor's elements are what came in: the other floors stay as they are
    setElements([...elements.filter((e) => e.floor_id !== floor.id), ...nextFloorEls]);
    if (follows.length) {
      const placeOf = new Map(follows.map((f) => [f.location.id, f]));
      setLocations((prev) => prev.map((l) => {
        const at = placeOf.get(l.id);
        return at ? { ...l, x: at.x, y: at.y } : l;
      }));
      schedulePinSaves(follows.map((f) => pinSaveFrom(f.location, f.x, f.y)));
    }
    markDirty();
  }, [elements, floor, locations, ownerOf, setElements, setLocations, schedulePinSaves, pinSaveFrom, record, markDirty, tryMode, session]);

  return { movingShelfIds, changeElements };
}
