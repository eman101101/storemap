/** B14: a slider or a typed field that edits the floor: everything it changes
 *  during one gesture is one undo entry. The first change of a gesture is
 *  filed 'begin', the ones while it streams 'live', and the last 'push' when
 *  the gesture ends (see editor/useElementEdits for what each mode does).
 *
 *  Filed 'push' each time, as a panel edit is, a drag left one entry per tick:
 *  Undo crept back a tick at a time, and a few drags filled the history. A
 *  slider's gesture ends when the pointer or the key is let go of — a held
 *  arrow key is one gesture, with a change at every repeat. A typed field's
 *  ends when the field is left: a key goes up after every character. Either
 *  ends when the window loses focus, when the field goes away mid-gesture (a
 *  dialog closed under the pointer — what it changed is still one entry), and
 *  on its own after a pause: a change with nothing to let go of (a script, a
 *  test) must not leave the gesture open for the next edit to join. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditMode } from './shared';

/** How long after its last change a gesture with nothing to let go of is taken as ended. */
const SETTLE_MS = 600;

export function useFieldEdit<V>(
  apply: (value: V, mode: EditMode) => void,
  until: 'release' | 'blur' = 'release'
) {
  // the appliers as they stand when a gesture ends, not when it began: the
  // last one re-files the value against the floor as it is now
  const applyRef = useRef(apply);
  applyRef.current = apply;
  /** the value still streaming; null outside a gesture */
  const open = useRef<{ value: V } | null>(null);
  const timer = useRef<number | null>(null);
  const [streaming, setStreaming] = useState(false);

  const settle = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const gesture = open.current;
    if (!gesture) return;
    open.current = null;
    applyRef.current(gesture.value, 'push');
    setStreaming(false);
  }, []);

  // a gesture in progress listens for its end anywhere — on the field or off it
  useEffect(() => {
    if (!streaming) return;
    const ends = until === 'release' ? ['pointerup', 'pointercancel', 'keyup', 'blur'] : ['focusout', 'blur'];
    for (const name of ends) window.addEventListener(name, settle);
    return () => {
      for (const name of ends) window.removeEventListener(name, settle);
      settle();
    };
  }, [streaming, until, settle]);

  const change = useCallback((value: V) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (open.current) {
      open.current = { value };
      applyRef.current(value, 'live');
    } else {
      open.current = { value };
      applyRef.current(value, 'begin');
      setStreaming(true);
    }
    timer.current = window.setTimeout(settle, SETTLE_MS);
  }, [settle]);

  return change;
}
