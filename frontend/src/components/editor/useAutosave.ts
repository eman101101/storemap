/** The editor's autosave: a change is written once the edits settle, a failed
 *  write shows on the badge until it is sent again, and leaving with unsaved
 *  work warns first. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditorApi } from '../../localStore';
import { elementToRow, type Floor, type MapElement } from '../../types';
import type { SaveState } from './shared';

/** How long after the last edit the write goes out. */
export const AUTOSAVE_DELAY_MS = 700;

export function useAutosave({ apix, floor, floorElements, delayMs = AUTOSAVE_DELAY_MS }: {
  apix: EditorApi;
  floor: Floor | null;
  floorElements: MapElement[];
  delayMs?: number;
}) {
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const dirtyRef = useRef(false);
  // bumped by every change: a write that comes back while a newer change is
  // waiting must not declare the floor saved
  const revision = useRef(0);
  // what the next write sends, read at the moment it goes out — so saveNow
  // keeps one identity however the floor changes
  const latest = useRef({ apix, floor, floorElements });
  latest.current = { apix, floor, floorElements };

  const saveNow = useCallback(async () => {
    const { apix, floor, floorElements } = latest.current;
    if (!floor || !dirtyRef.current) return;
    const sent = revision.current;
    setSaveState('saving');
    try {
      await apix.saveElements(floor.id, floorElements.map(elementToRow));
      if (revision.current === sent) {
        dirtyRef.current = false;
        setSaveState('saved');
      } else {
        setSaveState('dirty'); // something changed while this was in flight: it goes out with the next write
      }
    } catch {
      setSaveState('error');
    }
  }, []);

  /** Something on this floor changed: it is unsaved until the next write. */
  const markDirty = useCallback(() => {
    revision.current += 1;
    dirtyRef.current = true;
    setSaveState('dirty');
  }, []);

  // the write itself: 700 ms after the last change
  useEffect(() => {
    if (saveState !== 'dirty') return;
    const t = window.setTimeout(saveNow, delayMs);
    return () => window.clearTimeout(t);
  }, [saveState, floorElements, saveNow, delayMs]);

  // Warn before leaving with unsaved changes (debounce usually beats navigation).
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  return {
    saveState,
    saveNow,
    markDirty,
    isDirty: () => dirtyRef.current,
  };
}
