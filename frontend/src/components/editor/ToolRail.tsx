/** The rail of map tools beside the canvas: the editor's tools, delete, the
 *  lock toggle and — under Select — what a click picks up, and (B17, in 2D)
 *  the switch that lets a finger pick up several things. In 3D only Select
 *  stays (placement tools draw in 2D), with the transform toggle in its
 *  place. */
import { t as tv } from '../../lib/vocab';
import type { EditorTool } from '../MapCanvas';
import type { Store } from '../../types';
import { Icon, RailIcon } from './icons';
import { toolsFor } from './shared';

/** What a click on the map takes hold of under Select: a text label (the
 *  Label tool's) is picked up with the structures. */
const PICK_FILTERS = [
  { id: 'all', label: 'Select structures and labels', tip: 'Select: Structures + Labels', glyph: '▦' },
  { id: 'products', label: 'Select items', tip: 'Select: Items', glyph: '◉' },
] as const;

export function EditorToolRail({
  store, tool, onTool, view3d, canMap, hasSelection, transform3d, onTransform3d,
  locked, onLocked, pickFilter, onPickFilter, onDelete, multiSelect, onMultiSelect,
}: {
  /** its kind names the tools ("shelf" or the store's own word for one) */
  store: Store;
  tool: EditorTool;
  onTool: (tool: EditorTool) => void;
  view3d: boolean;
  /** false for a role that may only look: then Select is the one tool */
  canMap: boolean;
  /** whether an element is selected — what Delete and Transform need */
  hasSelection: boolean;
  transform3d: boolean;
  onTransform3d: () => void;
  /** on: items can neither be selected nor moved, so the map pans freely */
  locked: boolean;
  onLocked: () => void;
  pickFilter: 'all' | 'products';
  onPickFilter: (filter: 'all' | 'products') => void;
  /** takes the selected element off the map */
  onDelete: () => void;
  /** B17: the Select-multiple switch — on, a press on a fixture adds it to the selection or takes it off */
  multiSelect: boolean;
  onMultiSelect: (on: boolean) => void;
}) {
  const tools = toolsFor(store).filter((t) => (!view3d || t.id === 'select') && (canMap || t.id === 'select'));
  return (
    <div className="tool-rail" role="toolbar" aria-label="Map editing tools">
      {tools.map((t) => (
        <button
          key={t.id}
          className={`tool-btn ${tool === t.id ? 'active' : ''}`}
          onClick={() => onTool(t.id)}
          aria-label={t.id === 'product' ? `Add item group — click a ${tv(store, 'shelf').toLowerCase()} to add it, or switch to Single for one item` : t.label}
          data-tip={t.id === 'product' ? 'Add item group (toggle Group/Single next to 2D/3D)' : t.label}
        >
          <RailIcon id={t.id} />
        </button>
      ))}
      {view3d && (
        <button
          className={`tool-btn ${transform3d ? 'active' : ''}`}
          aria-pressed={transform3d}
          disabled={!hasSelection}
          aria-label="Transform — rotate and resize the selected fixture"
          data-tip="Transform: rotate & resize selection"
          onClick={onTransform3d}
        >
          <span aria-hidden>⤢</span>
        </button>
      )}
      <span className="rail-sep" aria-hidden />
      <button className="tool-btn danger" disabled={!hasSelection} aria-label="Delete the selected element" data-tip="Delete selected" onClick={onDelete}>
        <Icon name="trash" />
      </button>
      <button
        className={`tool-btn ${locked ? 'active' : ''}`}
        aria-pressed={locked}
        aria-label={locked ? 'Unlock' : 'Lock'}
        data-tip={locked ? 'Unlock' : 'Lock — pan only'}
        onClick={onLocked}
      >
        <Icon name={locked ? 'lock' : 'unlock'} />
      </button>
      {tool === 'select' && PICK_FILTERS.map((pick) => (
        <button
          key={pick.id}
          className={`tool-btn ${pickFilter === pick.id ? 'active' : ''}`}
          onClick={() => onPickFilter(pick.id)}
          aria-label={pick.label}
          data-tip={pick.tip}
        >
          <span aria-hidden>{pick.glyph}</span>
        </button>
      ))}
      {tool === 'select' && !view3d && (
        <button
          className={`tool-btn ${multiSelect ? 'active' : ''}`}
          aria-pressed={multiSelect}
          aria-label="Select multiple"
          data-tip="Select multiple: tap fixtures to add or remove, drag on open floor for a box"
          onClick={() => onMultiSelect(!multiSelect)}
        >
          <span aria-hidden>⬚</span>
        </button>
      )}
    </div>
  );
}
