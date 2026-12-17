/**
 * What the editor's parts share: the data-source context, the tool
 * rail's definitions, the save indicator and a few small types.
 */
import { createContext, useContext } from 'react';
import { vocabFor, type Vocab } from '../../lib/vocab';
import { api } from '../../api';
import { type EditorApi } from '../../localStore';
import { type EditorTool } from '../MapCanvas';
import type { MapElement } from '../../types';

export const EditorApiContext = createContext<EditorApi>(api);

export const useEditorApi = () => useContext(EditorApiContext);

const TOOLS: { id: EditorTool; label: string; icon: string; group?: string }[] = [
  { id: 'select', label: 'Select', icon: '⬚' },
  { id: 'shelf', label: 'Shelf', icon: '▬', group: 'draw' },
  { id: 'wall', label: 'Wall', icon: '▥', group: 'draw' },
  { id: 'aisle', label: 'Aisle / Zone', icon: '▣', group: 'mark' },
  { id: 'entrance', label: 'Entrance', icon: '⬆', group: 'point' },
  { id: 'poi', label: 'Interest points', icon: '★', group: 'point' },
  { id: 'label', label: 'Add label', icon: 'T', group: 'point' },
  { id: 'product', label: 'Add item group', icon: '🧺', group: 'point' },
];

export function toolsFor(store: { kind?: string } | null): typeof TOOLS {
  const v: Vocab = vocabFor(store?.kind);
  return TOOLS.map((tool) => {
    if (tool.id === 'shelf') return { ...tool, label: v.shelf };
    if (tool.id === 'aisle') return { ...tool, label: `${v.aisle} / Zone` };
    return tool;
  });
}

export const TOOL_HINTS: Partial<Record<EditorTool, string>> = {
  select: 'Drag to move · drag handles to resize/rotate · lock items or drag empty space to pan',
  shelf: 'Drag to draw a shelf rectangle (or click for a default size)',
  wall: 'Drag to draw a wall segment',
  aisle: 'Drag to draw an aisle / zone rectangle (click for a default size) · label it in the panel',
  entrance: 'Click to place the entrance marker',
  poi: 'Click to place a point of interest',
  label: 'Click to place a label · type what it says in the panel',
  product: 'Click a shelf to add an item group to it · switch to Single for one item · Esc cancels',
};

export type SideTab = 'map' | 'products' | 'store' | 'history';

export type SaveState = 'saved' | 'saving' | 'dirty' | 'error';

/** How the editor's parts file a change to the floor's elements: 'begin'
 *  snapshots undo history at a gesture's start, 'live' applies silently while
 *  it streams, 'push' snapshots and applies. A slider or a typed field is a
 *  gesture too (editor/useFieldEdit). */
export type EditMode = 'begin' | 'live' | 'push';

export type ChangeElements = (next: MapElement[], mode: EditMode, label?: string) => void;

export const HISTORY_CAP = 100;

export function SaveBadge({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === 'error') {
    return <button className="btn sm danger" onClick={onRetry}>Save failed — retry</button>;
  }
  return (
    <span className={`save-state ${state === 'dirty' ? 'dirty' : ''}`}>
      {state === 'saving' ? 'Saving…' : state === 'dirty' ? 'Unsaved' : 'Saved ✓'}
    </span>
  );
}
